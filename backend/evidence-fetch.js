'use strict';
// FIX50.1: Reader treści WWW; nigdy nie interpretuje HTML jako instrukcji.
// DNS oraz redirect walidujemy przed KAŻDYM żądaniem, a połączenie przypinamy do sprawdzonego IP.
const https=require('node:https');
const dns=require('node:dns').promises;
const net=require('node:net');
const {URL}=require('node:url');
const MAX_BYTES=512*1024;
const MAX_TEXT=45000;
function publicIpv4(ip){
 if(net.isIP(ip)!==4)return false;
 const [a,b,c]=ip.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a===192&&b===0||a===198&&(b===18||b===19)||a===192&&b===0&&c===2||a===198&&b===51&&c===100||a===203&&b===0&&c===113);
}
function validatePageUrl(raw){
 let u;try{u=new URL(raw);}catch(_){throw Error('INVALID_URL');}
 if(u.protocol!=='https:'||u.username||u.password||u.port||net.isIP(u.hostname)||!u.hostname.includes('.')||u.hostname==='localhost'||u.hostname.endsWith('.local'))throw Error('UNSAFE_URL');
 if(u.href.length>2048)throw Error('URL_TOO_LONG');
 return u;
}
function decodeHtml(text){
 return text.replace(/&#(x[0-9a-f]+|\d+);?/gi,(_,x)=>{const n=x[0]==='x'?parseInt(x.slice(1),16):Number(x);return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';})
  .replace(/&(?:nbsp|amp|lt|gt|quot|apos|ndash|mdash|hellip);/gi,x=>({'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&ndash;':'–','&mdash;':'—','&hellip;':'…'}[x.toLowerCase()]||x));
}
function htmlToText(input){
 let html=String(input||'');
 html=html.replace(/<(script|style|noscript|svg|nav|footer|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
   .replace(/<!--[^]*?-->/g,' ').replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/article)\b[^>]*>/gi,'\n')
   .replace(/<[^>]+>/g,' ');
 return decodeHtml(html).replace(/[\t\r ]+/g,' ').replace(/\n\s*\n+/g,'\n').trim().slice(0,MAX_TEXT);
}
async function fetchPage(raw,opts={}){
 const resolve=opts.resolve||((hostname)=>dns.resolve4(hostname));
 const transport=opts.transport||https;
 const timeout=opts.timeout||9000;
 async function step(url,depth){
  if(depth>2)throw Error('REDIRECT_LIMIT');
  const u=validatePageUrl(url);
  const ips=await resolve(u.hostname);
  if(!Array.isArray(ips)||!ips.length||!ips.every(publicIpv4))throw Error('SSRF_BLOCKED');
  const ip=ips[0];
  return await new Promise((done,reject)=>{
   let settled=false;const fail=(e)=>{if(!settled){settled=true;reject(e);}};
   const request=transport.get({hostname:ip,servername:u.hostname,port:opts.upstreamPort||443,path:u.pathname+u.search,lookup:(h,o,cb)=>cb(null,ip,4),headers:{Host:u.hostname,'User-Agent':'ACS-EvidenceReader/1.0',Accept:'text/html, text/plain;q=0.8'}},response=>{
     const status=response.statusCode||0;
     if(status>=300&&status<400&&response.headers.location){response.resume();step(new URL(response.headers.location,u).href,depth+1).then(done,fail);return;}
     if(status!==200){response.resume();fail(Error('HTTP_'+status));return;}
     const mime=String(response.headers['content-type']||'').toLowerCase();
     if(!/text\/html|text\/plain/.test(mime)){response.resume();fail(Error('UNSUPPORTED_CONTENT_TYPE'));return;}
     const len=Number(response.headers['content-length']||0);if(len>MAX_BYTES){response.resume();fail(Error('SIZE_LIMIT'));return;}
     const chunks=[];let size=0;
     response.on('data',chunk=>{size+=chunk.length;if(size>MAX_BYTES){response.destroy();fail(Error('SIZE_LIMIT'));return;}chunks.push(chunk);});
     response.on('end',()=>{if(settled)return;settled=true;let s=Buffer.concat(chunks).toString('utf8');done({url:u.href,title:extractTitle(s),text:mime.includes('html')?htmlToText(s):s.slice(0,MAX_TEXT),bytes:size});});
     response.on('error',fail);
   });
   request.setTimeout(timeout,()=>request.destroy(Error('TIMEOUT')));
   request.on('error',fail);
  });
 }
 return step(raw,0);
}
function extractTitle(html){const m=/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);return m?decodeHtml(m[1].replace(/<[^>]+>/g,'')).trim().slice(0,150):'';}
function evidenceExcerpts(text,phrase,limit=3){
 const normalized=String(text||'').replace(/\s+/g,' ');
 const needle=String(phrase||'').trim().replace(/\s+/g,' ');
 if(needle.length<5)return [];
 const result=[];let offset=0;
 while(result.length<limit){const i=normalized.toLocaleLowerCase('pl').indexOf(needle.toLocaleLowerCase('pl'),offset);if(i<0)break;
  const from=Math.max(0,i-150),to=Math.min(normalized.length,i+needle.length+240);
  result.push((from?'…':'')+normalized.slice(from,to).trim()+(to<normalized.length?'…':''));offset=i+needle.length;
 }
 return result;
}
module.exports={fetchPage,publicIpv4,validatePageUrl,htmlToText,evidenceExcerpts};
