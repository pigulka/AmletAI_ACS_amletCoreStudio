// ACS FIX49 — trwała biblioteka techniczna PDF przypisana do projektu.
// Oddzielna baza: kopie rozmów i JSON nigdy nie zawierają wielomegabajtowych plików.
'use strict';
const ACS_LIBRARY_DB='ACS_Technical_Documents_v1';
const ACS_LIBRARY_MAX_ITEMS=25;
const ACS_LIBRARY_MAX_BYTES=80*1024*1024;
let acsLibraryDBPromise=null;
function acsLibraryDb(){
  if(!('indexedDB' in window))return Promise.reject(Error('Ta przeglądarka nie udostępnia IndexedDB.'));
  if(!acsLibraryDBPromise)acsLibraryDBPromise=new Promise((resolve,reject)=>{
    const request=indexedDB.open(ACS_LIBRARY_DB,1);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains('documents')){
        const store=db.createObjectStore('documents',{keyPath:'id'});
        store.createIndex('byProject','project',{unique:false});
      }
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||Error('Nie można otworzyć bazy dokumentów.'));
    request.onblocked=()=>reject(Error('Baza jest używana przez inną kartę.'));
  }).catch(e=>{acsLibraryDBPromise=null;throw e;});
  return acsLibraryDBPromise;
}
function acsLibraryTx(db,mode,callback){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('documents',mode),store=tx.objectStore('documents');
    let result;
    try{result=callback(store,tx);}catch(e){tx.abort();reject(e);return;}
    tx.oncomplete=()=>resolve(result);
    tx.onerror=()=>reject(tx.error||Error('Błąd bazy PDF.'));
    tx.onabort=()=>reject(tx.error||Error('Transakcja PDF została przerwana.'));
  });
}
async function acsLibraryList(project=currentProject){
  const db=await acsLibraryDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('documents','readonly');
    const request=tx.objectStore('documents').index('byProject').getAll(project);
    request.onsuccess=()=>resolve((request.result||[]).sort((a,b)=>b.savedAt.localeCompare(a.savedAt)));
    request.onerror=()=>reject(request.error);
  });
}
async function acsLibraryGet(id){
  const db=await acsLibraryDb();
  return new Promise((resolve,reject)=>{
    const r=db.transaction('documents','readonly').objectStore('documents').get(id);
    r.onsuccess=()=>resolve(r.result||null);
    r.onerror=()=>reject(r.error);
  });
}
function acsLibraryId(project,sha){return JSON.stringify([project,sha]);}
function acsLibraryHash(bytes){return crypto.subtle.digest('SHA-256',bytes).then(buffer=>Array.from(new Uint8Array(buffer),b=>b.toString(16).padStart(2,'0')).join(''));}
function acsLibraryValidate(bytes,name){
  if(!/\.pdf$/i.test(name))throw Error('Dozwolony jest wyłącznie plik z rozszerzeniem .pdf.');
  if(bytes.byteLength<8||bytes.byteLength>ACS_LOCAL_PDF_MAX)throw Error('Rozmiar PDF musi wynosić od 8 bajtów do 12 MiB.');
  if(String.fromCharCode(...new Uint8Array(bytes,0,5))!=='%PDF-')throw Error('Niepoprawny nagłówek PDF.');
}
async function acsLibrarySave(file,project=currentProject){
  const bytes=await file.arrayBuffer();
  acsLibraryValidate(bytes,file.name);
  const hash=await acsLibraryHash(bytes),id=acsLibraryId(project,hash);
  const records=await acsLibraryList(project);
  if(records.some(record=>record.id===id))throw Error('Ten dokument jest już zapisany w projekcie (identyczny SHA-256).');
  if(records.length>=ACS_LIBRARY_MAX_ITEMS)throw Error('Limit: 25 dokumentów na projekt.');
  if(records.reduce((sum,item)=>sum+item.size,0)+bytes.byteLength>ACS_LIBRARY_MAX_BYTES)throw Error('Limit biblioteki projektu: 80 MiB.');
  const record={id,project,sha256:hash,name:file.name.slice(0,180),size:bytes.byteLength,savedAt:new Date().toISOString(),blob:new Blob([bytes],{type:'application/pdf'})};
  const db=await acsLibraryDb();
  await acsLibraryTx(db,'readwrite',store=>store.add(record));
  return record;
}
async function acsLibraryDelete(id,project=currentProject){
  const record=await acsLibraryGet(id);
  if(!record||record.project!==project)throw Error('Dokument nie należy do aktywnego projektu.');
  const db=await acsLibraryDb();
  await acsLibraryTx(db,'readwrite',store=>store.delete(id));
}
async function acsLibraryRenameProject(oldName,newName){
  if(oldName===newName)return;
  const records=await acsLibraryList(oldName);
  if(!records.length)return;
  const db=await acsLibraryDb();
  // Jeden atomowy commit dla przenoszonych dokumentów.
  await acsLibraryTx(db,'readwrite',store=>{
    for(const record of records){
      const next={...record,project:newName,id:acsLibraryId(newName,record.sha256)};
      store.add(next);store.delete(record.id);
    }
  });
}
async function acsLibraryDeleteProject(project){
  const records=await acsLibraryList(project);if(!records.length)return;
  const db=await acsLibraryDb();
  await acsLibraryTx(db,'readwrite',store=>{records.forEach(record=>store.delete(record.id));});
}
function acsLibraryStatus(value){const node=document.getElementById('acsLibraryStatus');if(node)node.textContent=value;}
function acsLibraryOpen(){
  const modal=document.getElementById('acsLibraryModal');if(!modal)return;
  modal.hidden=false;
  acsLibraryRender();
}
function acsLibraryClose(){const modal=document.getElementById('acsLibraryModal');if(modal)modal.hidden=true;}
async function acsLibraryRender(){
  const project=currentProject,list=document.getElementById('acsLibraryItems');if(!list)return;
  const title=document.getElementById('acsLibraryHeading');if(title)title.textContent='Biblioteka PDF — '+project;
  list.replaceChildren();acsLibraryStatus('Wczytuję dokumenty…');
  try{
    const docs=await acsLibraryList(project);
    // Użytkownik mógł zmienić projekt podczas asynchronicznego pobierania listy.
    if(currentProject!==project||document.getElementById('acsLibraryModal')?.hidden)return;
    const total=docs.reduce((sum,d)=>sum+d.size,0);
    acsLibraryStatus(docs.length+' / '+ACS_LIBRARY_MAX_ITEMS+' dokumentów · '+(total/1048576).toFixed(2)+' / 80 MiB');
    if(!docs.length){const empty=document.createElement('div');empty.className='acs-library-empty';empty.textContent='Brak zapisanych PDF w tym projekcie. Dodaj dokument z dysku.';list.append(empty);return;}
    docs.forEach(doc=>{
      const item=document.createElement('div');item.className='acs-library-item';
      const meta=document.createElement('div');meta.className='acs-library-meta';
      const title=document.createElement('strong');title.textContent=doc.name;
      const small=document.createElement('small');small.textContent=(doc.size/1048576).toFixed(2)+' MiB · SHA-256 '+doc.sha256.slice(0,16)+'… · '+new Date(doc.savedAt).toLocaleString('pl-PL');
      meta.append(title,small);
      const actions=document.createElement('div');actions.className='acs-library-item-actions';
      for(const [label,callback] of [['Wybierz',()=>acsLibrarySelect(doc.id)],['Pobierz',()=>acsLibraryDownload(doc.id)],['Usuń',()=>acsLibraryRemove(doc.id)]]){
        const btn=document.createElement('button');btn.type='button';btn.textContent=label;btn.onclick=callback;actions.append(btn);
      }
      item.append(meta,actions);list.append(item);
    });
  }catch(e){acsLibraryStatus('Błąd biblioteki: '+e.message);}
}
async function acsLibraryImportFile(input){
  const file=input.files?.[0];input.value='';if(!file)return;
  const project=currentProject;
  try{
    acsLibraryStatus('Zapisuję PDF…');
    const doc=await acsLibrarySave(file,project);
    if(currentProject===project){acsLibraryStatus('Zapisano: '+doc.name);await acsLibraryRender();showChatNotice('Zapisano PDF w bibliotece projektu '+project+'. Nie wysłano pliku do OpenAI.');}
  }catch(e){acsLibraryStatus('Nie zapisano PDF: '+e.message);}
}
async function acsLibrarySelect(id){
  const project=currentProject;
  try{
    const record=await acsLibraryGet(id);
    if(!record||record.project!==project||currentProject!==project)throw Error('Dokument nie należy do bieżącego projektu.');
    // Przed użyciem sprawdź integralność pliku przechowywanego w IndexedDB.
    const bytes=await record.blob.arrayBuffer();
    acsLibraryValidate(bytes,record.name);
    if(await acsLibraryHash(bytes)!==record.sha256)throw Error('Niezgodna suma SHA-256 dokumentu.');
    const file=new File([bytes],record.name,{type:'application/pdf',lastModified:Date.parse(record.savedAt)});
    await acsLocalPdfChanged({files:[file]});
    if(currentProject!==project){acsClearLocalPdf();throw Error('Zmieniono projekt podczas wyboru pliku.');}
    acsLibraryClose();
  }catch(e){acsLibraryStatus('Nie można wybrać PDF: '+e.message);}
}
function acsLibraryDownloadBlob(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
async function acsLibraryDownload(id){
  try{
    const record=await acsLibraryGet(id);
    if(!record||record.project!==currentProject)throw Error('Nie znaleziono dokumentu w projekcie.');
    acsLibraryDownloadBlob(record.blob,record.name);
  }catch(e){acsLibraryStatus('Błąd eksportu: '+e.message);}
}
async function acsLibraryRemove(id){
  const record=await acsLibraryGet(id);
  if(!record||record.project!==currentProject)return acsLibraryStatus('Dokument nie należy do tego projektu.');
  if(!confirm('Trwale usunąć z biblioteki PDF: '+record.name+'?'))return;
  try{await acsLibraryDelete(id,currentProject);await acsLibraryRender();showChatNotice('Usunięto PDF z biblioteki.');}
  catch(e){acsLibraryStatus('Nie usunięto PDF: '+e.message);}
}
async function acsLibraryExportZip(){
  const project=currentProject;
  try{
    if(typeof JSZip==='undefined')throw Error('Brak biblioteki JSZip.');
    const docs=await acsLibraryList(project);
    if(!docs.length)throw Error('Biblioteka projektu jest pusta.');
    acsLibraryStatus('Przygotowuję ZIP…');
    const zip=new JSZip();
    const manifest={format:'ACS_PDF_LIBRARY_FIX49',project,exportedAt:new Date().toISOString(),documents:[]};
    docs.forEach((doc,index)=>{
      // Bezpieczne nazwy wewnątrz ZIP — brak traversal i konfliktów nazw.
      const filename=String(index+1).padStart(3,'0')+'_'+doc.sha256.slice(0,12)+'.pdf';
      zip.file('pdf/'+filename,doc.blob);
      manifest.documents.push({filename:'pdf/'+filename,name:doc.name,size:doc.size,sha256:doc.sha256,savedAt:doc.savedAt});
    });
    zip.file('manifest.json',JSON.stringify(manifest,null,2));
    const data=await zip.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:3}});
    acsLibraryDownloadBlob(data,'ACS_PDF_'+project.replace(/[^\p{L}\p{N}_-]/gu,'_').slice(0,70)+'.zip');
    acsLibraryStatus('Wyeksportowano '+docs.length+' dokumentów do ZIP.');
  }catch(e){acsLibraryStatus('Eksport ZIP: '+e.message);}
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!document.getElementById('acsLibraryModal')?.hidden)acsLibraryClose();});
