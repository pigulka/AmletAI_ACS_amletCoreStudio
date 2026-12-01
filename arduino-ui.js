/* ACS R0.23.2 — panel Arduino (arduino-cli). Połączenia wyłącznie z lokalnym backendem ACS.
 * Zapis plików zawsze po jawnym porównaniu zmian i potwierdzeniu użytkownika.
 * Cała treść wstawiana do DOM przez textContent (bez innerHTML).
 */
(function(){'use strict';
 const BASE='http://127.0.0.1:8765';
 const LS_FOLDER='acs_arduino_folder',LS_FQBN='acs_arduino_fqbn';
 const PRESETS=[
  ['ESP32 Dev Module','esp32:esp32:esp32'],['ESP32-S3 Dev Module','esp32:esp32:esp32s3'],['ESP32-C3 Dev Module','esp32:esp32:esp32c3'],
  ['Arduino Uno','arduino:avr:uno'],['Arduino Nano','arduino:avr:nano'],['Arduino Mega 2560','arduino:avr:mega'],
  ['Raspberry Pi Pico (rdzeń Earle Philhower)','rp2040:rp2040:rpipico'],['Raspberry Pi Pico W (rdzeń Earle Philhower)','rp2040:rp2040:rpipicow']];
 const el=id=>document.getElementById(id);
 let token='',polling=null,sketch=null,files=[],current=null,compared=null,sketchMeta={totalBytes:0,truncated:false};
 // current = {path,content,hash,isNew}; compared = {added,removed} po udanym porównaniu

 function h(tag,props,...kids){const n=document.createElement(tag);Object.assign(n,props||{});kids.flat().forEach(k=>n.append(k));return n;}
 function info(t){const n=el('acsArdInfo');if(n)n.textContent=t;}
 function norm(t){return String(t||'').replace(/\r\n/g,'\n');}
 function store(k,v){try{localStorage.setItem(k,v);}catch(_){}}
 function load(k){try{return localStorage.getItem(k)||'';}catch(_){return '';}}

 async function session(){
  if(token)return token;
  const r=await fetch(BASE+'/session',{credentials:'omit',mode:'cors'});
  if(!r.ok)throw Error('Backend nie udostępnia sesji (HTTP '+r.status+'). Uruchom START_WINDOWS.bat.');
  token=(await r.json()).token;return token;
 }
 async function api(route,body){
  const key=await session();
  const r=await fetch(BASE+'/arduino/'+route,{method:body===undefined?'GET':'POST',credentials:'omit',mode:'cors',
   headers:{'X-ACS-Session':key,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  let obj={};try{obj=await r.json();}catch(_){}
  if(!r.ok){const err=Error(obj.message||obj.errorCode||'HTTP '+r.status);err.errorCode=obj.errorCode||'';throw err;}
  return obj;
 }
 // Pole przyjmuje też ścieżkę pliku .ino, ścieżkę w cudzysłowie („Kopiuj jako ścieżkę”) i końcowy ukośnik.
 function cleanFolder(v){
  let d=String(v||'').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g,'').trim();
  if(/\.ino$/i.test(d))d=d.replace(/[\\/][^\\/]*$/,'');
  if(d.length>3)d=d.replace(/[\\/]+$/,'');
  return d;
 }
 const folder=()=>{const raw=el('acsArdFolder').value,c=cleanFolder(raw);if(c!==raw.trim())el('acsArdFolder').value=c;return c;};
 const fqbn=()=>el('acsArdFqbn').value.trim();

 // --- Diff liniowy (LCS z obcięciem wspólnych początku i końca) ---
 function diffLines(aText,bText){
  const a=norm(aText).split('\n'),b=norm(bText).split('\n');
  let s=0;while(s<a.length&&s<b.length&&a[s]===b[s])s++;
  let ea=a.length,eb=b.length;while(ea>s&&eb>s&&a[ea-1]===b[eb-1]){ea--;eb--;}
  const x=a.slice(s,ea),y=b.slice(s,eb),out=[];
  for(let i=0;i<s;i++)out.push({t:' ',s:a[i]});
  if(x.length*y.length>4e6){x.forEach(l=>out.push({t:'-',s:l}));y.forEach(l=>out.push({t:'+',s:l}));}
  else{
   const n=x.length,m=y.length,w=m+1,L=new Uint32Array((n+1)*w);
   for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)L[i*w+j]=x[i]===y[j]?L[(i+1)*w+j+1]+1:Math.max(L[(i+1)*w+j],L[i*w+j+1]);
   let i=0,j=0;
   while(i<n&&j<m){
    if(x[i]===y[j]){out.push({t:' ',s:x[i]});i++;j++;}
    else if(L[(i+1)*w+j]>=L[i*w+j+1]){out.push({t:'-',s:x[i++]});}
    else out.push({t:'+',s:y[j++]});
   }
   while(i<n)out.push({t:'-',s:x[i++]});while(j<m)out.push({t:'+',s:y[j++]});
  }
  for(let i=ea;i<a.length;i++)out.push({t:' ',s:a[i]});
  return out;
 }
 // Widok różnic: 'split' (obok siebie, z numerami linii) lub 'unified'.
 const LS_DIFF='acs_ard_diff_mode';
 let diffMode=load(LS_DIFF)==='unified'?'unified':'split',lastDiff=null;
 function foldRows(n,keepFn){ // zwraca listę indeksów do pokazania / liczników pominięć
  const CONTEXT=3,keep=new Array(n).fill(false);
  for(let i=0;i<n;i++)if(keepFn(i))for(let k=Math.max(0,i-CONTEXT);k<=Math.min(n-1,i+CONTEXT);k++)keep[k]=true;
  return keep;
 }
 const skipText=n=>'… '+n+' niezmienionych linii …';
 function renderUnified(entries,box){
  const keep=foldRows(entries.length,i=>entries[i].t!==' ');let skipped=0;
  entries.forEach((e,i)=>{
   if(!keep[i]){skipped++;return;}
   if(skipped){box.append(h('div',{className:'acs-ard-diff-skip',textContent:skipText(skipped)}));skipped=0;}
   box.append(h('div',{className:'acs-ard-diff-line acs-ard-diff-'+(e.t==='+'?'add':e.t==='-'?'del':'ctx'),textContent:e.t+' '+e.s}));
  });
  if(skipped)box.append(h('div',{className:'acs-ard-diff-skip',textContent:skipText(skipped)}));
 }
 function renderSplit(entries,box){
  // numeruj linie i sparuj kolejne serie „-” z „+”
  const rows=[];let ln=0,rn=0,i=0;
  while(i<entries.length){
   const e=entries[i];
   if(e.t===' '){ln++;rn++;rows.push({l:[ln,e.s],r:[rn,e.s],chg:false});i++;continue;}
   const dels=[],adds=[];
   while(i<entries.length&&entries[i].t==='-'){dels.push([++ln,entries[i].s]);i++;}
   while(i<entries.length&&entries[i].t==='+'){adds.push([++rn,entries[i].s]);i++;}
   for(let k=0;k<Math.max(dels.length,adds.length);k++)rows.push({l:dels[k]||null,r:adds[k]||null,chg:true});
  }
  const keep=foldRows(rows.length,k=>rows[k].chg);let skipped=0;
  const skipRow=n=>h('div',{className:'acs-dr acs-dr-wrap'},h('div',{className:'acs-dr-skip',textContent:skipText(n)}));
  rows.forEach((r,k)=>{
   if(!keep[k]){skipped++;return;}
   if(skipped){box.append(skipRow(skipped));skipped=0;}
   box.append(h('div',{className:'acs-dr'},
    h('div',{className:'acs-dn',textContent:r.l?String(r.l[0]):''}),
    h('div',{className:'acs-dc'+(r.chg?(r.l?' old':' empty'):''),textContent:r.l?r.l[1]:''}),
    h('div',{className:'acs-dn',textContent:r.r?String(r.r[0]):''}),
    h('div',{className:'acs-dc'+(r.chg?(r.r?' new':' empty'):''),textContent:r.r?r.r[1]:''})));
  });
  if(skipped)box.append(skipRow(skipped));
 }
 function renderDiff(entries,box=el('acsArdDiff')){
  box.replaceChildren();
  const split=diffMode==='split';
  box.classList.toggle('acs-diff-split',split);
  (split?renderSplit:renderUnified)(entries,box);
  if(box.id==='acsArdDiff')lastDiff=entries;
  box.hidden=false;
 }
 function syncDiffButton(){const b=el('acsArdDiffMode');if(b)b.textContent=diffMode==='split'?'Różnice: obok siebie':'Różnice: jedna kolumna';}
 function toggleDiffMode(){
  diffMode=diffMode==='split'?'unified':'split';store(LS_DIFF,diffMode);syncDiffButton();
  if(lastDiff&&!el('acsArdDiff').hidden)renderDiff(lastDiff);
 }

 // --- Zakładki i pasek stanu ---
 const LS_TAB='acs_ard_tab',TABS=['sketch','loop','build'];
 function setTab(name){
  if(!TABS.includes(name))name='sketch';
  document.querySelectorAll('.acs-ard-tab').forEach(b=>{const on=b.dataset.tab===name;b.setAttribute('aria-selected',String(on));b.tabIndex=on?0:-1;});
  document.querySelectorAll('[data-ard-tab]').forEach(n=>n.classList.toggle('acs-ard-tab-off',n.dataset.ardTab!==name));
  store(LS_TAB,name);
 }
 // Klawiatura w zakładkach (wzorzec WAI-ARIA): strzałki, Home, End; fokus idzie za wyborem.
 function tabKeys(e){
  const k=e.key;if(!['ArrowLeft','ArrowRight','Home','End'].includes(k))return;
  const tabs=[...document.querySelectorAll('.acs-ard-tab')];const i=tabs.indexOf(document.activeElement);if(i<0)return;
  e.preventDefault();
  const n=k==='Home'?0:k==='End'?tabs.length-1:(i+(k==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
  setTab(tabs[n].dataset.tab);tabs[n].focus();
 }
 // Konfiguracja (folder/płytka/port) zwija się po wczytaniu szkicu, by zostawić miejsce na pracę.
 function collapseSetup(){
  const d=el('acsArdSetup');if(!d)return;
  if(sketch&&fqbn())d.open=false;
  const hint=el('acsArdSetupHint');
  if(hint)hint.textContent=d.open?'po wczytaniu szkicu zwija się automatycznie':'kliknij, aby zmienić folder, płytkę lub port';
 }
 function updateStrip(d){
  const set=(id,t,title)=>{const n=el(id);if(n){n.textContent=t;n.title=title||t;}};
  const sk=sketch||'',fq=fqbn(),pt=el('acsArdPort')?el('acsArdPort').value.trim():'';
  set('acsArdStripSketch','Szkic: '+(sk||'—'));
  set('acsArdStripBoard','Płytka: '+(fq||'—'),fq);
  set('acsArdStripPort','Port: '+(pt||'—'));
  if(d){
   const lvl={running:'run',stopping:'run',completed:'ok',failed:'err',error:'err',stopped:'warn'}[d.state]||'idle';
   const st=el('acsArdStripState');st.dataset.level=lvl;
   const txt=d.state==='idle'?'Gotowy':stateText(d);
   el('acsArdStripStateText').textContent=txt;st.title=txt;
  }
 }

 // --- Raport środowiska: jedno kliknięcie zamiast zgadywania, co jest nie tak ---
 function maskPath(t){return String(t||'').replace(/([A-Za-z]:\\Users\\)[^\\]+/g,'$1…').replace(/(\/(?:home|Users)\/)[^/]+/g,'$1…');}
 async function envReport(){
  const box=el('acsArdReportBox'),pre=el('acsArdReport');box.hidden=false;pre.textContent='Sprawdzam…';
  const L=[],ok=(c,t)=>L.push((c?'[OK]   ':'[BRAK] ')+t);
  L.push('ACS '+(document.title.match(/R\d+\.\d+\.\d+/)||[''])[0]+' · '+new Date().toLocaleString());
  let up=false;
  try{const st=await api('status');up=true;ok(true,'Backend lokalny odpowiada ('+(st&&st.state||'idle')+')');}
  catch(e){ok(false,'Backend lokalny: '+e.message+' — uruchom START_WINDOWS.bat');}
  if(up){
   try{const d=await api('detect');ok(d.available,'arduino-cli: '+(d.available?d.version+' · '+maskPath(d.path):(d.message||'nie znaleziono')));
    if(d.available){
     try{const c=await api('cores');const ids=c.cores.map(x=>x.id+' '+x.version);ok(ids.length>0,'Rdzenie: '+(ids.join(', ')||'brak — zainstaluj w Arduino IDE 2 (Menedżer płytek)'));
      const need=[['esp32:esp32','ESP32'],['rp2040:rp2040','RP2040 (Earle Philhower)'],['arduino:mbed_rp2040','RP2040 (Arduino Mbed)'],['arduino:avr','Arduino AVR (Uno/Nano)']];
      need.forEach(([id,n])=>L.push('       '+(c.cores.some(x=>x.id===id)?'+ ':'- ')+n+' ('+id+')'));
     }catch(e){ok(false,'Rdzenie: '+e.message);}
     try{const b=await api('boards');const rows=b.ports.map(p=>p.address+' ['+p.protocol+']'+(p.boards.length?' → '+p.boards.map(x=>x.name+' '+x.fqbn).join('; '):' (płytka nierozpoznana)'));
      ok(b.ports.length>0,'Porty: '+(rows.join(' | ')||'brak — podłącz płytkę kablem USB z transmisją danych'));
     }catch(e){ok(false,'Porty: '+e.message);}
    }
   }catch(e){ok(false,'arduino-cli: '+e.message);}
  }
  L.push('Szkic: '+(sketch||'—')+' · płytka: '+(fqbn()||'—')+' · port: '+(el('acsArdPort').value.trim()||'—'));
  L.push('Klucz OpenAI w tej sesji: '+(window.acsArduino.apiKey()?'jest':'brak'));
  L.push('Przeglądarka: '+navigator.userAgent.replace(/\s+/g,' ').slice(0,110));
  pre.textContent=L.join('\n');
 }
 async function copyReport(){
  const t=el('acsArdReport').textContent;
  try{await navigator.clipboard.writeText(t);info('Raport skopiowano do schowka.');}
  catch(_){const r=document.createRange();r.selectNodeContents(el('acsArdReport'));const s=getSelection();s.removeAllRanges();s.addRange(r);info('Zaznaczono raport — skopiuj Ctrl+C.');}
 }

 // --- Narzędzie i płytki ---
 async function detect(){
  info('Sprawdzam arduino-cli…');
  try{const d=await api('detect');info(d.available?'Wykryto: '+d.version+' · '+d.path:(d.message||'arduino-cli niedostępne'));}
  catch(e){info('Błąd wykrywania: '+e.message);}
 }
 function listChoices(target,rows,onPick){
  target.replaceChildren();
  if(!rows.length){target.append(h('span',{className:'acs-ws-status',textContent:'Brak wyników.'}));return;}
  rows.forEach(r=>target.append(h('button',{type:'button',className:'acs-codex-button acs-ard-chip',textContent:r.label,title:r.title||'',onclick:()=>onPick(r)})));
 }
 function setFqbn(v){el('acsArdFqbn').value=v;store(LS_FQBN,v);updateStrip();}
 async function detectPorts(){
  const box=el('acsArdBoardResults');box.replaceChildren(h('span',{className:'acs-ws-status',textContent:'Szukam podłączonych płytek…'}));
  try{
   const d=await api('boards');const rows=[];
   d.ports.forEach(p=>{
    if(p.boards.length)p.boards.forEach(b=>rows.push({label:p.address+' · '+b.name,title:b.fqbn,fqbn:b.fqbn,port:p.address,serial:/serial/i.test(p.protocol)}));
    else rows.push({label:p.address+' · nierozpoznana ('+(p.label||p.protocol)+')',title:'Wybierz płytkę z listy lub wyszukiwarki',fqbn:'',port:p.address,serial:/serial/i.test(p.protocol)});
   });
   listChoices(box,rows,r=>{if(r.port&&r.serial){el('acsArdPort').value=r.port;updateStrip();}if(r.fqbn){setFqbn(r.fqbn);info('Wybrano płytkę '+r.fqbn+(r.serial?' na porcie '+r.port:'')+'.');}else info('Ta płytka nie została rozpoznana — wybierz FQBN ręcznie (port ustawiono: '+r.port+').');});
  }catch(e){box.replaceChildren(h('span',{className:'acs-ws-status',textContent:'Błąd: '+e.message}));}
 }
 async function searchBoards(){
  const box=el('acsArdBoardResults');box.replaceChildren(h('span',{className:'acs-ws-status',textContent:'Szukam płytek zainstalowanych rdzeni…'}));
  try{
   const d=await api('boardsearch?q='+encodeURIComponent(el('acsArdBoardQuery').value.trim()));
   listChoices(box,d.boards.map(b=>({label:b.name,title:b.fqbn,fqbn:b.fqbn})),r=>{setFqbn(r.fqbn);info('Wybrano FQBN: '+r.fqbn);});
  }catch(e){box.replaceChildren(h('span',{className:'acs-ws-status',textContent:'Błąd: '+e.message}));}
 }

 // --- Pliki szkicu ---
 async function loadSketch(){
  const dir=folder();if(!dir){info('Wklej pełną ścieżkę folderu szkicu.');return;}
  try{
   const d=await api('files',{folder:dir});
   sketch=d.sketch;files=d.files;sketchMeta={totalBytes:d.totalBytes||0,truncated:!!d.truncated};store(LS_FOLDER,dir);
   renderFiles();updateStrip();collapseSetup();info(summary()+' Wybierz plik, aby go otworzyć.');
   const main=files.find(f=>f.path===sketch+'.ino');if(main)await openFile(main.path);
  }catch(e){sketch=null;files=[];renderFiles();info('Nie wczytano: '+e.message);}
 }
 async function refreshFiles(){
  const d=await api('files',{folder:folder()});sketch=d.sketch;files=d.files;sketchMeta={totalBytes:d.totalBytes||0,truncated:!!d.truncated};renderFiles();return d;
 }
 async function reopenCurrent(){if(current&&!current.isNew&&files.some(f=>f.path===current.path))await openFile(current.path);}
 function kb(n){return n<1024?n+' B':(n/1024).toFixed(1)+' KB';}
 function summary(){
  const c=ext=>files.filter(f=>ext.test(f.path)).length;
  const parts=[c(/\.ino$/i)+' .ino',c(/\.(h|hpp|hh|hxx|inc|tpp|ipp)$/i)+' nagłówków',c(/\.(c|cc|cpp|cxx)$/i)+' źródeł'];
  return 'Szkic „'+sketch+'”: '+files.length+' plików ('+parts.join(', ')+', '+kb(sketchMeta.totalBytes)+').'+(sketchMeta.truncated?' Lista została ucięta (limit plików).':'');
 }
 function renderFiles(){
  const box=el('acsArdFiles');box.replaceChildren();
  if(files.length)box.append(h('div',{className:'acs-ws-status',textContent:files.length+' plików · '+kb(sketchMeta.totalBytes)+(sketchMeta.truncated?' · lista ucięta':'')}));
  files.forEach(f=>box.append(h('button',{type:'button',className:'acs-ard-file'+(current&&current.path===f.path?' active':''),title:f.path+' · '+kb(f.size),onclick:()=>openFile(f.path)},[h('span',{textContent:f.path}),h('small',{className:'acs-ard-fsize',textContent:kb(f.size)})])));
 }
 function resetProposal(){compared=null;el('acsArdDiff').hidden=true;el('acsArdDiff').replaceChildren();el('acsArdApply').disabled=true;}
 async function openFile(rel){
  try{
   const d=await api('read',{folder:folder(),path:rel});
   current={path:d.path,content:d.content,hash:d.hash,isNew:false};
   showCurrent();resetProposal();renderFiles();
  }catch(e){info('Nie otwarto pliku: '+e.message);}
 }
 function showCurrent(){
  el('acsArdSelected').textContent=current?current.path+(current.isNew?' (nowy plik)':''):'Nie wybrano pliku';
  el('acsArdCurrent').textContent=current?(current.isNew?'(nowy plik — brak zawartości na dysku)':current.content):'';
 }
 function newFile(){
  const name=el('acsArdNewName').value.trim();
  if(!sketch){info('Najpierw wczytaj szkic.');return;}
  if(!/^[\w][\w .-]*\.(ino|h|hpp|hh|hxx|inc|tpp|ipp|c|cc|cpp|cxx)$/i.test(name)||name.includes('..')){info('Nazwa pliku: litery/cyfry/_ i rozszerzenie .ino .h .hpp .hh .hxx .inc .tpp .ipp .c .cc .cpp .cxx');return;}
  current={path:name,content:'',hash:'',isNew:true};
  showCurrent();resetProposal();renderFiles();el('acsArdNewName').value='';
  info('Nowy plik '+name+': wklej propozycję, porównaj i zastosuj.');
 }
 function compare(){
  if(!current){info('Najpierw wybierz plik.');return;}
  const proposal=el('acsArdProposal').value;
  if(!proposal.trim()){info('Propozycja jest pusta.');return;}
  const entries=diffLines(current.content,proposal);
  const added=entries.filter(e=>e.t==='+').length,removed=entries.filter(e=>e.t==='-').length;
  renderDiff(entries);
  if(!added&&!removed){compared=null;el('acsArdApply').disabled=true;info('Brak różnic względem pliku na dysku.');return;}
  compared={added,removed,text:proposal};
  el('acsArdApply').disabled=false;
  info('Różnice: +'+added+' / −'+removed+' linii. Sprawdź je i kliknij „Zastosuj zmiany”.');
 }
 // --- Plik „Tylko do odczytu”: wyjaśnienie + zdjęcie atrybutu jednym przyciskiem (tylko za zgodą, tylko dla tego pliku) ---
 const LOCK_EXPLAIN=p=>'ACS nie może zapisać pliku „'+p+'”, bo ma atrybut „Tylko do odczytu”. To częste przy plikach skopiowanych z przykładów Arduino IDE lub z folderów instalacyjnych. '
  +'Przycisk zdejmie ten atrybut wyłącznie z tego jednego pliku (to samo co „attrib -R”); treść pliku się nie zmieni, a przed każdym zapisem ACS nadal robi kopię zapasową.';
 function hideLock(){const b=el('acsArdLock');b.hidden=true;b.replaceChildren();}
 function showLock(path,retry){
  const b=el('acsArdLock');b.replaceChildren(
   h('strong',{textContent:'🔒 Plik jest tylko do odczytu'}),
   h('p',{textContent:LOCK_EXPLAIN(path)}),
   h('div',{className:'acs-codex-actions'},
    h('button',{type:'button',className:'acs-codex-button acs-codex-primary',textContent:'Zdejmij atrybut i spróbuj ponownie',onclick:async ev=>{
     ev.target.disabled=true;
     try{const r=await api('unlock',{folder:folder(),path});hideLock();
      info(r.changed?'Zdjęto atrybut „Tylko do odczytu” z pliku '+r.path+' (tylko z niego).':'Plik '+r.path+' nie był już zablokowany.');
      if(retry)await retry();
     }catch(e){ev.target.disabled=false;info('Nie zdjęto blokady: '+e.message);}}}),
    h('button',{type:'button',className:'acs-codex-button',textContent:'Anuluj',onclick:hideLock})));
  b.hidden=false;b.scrollIntoView&&b.scrollIntoView({block:'nearest',behavior:'smooth'});
 }
 async function apply(){
  if(!current||!compared)return;
  const proposal=el('acsArdProposal').value;
  if(proposal!==compared.text){info('Propozycję zmieniono po porównaniu — porównaj ponownie.');el('acsArdApply').disabled=true;return;}
  const msg='Zapisać zmiany w pliku '+current.path+'?\n+'+compared.added+' / −'+compared.removed+' linii.'+(current.isNew?'\nPlik zostanie utworzony.':'\nKopia poprzedniej wersji trafi do .acs-backup w folderze szkicu.');
  if(!window.confirm(msg))return;
  const wasNew=current.isNew,path=current.path,hash=current.hash;
  const doWrite=async()=>{
   const r=await api('write',{folder:folder(),path,content:proposal,expectedHash:hash});
   info('Zapisano '+r.path+(r.backup?' · kopia: '+r.backup:' · utworzono nowy plik')+'. Skompiluj, aby sprawdzić.');
   el('acsArdProposal').value='';
   if(wasNew||!files.some(f=>f.path===r.path)){await loadSketch();}
   await openFile(r.path);
  };
  try{await doWrite();}
  catch(e){
   if(e.errorCode==='READ_ONLY'){info('Nie zapisano: plik jest tylko do odczytu — zobacz komunikat poniżej.');showLock(path,doWrite);}
   else info('Nie zapisano: '+e.message);
  }
 }

 // --- Kompilacja ---
 function stateText(d){
  const k=d.kind||'compile';
  const run={compile:'Kompilacja trwa…',upload:'Kompilacja i wgrywanie trwa…',monitor:'Odczyt portu szeregowego…'}[k];
  const ok={compile:'Sukces ✓',upload:'Wgrano na płytkę ✓',monitor:'Obserwacja zakończona ✓'}[k];
  const bad={compile:'Błędy kompilacji ✗',upload:'Wgrywanie nie powiodło się ✗',monitor:'Błąd odczytu ✗'}[k];
  return {running:run,stopping:'Zatrzymywanie…',completed:ok,failed:bad,stopped:'Zatrzymano',error:'Błąd narzędzia',idle:'Gotowy'}[d.state]||d.state;
 }
 let lastStatus=null;
 function renderStatus(d){
  lastStatus=d;updateStrip(d);
  el('acsArdState').textContent=stateText(d);
  el('acsArdLog').textContent=d.log||d.error||'Brak uruchomionych kompilacji.';
  const usage=el('acsArdUsage');usage.replaceChildren();
  [['flash','Pamięć programu (Flash)'],['ram','Pamięć dynamiczna (RAM)']].forEach(([k,label])=>{const u=d.usage&&d.usage[k];
   if(!u)return;
   const pct=Math.max(0,Math.min(100,u.percent)),level=u.percent>=100?' err':u.percent>=90?' warn':'';
   usage.append(h('div',{className:'acs-ard-meter'+level,title:label+': '+u.bytes+' z '+u.max+' B'},
    h('div',{className:'acs-ard-meter-head'},h('span',{textContent:label}),h('span',{textContent:u.percent+'% · '+u.bytes+' / '+u.max+' B'})),
    h('div',{className:'acs-ard-meter-track'},h('div',{className:'acs-ard-meter-fill',style:'width:'+pct+'%'}))));});
  const diag=el('acsArdDiag');diag.replaceChildren();
  (d.diagnostics||[]).forEach(x=>diag.append(h('button',{type:'button',className:'acs-ard-diag acs-ard-diag-'+x.severity,
   textContent:x.file+':'+x.line+' '+(x.severity==='error'?'błąd':'ostrz.')+' — '+x.message,
   onclick:()=>{if(files.some(f=>f.path===x.file))openFile(x.file);}})));
  hintsFor(d).forEach(t=>diag.append(h('div',{className:'acs-ard-hint',textContent:'💡 '+t})));
  if(d.state==='failed')offerFix(d,diag);
  const busy=['running','stopping'].includes(d.state);
  ['acsArdCompile','acsArdUpload','acsArdMonitor','acsArdUploadMonitor'].forEach(id=>{const b=el(id);if(b)b.disabled=busy;});el('acsArdStop').disabled=!busy;
  el('acsArdToChat').disabled=!['completed','failed'].includes(d.state);
  el('acsArdSearchErr').disabled=!(d.state==='failed'&&d.kind!=='monitor');
  if(!busy&&polling){clearInterval(polling);polling=null;}
  return d;
 }
 // --- Poprawki bez AI (0 tokenów): znane błędy naprawiane gotową regułą, zawsze przez podgląd różnic i Twoje potwierdzenie ---
 function insertTop(src,line){
  const eol=src.includes('\r\n')?'\r\n':'\n',ls=src.split(/\r?\n/);
  let i=0,inBlock=false;
  for(;i<ls.length;i++){
   const t=ls[i].trim();
   if(inBlock){if(t.includes('*/'))inBlock=false;continue;}
   if(t===''||t.startsWith('//'))continue;
   if(t.startsWith('/*')){if(!t.includes('*/'))inBlock=true;continue;}
   break;
  }
  ls.splice(i,0,line,'');
  return ls.join(eol);
 }
 const ARDUINO_NAMES="pinMode|digitalWrite|digitalRead|analogRead|analogWrite|delay|delayMicroseconds|millis|micros|Serial|String|byte|boolean|HIGH|LOW|OUTPUT|INPUT|INPUT_PULLUP|uint8_t|uint16_t|uint32_t";
 const AUTOFIXES=[
  {id:'led-builtin',title:'Dodaj „#define LED_BUILTIN 2” na początku szkicu (ESP32, rdzeń 2.x)',
   path:d=>/^esp32:/.test(d.fqbn||'')&&/'LED_BUILTIN' was not declared/.test(d.log||'')?sketch+'.ino':null,
   apply:src=>/#define\s+LED_BUILTIN\b/.test(src)?null:insertTop(src,'#define LED_BUILTIN 2')},
  {id:'arduino-h',title:'Dodaj „#include <Arduino.h>” na początku pliku (pliki .cpp/.h nie dostają go automatycznie)',
   path:d=>{
    const re=new RegExp("'(?:"+ARDUINO_NAMES+")' (?:was not declared in this scope|does not name a type)");
    const x=(d.diagnostics||[]).find(e=>e.severity==='error'&&/\.(cpp|cc|c|h|hpp)$/i.test(e.file)&&re.test(e.message));
    return x?x.file:null;},
   apply:src=>/#include\s*<Arduino\.h>/.test(src)?null:insertTop(src,'#include <Arduino.h>')}
 ];
 async function findAutoFix(d){
  if(!d||d.state!=='failed'||!sketch)return null;
  for(const f of AUTOFIXES){
   const p=f.path(d);if(!p)continue;
   let cur;try{cur=await api('read',{folder:folder(),path:p});}catch(_){continue;}
   const next=f.apply(cur.content);if(next===null||next===cur.content)continue;
   const entries=diffLines(cur.content,next);
   return {id:f.id,title:f.title,path:p,old:cur.content,hash:cur.hash,content:next,entries,
    added:entries.filter(e=>e.t==='+').length,removed:entries.filter(e=>e.t==='-').length};
  }
  return null;
 }
 async function offerFix(d,box){
  let fix=null;try{fix=await findAutoFix(d);}catch(_){}
  if(!fix||lastStatus!==d||box.querySelector('.acs-ard-fix'))return;
  box.append(h('button',{type:'button',className:'acs-codex-button acs-codex-primary acs-ard-fix',textContent:'⚡ Zastosuj poprawkę bez AI — '+fix.title,title:'Otworzy podgląd różnic; zapis dopiero po Twoim potwierdzeniu',
   onclick:async()=>{
    await openFile(fix.path);
    el('acsArdProposal').value=fix.content;setTab('sketch');compare();
   }}));
 }

 // Podpowiedzi do typowych błędów (tylko wskazówki — niczego nie zmieniają w szkicu).
 function hintsFor(d){
  const log=String(d.log||''),fq=String(d.fqbn||''),out=[];
  if(d.state!=='failed')return out;
  const add=(re,t)=>{if(re.test(log)&&!out.includes(t))out.push(t);};
  if(/'LED_BUILTIN' was not declared/.test(log)&&/^esp32:/.test(fq))
   out.push('Ta płytka ESP32 (rdzeń 2.x) nie definiuje LED_BUILTIN. Dodaj na początku szkicu „#define LED_BUILTIN 2” (dioda na GPIO 2 w większości płytek DevKit) albo wpisz numer pinu zamiast LED_BUILTIN.');
  add(/fatal error: [^\n]*\.h: No such file or directory/,'Brakuje biblioteki (plik .h nie został znaleziony). Zainstaluj ją w Arduino IDE 2: Narzędzia → Zarządzaj bibliotekami, potem skompiluj ponownie.');
  add(/Platform '[^']+' .*is not installed|platform not installed|Platform .* not found/i,'Nie ma rdzenia dla tej płytki. Zainstaluj go w Arduino IDE 2 (Menedżer płytek) i sprawdź „Raport środowiska”.');
  add(/Sketch too big|text section exceeds available space|region `(?:iram0_0_seg|dram0_0_seg|FLASH|RAM)' overflowed/i,'Szkic jest za duży dla tej płytki lub schematu partycji. Zmniejsz kod albo wybierz inną płytkę/partycje (w FQBN opcja PartitionScheme).');
  add(/Could not open [^\n]*(COM\d+|\/dev\/tty[^\s]*)[^\n]*(denied|busy|in use|PermissionError)|Access is denied/i,'Port jest zajęty. Zamknij Monitor portu szeregowego i inne programy używające tego portu (Arduino IDE, PuTTY), potem spróbuj ponownie.');
  add(/Wrong boot mode|Timed out waiting for packet header|Failed to connect to ESP32/i,'ESP32 nie wszedł w tryb wgrywania. Przytrzymaj przycisk BOOT na płytce, gdy pojawi się „Connecting…”, a po wgraniu naciśnij EN/RESET.');
  add(/no device found|No device found|unable to open port/i,'Nie wykryto urządzenia na porcie. Sprawdź kabel USB (musi przenosić dane), sterownik CH340/CP210x i wybrany port.');
  return out;
 }
 async function refresh(){try{return renderStatus(await api('status'));}catch(e){el('acsArdState').textContent='Backend niedostępny: '+e.message;if(polling){clearInterval(polling);polling=null;}}}
 async function compile(){
  if(!folder()||!fqbn()){info('Podaj folder szkicu i FQBN płytki.');return;}
  store(LS_FQBN,fqbn());el('acsArdCompile').disabled=true;
  try{await api('compile',{folder:folder(),fqbn:fqbn()});info('Uruchomiono kompilację.');await refresh();if(!polling)polling=setInterval(refresh,1000);}
  catch(e){info('Nie uruchomiono: '+e.message);el('acsArdCompile').disabled=false;}
 }
 async function stop(){try{await api('stop',{});await refresh();}catch(e){info('STOP: '+e.message);}}
 // Kompilacja z oczekiwaniem na wynik (dla pętli AI). STOP użytkownika zatrzymuje także proces arduino-cli.
 async function jobAndWait(route,body,signal){
  await api(route,body);
  for(;;){
   if(signal&&signal.aborted){try{await api('stop',{});}catch(_){}throw new DOMException('Przerwano','AbortError');}
   const d=await api('status');renderStatus(d);
   if(!['running','stopping'].includes(d.state))return d;
   await new Promise(r=>setTimeout(r,700));
  }
 }
 const compileAndWait=signal=>jobAndWait('compile',{folder:folder(),fqbn:fqbn()},signal);
 const uploadAndWait=signal=>jobAndWait('upload',{folder:folder(),fqbn:fqbn(),port:port(),confirmed:true},signal);
 const monitorAndWait=signal=>jobAndWait('monitor',{port:port(),baud:baud(),seconds:seconds()},signal);
 const port=()=>el('acsArdPort').value.trim();
 const baud=()=>parseInt(el('acsArdBaud').value,10)||115200;
 const seconds=()=>parseInt(el('acsArdSeconds').value,10)||10;
 function confirmUpload(extra=''){
  return window.confirm('Wgrać program na płytkę?\n\nSzkic: '+(sketch||folder())+'\nPłytka: '+fqbn()+'\nPort: '+port()+'\n\nProgram aktualnie zapisany na płytce zostanie nadpisany.'+extra);
 }
 async function startManual(route,body,okInfo){
  try{await api(route,body);info(okInfo);await refresh();if(!polling)polling=setInterval(refresh,1000);}
  catch(e){info('Nie uruchomiono: '+e.message);await refresh();}
 }
 async function uploadManual(){
  if(!folder()||!fqbn()||!port()){info('Podaj folder szkicu, FQBN i port (np. COM3).');return;}
  if(!confirmUpload())return;
  await startManual('upload',{folder:folder(),fqbn:fqbn(),port:port(),confirmed:true},'Uruchomiono kompilację i wgrywanie.');
 }
 async function monitorManual(){
  if(!port()){info('Podaj port (np. COM3).');return;}
  await startManual('monitor',{port:port(),baud:baud(),seconds:seconds()},'Odczyt portu szeregowego przez '+seconds()+' s.');
 }
 let observing=false;
 async function uploadAndObserve(){
  if(observing)return;
  if(!folder()||!fqbn()||!port()){info('Podaj folder szkicu, FQBN i port (np. COM3).');return;}
  if(!confirmUpload('\n\nPo wgraniu ACS odczyta wyjście Serial przez '+seconds()+' s ('+baud()+' baud).'))return;
  observing=true;
  try{
   info('Wgrywanie…');const up=await uploadAndWait();
   if(up.state!=='completed'){info('Wgrywanie nie powiodło się — szczegóły w logu.');return;}
   info('Wgrano. Obserwuję port szeregowy przez '+seconds()+' s…');
   const mon=await monitorAndWait();info('Obserwacja zakończona ('+stateText(mon)+'). Możesz wysłać wynik do czatu.');
  }catch(e){info('Błąd: '+e.message);}
  finally{observing=false;await refresh();}
 }

 // --- Przekazanie wyniku do czatu (bez automatycznego wysyłania) ---
 function placeInChat(lines){
  const input=document.getElementById('userInput');
  if(!input){info('Nie znaleziono pola czatu.');return;}
  input.value=lines.join('\n');
  if(typeof autoResizeTextarea==='function')autoResizeTextarea(input);
  if(typeof switchView==='function')switchView('chat');
  input.focus();
 }
 const cleanSerial=log=>String(log||'').split(/\r?\n/).filter(l=>!l.startsWith('[ACS]')).join('\n').trim();
 async function toChat(){
  const d=await refresh();if(!d||!['completed','failed'].includes(d.state)){info('Brak zakończonego zadania.');return;}
  const ok=d.state==='completed';
  if(d.kind==='monitor'){
   const lines=['Test na urządzeniu: wyjście Serial szkicu „'+sketch+'” (płytka '+fqbn()+', port '+d.port+', '+d.baud+' baud, '+d.seconds+' s).','','```',cleanSerial(d.log).slice(-6000)||'(brak danych z portu)','```',''];
   if(current&&!current.isNew){try{const f=await api('read',{folder:folder(),path:current.path});lines.push('Aktualna treść pliku '+f.path+':','```cpp',f.content.slice(0,20000),'```','');}catch(_){}}
   lines.push('Oceń, czy zachowanie zgadza się z oczekiwanym. Jeśli nie, popraw kod i zwróć PEŁNĄ zawartość zmienionego pliku w jednym bloku kodu, z nazwą pliku w osobnej linii nad blokiem.');
   return placeInChat(lines);
  }
  const errs=(d.diagnostics||[]).filter(x=>x.severity==='error').slice(0,15);
  const warns=(d.diagnostics||[]).filter(x=>x.severity==='warning').slice(0,8);
  const lines=[(d.kind==='upload'?'Kompilacja i wgranie szkicu „':'Kompilacja szkicu „')+sketch+'” dla płytki '+d.fqbn+(ok?' zakończyła się sukcesem.':' zakończyła się błędem (kod '+d.exitCode+').'),''];
  if(errs.length){lines.push('Błędy:');errs.forEach(x=>lines.push('- '+x.file+':'+x.line+':'+x.column+' '+x.message));lines.push('');}
  if(warns.length){lines.push('Ostrzeżenia:');warns.forEach(x=>lines.push('- '+x.file+':'+x.line+' '+x.message));lines.push('');}
  const u=d.usage||{};
  if(u.flash||u.ram)lines.push('Zużycie: '+(u.flash?'Flash '+u.flash.percent+'% ('+u.flash.bytes+'/'+u.flash.max+' B)':'')+(u.ram?'  RAM '+u.ram.percent+'% ('+u.ram.bytes+'/'+u.ram.max+' B)':''),'');
  lines.push('Koniec logu:','```',String(d.log||'').trim().slice(-3500),'```','');
  const target=(errs[0]&&errs[0].file)||(current&&current.path);
  if(target){
   try{
    const f=await api('read',{folder:folder(),path:target});
    lines.push('Aktualna treść pliku '+f.path+':','```cpp',f.content.slice(0,20000),'```','');
   }catch(_){}
  }
  lines.push(ok?'Sprawdź kod pod kątem błędów logicznych i zużycia pamięci.':'Popraw kod. Zwróć PEŁNĄ zawartość zmienionego pliku w jednym bloku kodu, z nazwą pliku w osobnej linii nad blokiem.');
  placeInChat(lines);
 }

 // --- Szukanie błędu kompilacji w sieci (tryb źródeł: Fora / błędy). Zapytanie wysyłasz sam — wyszukiwanie jest płatne. ---
 function searchError(){
  const d=lastStatus;if(!d||d.state!=='failed'){info('Brak błędu do wyszukania.');return;}
  const err=(d.diagnostics||[]).find(x=>x.severity==='error');
  const raw=err?err.message:(String(d.log||'').split(/\r?\n/).reverse().find(l=>/error|failed|nie powiod/i.test(l)&&!l.startsWith('[ACS]'))||'');
  const msg=raw.replace(/[A-Za-z]:\\[^\s:]+|\/[^\s:]+\//g,'').replace(/["`]/g,'').trim().slice(0,200);
  if(!msg){info('Nie znaleziono komunikatu błędu w logu.');return;}
  const core=(d.fqbn||fqbn()).split(':').slice(0,2).join(':');
  const input=document.getElementById('userInput');if(!input){info('Nie znaleziono pola czatu.');return;}
  input.value='Arduino '+core+': '+msg+' — jak naprawić ten błąd kompilacji? Podaj sprawdzone rozwiązania z forów lub zgłoszeń.';
  if(typeof acsSetSourceMode==='function')acsSetSourceMode('forums');
  const off=typeof acsInternetMode==='function'&&acsInternetMode()==='off';
  if(typeof autoResizeTextarea==='function')autoResizeTextarea(input);
  if(typeof switchView==='function')switchView('chat');
  input.focus();
  info(off?'Wstawiono zapytanie, ale Internet jest wyłączony — włącz go w nagłówku, aby szukać na forach.':'Wstawiono zapytanie (źródła: Fora / błędy). Wyślij je, jeśli chcesz przeszukać sieć (płatne wyszukiwanie OpenAI).');
 }

 // --- Przycisk „→ Arduino” w blokach kodu odpowiedzi czatu ---
 function sendCodeToPanel(code){
  if(!current){alert('Najpierw wczytaj szkic i wybierz plik w panelu Arduino.');if(typeof switchView==='function')switchView('arduino');return;}
  el('acsArdProposal').value=code;resetProposal();setTab('sketch');
  if(typeof switchView==='function')switchView('arduino');
  compare();
 }
 let scheduled=false;
 function decorateCodeBlocks(){
  scheduled=false;
  const chat=el('chatContainer');if(!chat)return;
  chat.querySelectorAll('.msg-text pre').forEach(pre=>{
   const code=pre.querySelector('code');if(!code||pre.querySelector('.acs-ard-send-btn'))return;
   pre.append(h('button',{type:'button',className:'acs-ard-send-btn',textContent:'→ Arduino',title:'Porównaj z otwartym plikiem w panelu Arduino',
    onclick:()=>sendCodeToPanel(code.textContent)}));
  });
 }
 function watchChat(){
  const chat=el('chatContainer');if(!chat)return;
  new MutationObserver(()=>{if(!scheduled){scheduled=true;requestAnimationFrame(decorateCodeBlocks);}}).observe(chat,{childList:true,subtree:true});
  decorateCodeBlocks();
 }

 window.acsArduino={hintsFor,LOCK_EXPLAIN,findAutoFix,api,folder,fqbn,sketchName:()=>sketch,files:()=>files,refreshFiles,reopenCurrent,diffLines,renderDiff,setTab,updateStrip,compileAndWait,uploadAndWait,monitorAndWait,port,baud,seconds,cleanSerial,info,norm,
  apiKey:()=>{try{if(typeof currentApiKey!=='undefined'&&currentApiKey)return currentApiKey;}catch(_){}try{return sessionStorage.getItem('acs_api_key')||'';}catch(_){return '';}},
  engine:()=>{try{if(typeof currentEngine!=='undefined'&&currentEngine)return currentEngine;}catch(_){}return load('amlet_engine')||'gpt-4o';}};

 function init(){
  const dl=el('acsArdPreset');
  PRESETS.forEach(([name,value])=>dl.append(h('option',{value,textContent:name+' — '+value})));
  dl.addEventListener('change',()=>{if(dl.value){setFqbn(dl.value);dl.value='';}});
  el('acsArdFolder').value=load(LS_FOLDER);el('acsArdFqbn').value=load(LS_FQBN);
  el('acsArdDetect').addEventListener('click',detect);
  el('acsArdReportBtn').addEventListener('click',envReport);el('acsArdReportCopy').addEventListener('click',copyReport);el('acsArdReportClose').addEventListener('click',()=>{el('acsArdReportBox').hidden=true;});
  el('acsArdLoad').addEventListener('click',loadSketch);
  el('acsArdPorts').addEventListener('click',detectPorts);
  el('acsArdBoardSearch').addEventListener('click',searchBoards);
  el('acsArdBoardQuery').addEventListener('keydown',e=>{if(e.key==='Enter')searchBoards();});
  el('acsArdNewBtn').addEventListener('click',newFile);
  el('acsArdCompare').addEventListener('click',compare);
  el('acsArdApply').addEventListener('click',apply);
  el('acsArdCopyCurrent').addEventListener('click',()=>{if(current&&!current.isNew){el('acsArdProposal').value=norm(current.content);resetProposal();}});
  el('acsArdClearProposal').addEventListener('click',()=>{el('acsArdProposal').value='';resetProposal();});
  document.querySelectorAll('.acs-ard-tab').forEach(b=>b.addEventListener('click',()=>setTab(b.dataset.tab)));
  TABS.forEach(t=>{ // każdy element zakładki jest panelem; przycisk zakładki wskazuje wszystkie przez aria-controls
   const ids=[...document.querySelectorAll('[data-ard-tab="'+t+'"]')].map((n,i)=>{n.id='acsArdPanel-'+t+'-'+i;n.setAttribute('role','tabpanel');n.setAttribute('aria-labelledby','acsArdTab-'+t);return n.id;});
   const tab=el('acsArdTab-'+t);if(tab)tab.setAttribute('aria-controls',ids.join(' '));
  });
  setTab(load(LS_TAB)||'sketch');
  el('acsArdSetup').addEventListener('toggle',()=>{const hint=el('acsArdSetupHint');if(hint)hint.textContent=el('acsArdSetup').open?'po wczytaniu szkicu zwija się automatycznie':'kliknij, aby zmienić folder, płytkę lub port';});
  document.querySelector('.acs-ard-tabs').addEventListener('keydown',tabKeys);
  el('acsArdStripState').addEventListener('click',()=>setTab('build'));
  ['acsArdCompile','acsArdUpload','acsArdMonitor','acsArdUploadMonitor'].forEach(id=>el(id).addEventListener('click',()=>setTab('build')));
  ['acsArdFqbn','acsArdPort'].forEach(id=>{el(id).addEventListener('input',()=>updateStrip());el(id).addEventListener('change',()=>updateStrip());});
  el('acsArdDiffMode').addEventListener('click',toggleDiffMode);syncDiffButton();updateStrip();
  el('acsArdCompile').addEventListener('click',compile);
  el('acsArdStop').addEventListener('click',stop);
  el('acsArdToChat').addEventListener('click',toChat);
  el('acsArdSearchErr').addEventListener('click',searchError);
  el('acsArdUpload').addEventListener('click',uploadManual);
  el('acsArdMonitor').addEventListener('click',monitorManual);
  el('acsArdUploadMonitor').addEventListener('click',uploadAndObserve);
  el('acsArdFqbn').addEventListener('change',()=>store(LS_FQBN,fqbn()));
  watchChat();
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
