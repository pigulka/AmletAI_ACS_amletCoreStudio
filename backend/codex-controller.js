/* ACS R0.15.0 — Codex CLI controller.
 * Processes are launched only after explicit user action; the agent runs in a
 * read-only Codex sandbox. One active task, bounded logs and STOP support.
 */
'use strict';
const cp=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const LIMIT_OUTPUT=48000;
const LIMIT_PROMPT=8000;
const MAX_TASK_MS=10*60*1000;
function makeController(options={}) {
  const spawn=options.spawn||cp.spawn;
  const execFile=options.execFile||cp.execFile;
  const platform=options.platform||process.platform;
  const fsApi=options.fs||fs;
  let job=null;
  let last={state:'idle',log:'',exitCode:null,startedAt:null,finishedAt:null,folder:'',error:''};
  let timer=null;
  function append(chunk){
    const s=String(chunk||'');
    last.log=(last.log+s).slice(-LIMIT_OUTPUT);
  }
  function stop(reason='Zatrzymano przez użytkownika.'){
    if(!job)return false;
    append('\n[ACS] '+reason+'\n');
    last.state='stopping';
    const proc=job;
    try {if(platform==='win32'&&proc.pid){
      // taskkill /T closes the child process tree (Codex may be a .cmd shim).
      const killer=spawn('taskkill.exe',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
      killer.on('error',()=>{try{proc.kill()}catch{}});
    } else proc.kill('SIGTERM');}catch{}
    return true;
  }
  function resolveCodex(callback){
    const binary=platform==='win32'?'where.exe':'which';
    execFile(binary,['codex'],{windowsHide:true,timeout:3500,maxBuffer:8192},(err,stdout)=>{
      if(err)return callback(null);
      const lines=String(stdout).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      callback(lines[0]||null);
    });
  }
  function detect(callback){
    resolveCodex(found=>{
      if(!found)return callback({available:false,message:'Nie wykryto Codex CLI w PATH. Zainstaluj i zaloguj Codex na komputerze.'});
      execFile(found,['--version'],{windowsHide:true,timeout:5000,maxBuffer:2048,shell:platform==='win32'&&/\.cmd$/i.test(found)},(err,stdout,stderr)=>{
        callback({available:!err,path:found,version:String(stdout||stderr||'').trim().slice(0,256),message:err?'Codex jest wykryty, ale nie można uruchomić --version.':''});
      });
    });
  }
  function start(data,callback){
    if(job)return callback({code:409,errorCode:'BUSY',message:'Codex wykonuje już analizę.'});
    const folder=String(data.folder||'').trim();
    const prompt=String(data.prompt||'').trim();
    if(!folder||!path.isAbsolute(folder)||!prompt||prompt.length>LIMIT_PROMPT)
      return callback({code:400,errorCode:'INVALID_INPUT',message:'Podaj pełną ścieżkę katalogu i polecenie (maks. 8000 znaków).'});
    let stat;
    try{stat=fsApi.statSync(folder)}catch{return callback({code:400,errorCode:'BAD_DIRECTORY',message:'Nie można otworzyć wskazanego katalogu.'});}
    if(!stat.isDirectory())return callback({code:400,errorCode:'BAD_DIRECTORY',message:'Ścieżka nie jest katalogiem.'});
    resolveCodex(exe=>{
      if(!exe)return callback({code:404,errorCode:'CODEX_MISSING',message:'Codex CLI nie jest dostępny w PATH.'});
      if(job)return callback({code:409,errorCode:'BUSY',message:'Codex wykonuje już analizę.'});
      const instruction='Wyłącznie analizuj i opisz projekt. NIE zmieniaj, nie twórz ani nie usuwaj plików. Nie uruchamiaj instalacji. Odpowiedz po polsku.\n\nZadanie użytkownika:\n'+prompt;
      const args=['exec','--sandbox','read-only','--skip-git-repo-check','--json','-'];
      last={state:'running',log:'',exitCode:null,startedAt:new Date().toISOString(),finishedAt:null,folder,error:''};
      let proc;
      try{
        proc=spawn(exe,args,{cwd:folder,shell:platform==='win32'&&/\.(cmd|bat)$/i.test(exe),windowsHide:true,stdio:['pipe','pipe','pipe'],env:process.env});
      }catch(e){last.state='error';last.error=e.message;return callback({code:500,errorCode:'SPAWN_FAILED',message:e.message});}
      job=proc;
      proc.stdout.on('data',append);
      proc.stderr.on('data',append);
      proc.on('error',e=>{last.error=e.message;last.state='error';append('\n[ACS] Błąd: '+e.message+'\n');});
      proc.on('close',(code,signal)=>{
        if(timer){clearTimeout(timer);timer=null;}
        if(job===proc)job=null;
        const wasStopping=last.state==='stopping';
        last.exitCode=code;last.finishedAt=new Date().toISOString();
        last.state=wasStopping?'stopped':last.error?'error':code===0?'completed':'error';
        append('\n[ACS] Zakończono: '+last.state+' (kod '+code+', sygnał '+(signal||'brak')+').\n');
      });
      timer=setTimeout(()=>stop('Przekroczono limit 10 minut.'),MAX_TASK_MS);
      proc.stdin.on('error',()=>{});
      proc.stdin.end(instruction);
      callback(null,{state:last.state,folder});
    });
  }
  function state(){return {...last,log:last.log};}
  return {detect,start,stop,state};
}
module.exports={makeController};
