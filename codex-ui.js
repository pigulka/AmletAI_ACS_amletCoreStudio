/* ACS Codex panel — wszystkie połączenia tylko z lokalnym czytnikiem ACS. */
(function(){'use strict';
 const BASE='http://127.0.0.1:8765';
 const el=id=>document.getElementById(id);
 let token='', polling=null;
 function info(text){if(el('acsCodexInfo'))el('acsCodexInfo').textContent=text;}
 function state(text){if(el('acsCodexState'))el('acsCodexState').textContent=text;}
 async function session(){
   if(token)return token;
   const r=await fetch(BASE+'/session',{credentials:'omit',mode:'cors'});
   if(!r.ok)throw Error('Backend WWW/PDF nie udostępnia sesji: HTTP '+r.status);
   const obj=await r.json();token=obj.token;return token;
 }
 async function request(route,body){
   const key=await session();const r=await fetch(BASE+'/codex/'+route,{method:body===undefined?'GET':'POST',credentials:'omit',mode:'cors',headers:{'X-ACS-Session':key,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
   const obj=await r.json();if(!r.ok)throw Error(obj.message||obj.errorCode||'HTTP '+r.status);return obj;
 }
 async function detect(){info('Sprawdzam Codex CLI…');try{const d=await request('detect');info(d.available?'Wykryto: '+d.version+' · '+d.path:(d.message||'Codex CLI niedostępny'));}catch(e){info('Błąd wykrywania: '+e.message);}}
 async function refresh(){
   try{const d=await request('status');state(d.state==='running'?'Analiza trwa…':d.state==='stopping'?'Zatrzymywanie…':d.state==='completed'?'Zakończono':d.state==='stopped'?'Zatrzymano':d.state==='error'?'Błąd':'Gotowy');
     el('acsCodexLog').textContent=d.log||d.error||'Brak uruchomionych analiz.';
     const busy=['running','stopping'].includes(d.state);
     el('acsCodexRun').disabled=busy;el('acsCodexStop').disabled=!busy;
     if(!busy&&polling){clearInterval(polling);polling=null;}
   }catch(e){state('Backend niedostępny: '+e.message);if(polling){clearInterval(polling);polling=null;}}
 }
 async function run(){
   const folder=el('acsCodexFolder').value.trim();const prompt=el('acsCodexPrompt').value.trim();
   if(!folder||!prompt){info('Wpisz pełną ścieżkę projektu i polecenie.');return;}
   el('acsCodexRun').disabled=true;
   try{await request('start',{folder,prompt});info('Uruchomiono analizę w trybie read-only.');await refresh();if(!polling)polling=setInterval(refresh,1100);}
   catch(e){info('Nie uruchomiono: '+e.message);el('acsCodexRun').disabled=false;}
 }
 async function stop(){try{await request('stop',{});state('Zatrzymywanie…');await refresh();}catch(e){info('STOP: '+e.message);}}
 function init(){el('acsCodexDetect')?.addEventListener('click',detect);el('acsCodexRun')?.addEventListener('click',run);el('acsCodexStop')?.addEventListener('click',stop);}
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
