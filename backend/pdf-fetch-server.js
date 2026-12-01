'use strict';
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const crypto = require('node:crypto');
const {URL} = require('node:url');
const evidenceReader=require('./evidence-fetch');
const codexController=require('./codex-controller');
const arduinoController=require('./arduino-controller');

const DEFAULTS = {host:'127.0.0.1', port:8765, maxBytes:12*1024*1024, timeoutMs:15000, maxRedirects:3, maxConcurrent:2, allowedDomains:['st.com']};
const json = (res,status,body) => { res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store','access-control-allow-origin':'null','access-control-allow-headers':'X-ACS-Session, Content-Type'}); res.end(JSON.stringify(body)); };
function isPublicIp(ip) {
  if (net.isIP(ip)===4) { const p=ip.split('.').map(Number); return !(p[0]===10||p[0]===127||p[0]===0||p[0]>=224||(p[0]===169&&p[1]===254)||(p[0]===172&&p[1]>=16&&p[1]<=31)||(p[0]===192&&p[1]===168)); }
  if (net.isIP(ip)===6) { const x=ip.toLowerCase(); return !(x==='::1'||x==='::'||x.startsWith('fc')||x.startsWith('fd')||x.startsWith('fe8')||x.startsWith('fe9')||x.startsWith('fea')||x.startsWith('feb')); }
  return false;
}
function allowedHost(host, domains) { const h=host.toLowerCase(); return domains.some(d => h===d||h.endsWith('.'+d)); }
function validateTargetUrl(raw, domains=DEFAULTS.allowedDomains) {
  let u; try { u=new URL(raw); } catch { return {code:'INVALID_URL',message:'Niepoprawny URL.'}; }
  if (u.protocol!=='https:') return {code:'HTTPS_REQUIRED',message:'Dozwolone są wyłącznie adresy HTTPS.'};
  if (u.username||u.password||u.port) return {code:'URL_UNSAFE',message:'URL zawiera niedozwolone dane uwierzytelniające lub port.'};
  if (!allowedHost(u.hostname,domains)) return {code:'DOMAIN_NOT_ALLOWED',message:'Domena nie jest zatwierdzoną domeną producenta.'};
  if (!/\.pdf$/i.test(u.pathname)) return {code:'PDF_REQUIRED',message:'Adres nie wskazuje pliku PDF.'};
  return {url:u};
}
function createPdfFetchServer(options={}) {
  const cfg={...DEFAULTS,...options}; let active=0; const token=crypto.randomBytes(32).toString('hex');
  const codex=(options.codexController||codexController.makeController());
  const arduino=(options.arduinoController||arduinoController.makeController());
  const resolveHost=cfg.resolveHost||((host)=>dns.resolve4(host));
  async function resolvePublic(host) { const ips=await resolveHost(host); const ip=ips.find(isPublicIp); if(!ip) throw Object.assign(new Error('DNS wskazuje na niedozwolony adres.'),{code:'SSRF_BLOCKED'}); return ip; }
  function auth(req) { const origin=req.headers.origin; return (origin==='null'||origin===`http://${cfg.host}:${cfg.port}`||origin===`http://localhost:${cfg.port}`) && req.headers['x-acs-session']===token; }
  function fetchPdf(start,req,res) {
    let redirects=0;
    const run=async(url)=>{
      const check=validateTargetUrl(url,cfg.allowedDomains); if(check.code) throw Object.assign(new Error(check.message),check);
      const ip=await resolvePublic(check.url.hostname);
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{req.destroy();reject(Object.assign(new Error('Przekroczono limit czasu pobierania.'),{code:'TIMEOUT'}));},cfg.timeoutMs);
        const transport=cfg.transport||https;
        const connectHost=cfg.connectHost||ip;
        const request=transport.get({hostname:connectHost,servername:check.url.hostname,headers:{host:check.url.hostname,accept:'application/pdf'},path:check.url.pathname+check.url.search,port:cfg.upstreamPort,lookup:(h,o,cb)=>cb(null,ip,4)},up=>{
          if(up.statusCode>=300&&up.statusCode<400&&up.headers.location){ clearTimeout(timer); if(++redirects>cfg.maxRedirects)return reject(Object.assign(new Error('Za dużo przekierowań.'),{code:'REDIRECT_LIMIT'})); const next=new URL(up.headers.location,check.url).href; return run(next).then(resolve,reject); }
          if(up.statusCode!==200){ up.resume(); clearTimeout(timer); return reject(Object.assign(new Error(`Źródło zwróciło HTTP ${up.statusCode}.`),{code:`HTTP_${up.statusCode}`,status:up.statusCode})); }
          let size=0; const chunks=[]; const type=String(up.headers['content-type']||'');
          up.on('data',chunk=>{size+=chunk.length;if(size>cfg.maxBytes){request.destroy();reject(Object.assign(new Error('PDF przekracza limit 12 MiB.'),{code:'SIZE_LIMIT'}));} else chunks.push(chunk);});
          up.on('end',()=>{clearTimeout(timer);if(size<5||Buffer.concat(chunks).subarray(0,5).toString()!=='%PDF-')return reject(Object.assign(new Error('Odpowiedź nie jest poprawnym PDF.'),{code:'INVALID_PDF'}));res.writeHead(200,{'content-type':'application/pdf','content-length':size,'cache-control':'no-store','access-control-allow-origin':'null'});res.end(Buffer.concat(chunks));resolve();});
          up.on('error',e=>{clearTimeout(timer);reject(e);});
        });
        req.on('close',()=>{clearTimeout(timer);request.destroy();}); request.on('error',e=>{clearTimeout(timer);reject(e);});
      });
    };
    run(start).catch(e=>{if(res.headersSent)return;const status=e.status||({SSRF_BLOCKED:400,INVALID_PDF:422,SIZE_LIMIT:413,TIMEOUT:504,HTTP_403:403,HTTP_400:400}[e.code]||502);json(res,status,{errorCode:e.code||'FETCH_FAILED',message:e.message});});
  }
  const server=http.createServer((req,res)=>{
    if(req.method==='OPTIONS'){res.writeHead(204,{'access-control-allow-origin':'null','access-control-allow-headers':'X-ACS-Session, Content-Type','access-control-allow-methods':'GET, POST, OPTIONS'});return res.end();}
    const u=new URL(req.url,`http://${cfg.host}`);
    const origin=req.headers.origin;
    // FIX56.1: nawigacja bez nagłówka Origin może odczytać wyłącznie niesekretny stan.
    // Jawny Origin obcej witryny nadal jest odrzucany; /session i /evidence są bez zmian.
    if(req.method==='GET'&&u.pathname==='/health') {
      if(origin!==undefined&&origin!=='null'&&origin!==`http://${cfg.host}:${cfg.port}`&&origin!==`http://localhost:${cfg.port}`)
        return json(res,403,{errorCode:'FORBIDDEN',message:'Niedozwolony Origin.'});
      return json(res,200,{service:'acs-local-reader',status:'ready',capabilities:['html-evidence','pdf-fetch','codex','arduino']});
    }
    if(req.method==='GET'&&u.pathname==='/session') {
      if(origin!=='null'&&origin!==`http://${cfg.host}:${cfg.port}`&&origin!==`http://localhost:${cfg.port}`) return json(res,403,{errorCode:'FORBIDDEN',message:'Niedozwolony Origin.'});
      return json(res,200,{token});
    }
    if(!auth(req))return json(res,403,{errorCode:'FORBIDDEN',message:'Brak poprawnego Origin lub tokenu sesji.'});
    // ACS R0.16: Arduino (arduino-cli) — odczyt/zapis szkicu po zatwierdzeniu, płytki, kompilacja.
    if(u.pathname.startsWith('/arduino/')) {
      const route=u.pathname.slice(9);
      const reply=(promise)=>Promise.resolve(promise).then(result=>json(res,200,result)).catch(e=>json(res,e.http||500,{errorCode:e.errorCode||'ARDUINO_ERROR',message:String(e.message||e).slice(0,400)}));
      if(req.method==='GET') {
        if(route==='status')return json(res,200,arduino.state());
        if(route==='detect')return reply(arduino.detect());
        if(route==='boards')return reply(arduino.boards());
        if(route==='cores')return reply(arduino.cores());
        if(route==='boardsearch')return reply(arduino.boardSearch(u.searchParams.get('q')||''));
        return json(res,404,{errorCode:'NOT_FOUND'});
      }
      if(req.method==='POST') {
        if(route==='stop')return json(res,200,{stopping:arduino.stop()});
        let raw='',tooBig=false;
        req.on('data',chunk=>{if(tooBig)return;raw+=chunk;if(raw.length>700000){tooBig=true;json(res,413,{errorCode:'BODY_TOO_LARGE',message:'Żądanie jest zbyt duże.'});req.destroy();}});
        req.on('end',()=>{
          if(tooBig)return;
          let body;try{body=JSON.parse(raw)}catch{return json(res,400,{errorCode:'INVALID_JSON'})}
          if(route==='files')return reply(Promise.resolve().then(()=>arduino.listFiles(body.folder)));
          if(route==='read')return reply(Promise.resolve().then(()=>arduino.readFile(body.folder,body.path)));
          if(route==='write')return reply(Promise.resolve().then(()=>arduino.writeFile(body.folder,body.path,body.content,body.expectedHash)));
          if(route==='unlock')return reply(Promise.resolve().then(()=>arduino.unlockFile(body.folder,body.path)));
          if(route==='compile')return reply(arduino.compile(body.folder,body.fqbn));
          if(route==='upload')return reply(arduino.upload(body.folder,body.fqbn,body.port,body.confirmed===true));
          if(route==='monitor')return reply(arduino.monitor(body.port,body.baud,body.seconds));
          return json(res,404,{errorCode:'NOT_FOUND'});
        });
        return;
      }
      return json(res,405,{errorCode:'METHOD_NOT_ALLOWED'});
    }
    // ACS R0.15: same-origin/session-authenticated, opt-in Codex CLI controls.
    if(u.pathname.startsWith('/codex/')) {
      if(req.method==='GET'&&u.pathname==='/codex/status')return json(res,200,codex.state());
      if(req.method==='GET'&&u.pathname==='/codex/detect')return codex.detect(result=>json(res,200,result));
      if(req.method==='POST'&&(u.pathname==='/codex/start'||u.pathname==='/codex/stop')) {
        if(u.pathname==='/codex/stop')return json(res,200,{stopping:codex.stop()});
        let raw='';
        req.on('data',chunk=>{raw+=chunk;if(raw.length>12000)req.destroy();});
        req.on('end',()=>{
          let body;try{body=JSON.parse(raw)}catch{return json(res,400,{errorCode:'INVALID_JSON'})}
          codex.start(body,(err,result)=>json(res,err?.code||200,err||result));
        });
        return;
      }
      return json(res,405,{errorCode:'METHOD_NOT_ALLOWED'});
    }
    // FIX50.1 — tylko czytanie HTML, bez cookies i bez zapisu stron na dysku.
    if(req.method==='GET'&&u.pathname==='/evidence'){
      if(active>=cfg.maxConcurrent)return json(res,429,{errorCode:'BUSY',message:'Limit równoległych odczytów.'});
      active++;
      (cfg.evidenceFetchPage||evidenceReader.fetchPage)(u.searchParams.get('url')||'').then(page=>{
        if(!res.writableEnded)json(res,200,{status:'read',url:page.url,title:page.title,text:page.text});
      }).catch(e=>{if(!res.writableEnded)json(res,422,{errorCode:'EVIDENCE_UNAVAILABLE',message:String(e.message||e).slice(0,120)});})
      .finally(()=>{active=Math.max(0,active-1)});
      return;
    }
    if(req.method!=='GET'||u.pathname!=='/fetch')return json(res,404,{errorCode:'NOT_FOUND',message:'Nie znaleziono endpointu.'});
    if(active>=cfg.maxConcurrent)return json(res,429,{errorCode:'BUSY',message:'Osiągnięto limit równoległych pobrań.'});
    const target=u.searchParams.get('url'); const check=validateTargetUrl(target||'',cfg.allowedDomains); if(check.code)return json(res,400,check);
    active++; res.on('close',()=>{if(active>0)active--;}); fetchPdf(check.url.href,req,res);
  });
  return server;
}
if(require.main===module) createPdfFetchServer().listen(DEFAULTS.port,DEFAULTS.host,()=>console.log(`ACS PDF backend listening on ${DEFAULTS.host}:${DEFAULTS.port}`));
module.exports={createPdfFetchServer,isPublicIp,validateTargetUrl};
