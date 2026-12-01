/* ACS R0.23.2 — kontroler Arduino (arduino-cli).
 * Etap 1: odczyt szkicu, zapis plików po zatwierdzeniu (z kopią zapasową),
 * wykrywanie płytek i kompilacja. Bez wgrywania na płytkę.
 * Backend nasłuchuje wyłącznie na 127.0.0.1; procesy startują tylko na żądanie użytkownika.
 */
'use strict';
const cp=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const LIMIT_OUTPUT=96000;
const MAX_TASK_MS=10*60*1000;
const MAX_FILE_BYTES=512*1024;
const MAX_LIST=400;
const MAX_DEPTH=3;
const CODE_EXT=/\.(ino|h|hpp|hh|hxx|inc|tpp|ipp|c|cc|cpp|cxx)$/i;
const FQBN=/^[A-Za-z0-9][A-Za-z0-9_.-]*:[A-Za-z0-9][A-Za-z0-9_.-]*:[A-Za-z0-9][A-Za-z0-9_.-]*(?::[A-Za-z0-9_.=,-]+)?$/;
const PORT=/^(?:COM[0-9]{1,3}|\/dev\/[A-Za-z0-9._\/-]{1,60})$/;
const BAUDS=[300,1200,2400,4800,9600,19200,38400,57600,74880,115200,230400,250000,460800,921600];
const MAX_MONITOR_SECONDS=120;
const SKIP_DIRS=new Set(['build','node_modules','.git','.acs-backup']);
const ANSI=/\u001b\[[0-9;]*[A-Za-z]/g;

function fail(http,errorCode,message){return Object.assign(new Error(message),{http,errorCode});}
function sha(text){return crypto.createHash('sha256').update(text,'utf8').digest('hex');}
function posix(p){return p.split(path.sep).join('/');}

function makeController(options={}){
  const spawn=options.spawn||cp.spawn;
  const execFile=options.execFile||cp.execFile;
  const platform=options.platform||process.platform;
  const fsApi=options.fs||fs;
  const env=options.env||process.env;
  let job=null,timer=null;
  let last=idleState();

  function idleState(){return {state:'idle',log:'',exitCode:null,startedAt:null,finishedAt:null,kind:'',folder:'',fqbn:'',port:'',baud:0,seconds:0,diagnostics:[],usage:{},error:''};}
  function append(chunk){last.log=(last.log+String(chunk||'').replace(ANSI,'')).slice(-LIMIT_OUTPUT);}

  // --- Lokalizacja arduino-cli: PATH, zmienna ACS_ARDUINO_CLI, wbudowana kopia z Arduino IDE 2 ---
  function candidatePaths(){
    const list=[];
    if(env.ACS_ARDUINO_CLI)list.push(env.ACS_ARDUINO_CLI);
    // Samodzielny arduino-cli (bez Arduino IDE): wystarczy wrzucić plik do folderu tools obok ACS.
    list.push(path.join(__dirname,'..','tools',platform==='win32'?'arduino-cli.exe':'arduino-cli'));
    if(platform==='win32'){
      const local=env.LOCALAPPDATA||'';
      const programs=env.ProgramFiles||'';
      // Układ plików zależy od wersji IDE: 2.3.x (lib\backend\resources) i starsze 2.0–2.1 (node_modules\arduino-ide-extension\build).
      const rels=[['resources','app','lib','backend','resources','arduino-cli.exe'],['resources','app','node_modules','arduino-ide-extension','build','arduino-cli.exe']];
      const bases=[];
      if(local)bases.push(path.win32.join(local,'Programs','Arduino IDE'),path.win32.join(local,'Programs','arduino-ide'));
      if(programs)bases.push(path.win32.join(programs,'Arduino IDE'),path.win32.join(programs,'arduino-ide'));
      bases.forEach(b=>rels.forEach(r=>list.push(path.win32.join(b,...r))));
    }
    return list;
  }
  function resolveCli(){
    return new Promise(resolve=>{
      const finder=platform==='win32'?'where.exe':'which';
      execFile(finder,['arduino-cli'],{windowsHide:true,timeout:3500,maxBuffer:8192},(err,stdout)=>{
        const first=err?null:String(stdout).split(/\r?\n/).map(s=>s.trim()).filter(Boolean)[0];
        if(first&&!/\.(cmd|bat)$/i.test(first))return resolve(first);
        for(const candidate of candidatePaths()){
          try{if(!/\.(cmd|bat)$/i.test(candidate)&&fsApi.statSync(candidate).isFile())return resolve(candidate);}catch{}
        }
        resolve(null);
      });
    });
  }
  async function requireCli(){
    const exe=await resolveCli();
    if(!exe)throw fail(404,'CLI_MISSING','Nie znaleziono arduino-cli (PATH ani kopii z Arduino IDE 2). Ustaw zmienną ACS_ARDUINO_CLI na pełną ścieżkę do arduino-cli.exe.');
    return exe;
  }
  function runQuick(exe,args,timeout=20000){
    return new Promise((resolve,reject)=>{
      execFile(exe,args,{windowsHide:true,timeout,maxBuffer:4*1024*1024},(err,stdout,stderr)=>{
        if(err)return reject(fail(502,'CLI_FAILED',String(stderr||err.message).replace(ANSI,'').slice(0,400)));
        resolve(String(stdout||''));
      });
    });
  }
  function parseJson(text){try{return JSON.parse(text);}catch{throw fail(502,'CLI_BAD_JSON','arduino-cli zwróciło niepoprawny JSON.');}}

  async function detect(){
    const exe=await resolveCli();
    if(!exe)return {available:false,message:'Nie wykryto arduino-cli. Arduino IDE 2 zawiera własną kopię; jeśli jest w innym miejscu, ustaw ACS_ARDUINO_CLI.'};
    try{
      const out=await runQuick(exe,['version'],6000);
      return {available:true,path:exe,version:out.replace(ANSI,'').trim().slice(0,200)};
    }catch(e){return {available:false,path:exe,message:'arduino-cli znaleziono, ale nie uruchamia się: '+e.message};}
  }

  // Normalizacja dwóch formatów JSON (starsze: tablica, nowsze: obiekt z detected_ports).
  async function boards(){
    const exe=await requireCli();
    const data=parseJson(await runQuick(exe,['board','list','--format','json']));
    const rows=Array.isArray(data)?data:Array.isArray(data.detected_ports)?data.detected_ports:[];
    return {ports:rows.map(item=>{
      const port=item.port||item;
      const matches=item.matching_boards||item.boards||[];
      return {address:String(port.address||''),protocol:String(port.protocol||''),label:String(port.label||port.protocol_label||''),
        boards:matches.map(b=>({name:String(b.name||''),fqbn:String(b.fqbn||'')}))};
    })};
  }
  async function boardSearch(query){
    const q=String(query||'').trim();
    if(q.length>60||(q&&!/^[\w .+-]+$/.test(q))||q.startsWith('-'))throw fail(400,'INVALID_QUERY','Niepoprawne zapytanie o płytkę.');
    const exe=await requireCli();
    const args=['board','listall','--format','json'];if(q)args.push(q);
    const data=parseJson(await runQuick(exe,args,30000));
    const rows=Array.isArray(data)?data:Array.isArray(data.boards)?data.boards:[];
    return {boards:rows.slice(0,60).map(b=>({name:String(b.name||''),fqbn:String(b.fqbn||'')})).filter(b=>b.fqbn)};
  }
  async function cores(){
    const exe=await requireCli();
    const data=parseJson(await runQuick(exe,['core','list','--format','json']));
    const rows=Array.isArray(data)?data:Array.isArray(data.platforms)?data.platforms:[];
    return {cores:rows.map(c=>({id:String(c.id||''),version:String(c.installed_version||c.installed||c.version||'')}))};
  }

  // Użytkownicy wklejają różne formy: ścieżkę do pliku .ino, „Kopiuj jako ścieżkę” (w cudzysłowie), końcowy ukośnik.
  // Przyjmujemy je wszystkie i sprowadzamy do folderu szkicu.
  function normalizeFolderInput(v){
    let d=String(v||'').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g,'').trim();
    if(/\.ino$/i.test(d)){const base=/^[A-Za-z]:|\\/.test(d)?path.win32:path;d=base.dirname(d);}
    if(d.length>3)d=d.replace(/[\\/]+$/,'');
    return d;
  }
  // --- Bezpieczny dostęp do plików szkicu ---
  function openSketch(folder){
    let dir=normalizeFolderInput(folder);
    if(!dir||!path.isAbsolute(dir)||dir.includes('\0'))throw fail(400,'INVALID_FOLDER','Podaj pełną ścieżkę folderu szkicu.');
    let real;
    try{real=fsApi.realpathSync(dir);if(!fsApi.statSync(real).isDirectory())throw 0;}
    catch{throw fail(400,'BAD_DIRECTORY','Nie można otworzyć wskazanego folderu.');}
    const name=path.basename(real);
    if(!fsApi.existsSync(path.join(real,name+'.ino')))
      throw fail(400,'NOT_A_SKETCH','Folder musi zawierać plik '+name+'.ino o nazwie zgodnej z nazwą folderu (wymóg Arduino).');
    return {real,name};
  }
  function within(root,target){const rel=path.relative(root,target);return rel!==''&&!rel.startsWith('..')&&!path.isAbsolute(rel);}
  function resolveFile(real,rel,mustExist){
    const clean=String(rel||'').replace(/\\/g,'/');
    if(!clean||clean.includes('\0')||path.isAbsolute(clean)||clean.split('/').some(p=>!p||p==='.'||p==='..'||p.startsWith('.')))
      throw fail(400,'INVALID_PATH','Niedozwolona ścieżka pliku.');
    if(!CODE_EXT.test(clean))throw fail(400,'EXT_NOT_ALLOWED','Dozwolone rozszerzenia: .ino .h .hpp .hh .hxx .inc .tpp .ipp .c .cc .cpp .cxx');
    const target=path.resolve(real,clean);
    if(!within(real,target))throw fail(400,'INVALID_PATH','Ścieżka wychodzi poza folder szkicu.');
    const exists=fsApi.existsSync(target);
    if(mustExist&&!exists)throw fail(404,'NOT_FOUND','Plik nie istnieje.');
    try{
      const probe=exists?fsApi.realpathSync(target):path.join(fsApi.realpathSync(path.dirname(target)),path.basename(target));
      if(!within(real,probe))throw 0;
    }catch{throw fail(400,'INVALID_PATH','Ścieżka (lub dowiązanie) wychodzi poza folder szkicu.');}
    return {target,clean,exists};
  }

  function listFiles(folder){
    const {real,name}=openSketch(folder);
    const files=[];
    (function walk(dir,depth){
      let entries;try{entries=fsApi.readdirSync(dir,{withFileTypes:true});}catch{return;}
      entries.sort((a,b)=>a.name.localeCompare(b.name));
      for(const e of entries){
        if(files.length>=MAX_LIST)return;
        const full=path.join(dir,e.name);
        if(e.isDirectory()){if(depth<MAX_DEPTH&&!SKIP_DIRS.has(e.name)&&!e.name.startsWith('.'))walk(full,depth+1);}
        else if(e.isFile()&&CODE_EXT.test(e.name)){
          let size=0;try{size=fsApi.statSync(full).size;}catch{}
          files.push({path:posix(path.relative(real,full)),size});
        }
      }
    })(real,0);
    const rank=p=>{const base=p.split('/').pop();if(p===name+'.ino')return 0;if(/\.ino$/i.test(p)&&!p.includes('/'))return 1;if(!p.includes('/')){return /\.(h|hpp|hh|hxx|inc|tpp|ipp)$/i.test(p)?2:3;}return /\.(h|hpp|hh|hxx|inc|tpp|ipp)$/i.test(base)?4:5;};
    files.sort((a,b)=>rank(a.path)-rank(b.path)||a.path.localeCompare(b.path));
    return {sketch:name,files,totalBytes:files.reduce((s,f)=>s+f.size,0),truncated:files.length>=MAX_LIST};
  }
  function readFile(folder,rel){
    const {real}=openSketch(folder);
    const {target,clean}=resolveFile(real,rel,true);
    const stat=fsApi.statSync(target);
    if(!stat.isFile()||stat.size>MAX_FILE_BYTES)throw fail(413,'FILE_TOO_LARGE','Plik jest zbyt duży (limit 512 KB).');
    const content=fsApi.readFileSync(target,'utf8');
    if(content.includes('\0'))throw fail(415,'BINARY_FILE','Plik wygląda na binarny.');
    return {path:clean,content,hash:sha(content),eol:content.includes('\r\n')?'crlf':'lf'};
  }
  // Zapis: tylko gdy plik na dysku nie zmienił się od odczytu (expectedHash); kopia zapasowa przed nadpisaniem.
  // Zdejmuje atrybut „Tylko do odczytu” z JEDNEGO pliku szkicu (jak `attrib -R`); treści nie zmienia. Wywoływane tylko po zgodzie użytkownika.
  function unlockFile(folder,rel){
    if(job)throw fail(409,'BUSY','Trwa zadanie Arduino (kompilacja, wgrywanie lub monitor) — zmiana atrybutów jest zablokowana.');
    const {real}=openSketch(folder);
    const {target,clean}=resolveFile(real,rel,true);
    const writable=()=>{try{fsApi.accessSync(target,fs.constants.W_OK);return true;}catch{return false;}};
    if(writable())return {path:clean,wasReadOnly:false,changed:false};
    try{fsApi.chmodSync(target,fsApi.statSync(target).mode|0o222);}catch{}
    if(!writable())throw fail(423,'UNLOCK_FAILED','Nie udało się zdjąć blokady zapisu z pliku '+clean+' (to może być uprawnienie NTFS lub plik innego użytkownika). Zmień to ręcznie we Właściwościach pliku lub poleceniem attrib -R "'+target+'".');
    return {path:clean,wasReadOnly:true,changed:true};
  }
  function writeFile(folder,rel,content,expectedHash){
    if(job)throw fail(409,'BUSY','Trwa zadanie Arduino (kompilacja, wgrywanie lub monitor) — zapis jest zablokowany.');
    const {real}=openSketch(folder);
    const {target,clean,exists}=resolveFile(real,rel,false);
    if(typeof content!=='string'||content.includes('\0')||Buffer.byteLength(content,'utf8')>MAX_FILE_BYTES)
      throw fail(413,'INVALID_CONTENT','Treść pliku jest niepoprawna lub większa niż 512 KB.');
    let eol='\n',backup='';
    if(exists){
      const current=fsApi.readFileSync(target,'utf8');
      if(sha(current)!==String(expectedHash||''))
        throw fail(409,'CONFLICT','Plik zmieniono na dysku od chwili odczytu (np. w Arduino IDE). Wczytaj go ponownie.');
      if(current.includes('\r\n'))eol='\r\n';
      const stamp=new Date().toISOString().replace(/[:.]/g,'-');
      const backupFile=path.join(real,'.acs-backup',stamp,clean);
      fsApi.mkdirSync(path.dirname(backupFile),{recursive:true});
      fsApi.writeFileSync(backupFile,current,'utf8');
      backup=posix(path.relative(real,backupFile));
    }else if(expectedHash)throw fail(409,'CONFLICT','Plik nie istnieje, a oczekiwano wersji istniejącej.');
    const text=content.replace(/\r\n/g,'\n').replace(/\n/g,eol);
    fsApi.mkdirSync(path.dirname(target),{recursive:true});
    replaceFile(target,text);
    return {path:clean,hash:sha(text),created:!exists,backup};
  }

  // Zapis „atomowy” (plik tymczasowy + rename). W Windows rename potrafi chwilowo zawieść (EPERM/EBUSY/EACCES), gdy plik
  // trzyma inny program: Arduino IDE, antywirus, indeksowanie, OneDrive. Próbujemy kilka razy, a na końcu zapisujemy bezpośrednio
  // (kopia zapasowa już istnieje). Jeśli i to się nie uda, zgłaszamy czytelny błąd zamiast surowego komunikatu systemu.
  const LOCK_CODES=new Set(['EPERM','EBUSY','EACCES']);
  const sleepMs=ms=>{try{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);}catch{}};
  function replaceFile(target,text){
    // Atrybut „Tylko do odczytu” (typowy dla przykładów skopiowanych z Arduino IDE) daje w Windows to samo EPERM co blokada — rozpoznajemy go wprost.
    if(fsApi.existsSync(target)){
      try{fsApi.accessSync(target,fs.constants.W_OK);}
      catch{throw fail(423,'READ_ONLY','Plik ma atrybut „Tylko do odczytu” (lub brak praw zapisu), więc nie można go zmienić. W Windows: Właściwości pliku → odznacz „Tylko do odczytu”, albo w wierszu poleceń: attrib -R "'+target+'" — potem spróbuj ponownie.');}
    }
    const temp=target+'.acs-tmp';
    const cleanup=()=>{try{fsApi.unlinkSync(temp);}catch{}};
    fsApi.writeFileSync(temp,text,'utf8');
    let lastErr=null;
    for(let i=0;i<6;i++){
      try{fsApi.renameSync(temp,target);return;}
      catch(e){lastErr=e;if(!LOCK_CODES.has(e&&e.code))break;sleepMs(60*(i+1));}
    }
    if(lastErr&&LOCK_CODES.has(lastErr.code)){
      try{fsApi.writeFileSync(target,text,'utf8');cleanup();return;}
      catch(e2){cleanup();lastErr=e2;}
      throw fail(423,'FILE_LOCKED','Nie można zapisać pliku — trzyma go inny program (Arduino IDE, antywirus lub OneDrive). Zamknij plik w innym programie i spróbuj ponownie. Szczegóły: '+(lastErr.code||lastErr.message));
    }
    cleanup();throw lastErr;
  }

  // --- Kompilacja ---
  function parseDiagnostics(log,real){
    const out=[];const re=/^(.*?):(\d+):(\d+): (fatal error|error|warning): (.*)$/;
    for(const raw of log.split(/\r?\n/)){
      const m=re.exec(raw.trim());if(!m)continue;
      let file=m[1].replace(/\\/g,'/');
      const root=real.replace(/\\/g,'/');
      if(file.toLowerCase().startsWith(root.toLowerCase()+'/'))file=file.slice(root.length+1);
      out.push({file,line:Number(m[2]),column:Number(m[3]),severity:m[4]==='warning'?'warning':'error',message:m[5].slice(0,300)});
      if(out.length>=60)break;
    }
    return out;
  }
  function parseUsage(log){
    const usage={};
    let m=/Sketch uses (\d+) bytes \((\d+)%\) of program storage space\. Maximum is (\d+) bytes/.exec(log);
    if(m)usage.flash={bytes:+m[1],percent:+m[2],max:+m[3]};
    m=/Global variables use (\d+) bytes \((\d+)%\) of dynamic memory.*?Maximum is (\d+) bytes/s.exec(log);
    if(m)usage.ram={bytes:+m[1],percent:+m[2],max:+m[3]};
    return usage;
  }
  function stop(reason='Zatrzymano przez użytkownika.'){
    if(!job)return false;
    append('\n[ACS] '+reason+'\n');last.state='stopping';
    const proc=job;
    try{
      if(platform==='win32'&&proc.pid){
        const killer=spawn('taskkill.exe',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
        killer.on('error',()=>{try{proc.kill();}catch{}});
      }else if(proc instanceof cp.ChildProcess&&proc.pid>1){
        // POSIX: proces jest liderem własnej grupy (detached) — kończymy całą grupę, także procesy potomne.
        try{process.kill(-proc.pid,'SIGTERM');}catch{proc.kill('SIGTERM');}
      }else proc.kill('SIGTERM');
    }catch{}
    return true;
  }
  // Jedno zadanie naraz (kompilacja, wgrywanie albo monitor) — port szeregowy nie może być współdzielony.
  function startJob(kind,exe,args,meta){
    if(job)throw fail(409,'BUSY','Inne zadanie Arduino już trwa.');
    last={...idleState(),state:'running',kind,startedAt:new Date().toISOString(),folder:meta.folder||'',fqbn:meta.fqbn||'',port:meta.port||'',baud:meta.baud||0,seconds:meta.seconds||0};
    append('[ACS] arduino-cli '+args.join(' ')+'\n');
    let proc,timedOut=false;
    try{
      proc=spawn(exe,args,{cwd:meta.cwd,windowsHide:true,detached:platform!=='win32',stdio:[meta.keepStdin?'pipe':'ignore','pipe','pipe'],env});
    }catch(e){last.state='error';last.error=e.message;throw fail(500,'SPAWN_FAILED',e.message);}
    job=proc;
    proc.stdout.on('data',append);proc.stderr.on('data',append);
    if(proc.stdin&&proc.stdin.on)proc.stdin.on('error',()=>{});
    proc.on('error',e=>{last.error=e.message;last.state='error';append('\n[ACS] Błąd: '+e.message+'\n');});
    proc.on('close',(code,signal)=>{
      if(timer){clearTimeout(timer);timer=null;}
      if(job===proc)job=null;
      const stopping=last.state==='stopping';
      last.exitCode=code;last.finishedAt=new Date().toISOString();
      if(kind!=='monitor'){last.diagnostics=parseDiagnostics(last.log,meta.folder||'');last.usage=parseUsage(last.log);}
      last.state=stopping?(timedOut&&meta.timeoutOk?'completed':'stopped'):last.error?'error':(kind==='monitor'?'completed':code===0?'completed':'failed');
      append('\n[ACS] Zakończono: '+last.state+' (kod '+code+', sygnał '+(signal||'brak')+').\n');
    });
    timer=setTimeout(()=>{timedOut=true;stop(meta.timeoutOk?'Upłynął czas obserwacji.':'Przekroczono limit 10 minut.');},meta.timeoutMs||MAX_TASK_MS);
    if(timer.unref)timer.unref();
    return {state:last.state,kind,folder:meta.folder||'',fqbn:meta.fqbn||'',port:meta.port||''};
  }
  function checkFqbn(fqbn){
    const board=String(fqbn||'').trim();
    if(!FQBN.test(board)||board.length>200)throw fail(400,'INVALID_FQBN','Niepoprawny FQBN, np. esp32:esp32:esp32 lub arduino:avr:uno.');
    return board;
  }
  // Port musi mieć poprawny format ORAZ być aktualnie widoczny jako port szeregowy w arduino-cli.
  async function checkPort(port){
    const value=String(port||'').trim();
    if(!PORT.test(value))throw fail(400,'INVALID_PORT','Niepoprawny port, np. COM3 lub /dev/ttyUSB0.');
    const seen=(await boards()).ports;
    if(!seen.some(p=>p.address===value&&/serial/i.test(p.protocol)))
      throw fail(400,'PORT_NOT_FOUND','Port '+value+' nie jest teraz widoczny jako port szeregowy. Podłącz płytkę i odśwież listę portów.');
    return value;
  }
  async function compile(folder,fqbn){
    if(job)throw fail(409,'BUSY','Inne zadanie Arduino już trwa.');
    const board=checkFqbn(fqbn);
    const {real}=openSketch(folder);
    const exe=await requireCli();
    return startJob('compile',exe,['compile','--fqbn',board,'--warnings','default',real],{cwd:real,folder:real,fqbn:board});
  }
  // Kompilacja + wgranie jednym poleceniem arduino-cli. Wymaga jawnego potwierdzenia (confirmed===true).
  async function upload(folder,fqbn,port,confirmed){
    if(confirmed!==true)throw fail(400,'CONFIRM_REQUIRED','Wgranie programu na płytkę wymaga jawnego potwierdzenia.');
    if(job)throw fail(409,'BUSY','Inne zadanie Arduino już trwa.');
    const board=checkFqbn(fqbn);
    const {real}=openSketch(folder);
    const exe=await requireCli();
    const target=await checkPort(port);
    return startJob('upload',exe,['compile','--upload','--port',target,'--fqbn',board,'--warnings','default',real],{cwd:real,folder:real,fqbn:board,port:target});
  }
  // Odczyt wyjścia szeregowego przez ustaloną liczbę sekund (arduino-cli monitor), potem automatyczny koniec.
  async function monitor(port,baud,seconds){
    if(job)throw fail(409,'BUSY','Inne zadanie Arduino już trwa.');
    const rate=Number(baud),secs=Number(seconds);
    if(!BAUDS.includes(rate))throw fail(400,'INVALID_BAUD','Niedozwolona prędkość transmisji.');
    if(!Number.isInteger(secs)||secs<1||secs>MAX_MONITOR_SECONDS)throw fail(400,'INVALID_DURATION','Czas obserwacji: 1–'+MAX_MONITOR_SECONDS+' s.');
    const exe=await requireCli();
    const target=await checkPort(port);
    return startJob('monitor',exe,['monitor','--port',target,'--config','baudrate='+rate,'--quiet'],{port:target,baud:rate,seconds:secs,timeoutMs:secs*1000,timeoutOk:true,keepStdin:true});
  }
  function state(){return {...last};}

  return {detect,boards,boardSearch,cores,listFiles,readFile,writeFile,unlockFile,compile,upload,monitor,stop,state};
}
module.exports={makeController,FQBN,sha};
