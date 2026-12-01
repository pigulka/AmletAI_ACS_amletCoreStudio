/* ACS R0.14.0 Project Workspace — lokalny, tylko do odczytu.
 * File API dostaje wyłącznie pliki wybrane przez użytkownika.
 * Zawartość nie trafia do API, dopóki użytkownik jawnie nie doda pliku do czatu.
 */
(function () {
  'use strict';
  const LIMIT_FILES = 1200;
  const LIMIT_PREVIEW = 512 * 1024; // Maksymalny rozmiar pojedynczego podglądu
  const PREVIEW_EXT = /\.(?:ino|cpp|c|cc|h|hpp|py|js|mjs|ts|tsx|jsx|json|md|txt|log|csv|xml|html|css|scss|yaml|yml|ini|toml|sql|sh|bat|ps1|java|go|rs|cfg|conf|properties|gitignore|gitmodules|cmake|scad|svg)$/i;
  const BINARY_EXT = /\.(?:bin|elf|hex|uf2|png|jpe?g|gif|webp|ico|pdf|zip|7z|rar|exe|dll|obj|o|a|mp3|mp4|wav|ttf|otf|woff2?)$/i;
  let openedProject = null;
  let selectedPath = '';
  let fileIndex = new Map();
  let activeToken = 0;
  let collapsedFolders = new Set(); // Zapamiętujemy ręcznie zwinięte gałęzie.

  const byId = id => document.getElementById(id);
  function formatBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n/1024) + ' KB' : n + ' B'; }
  function status(msg) { const el=byId('acsWorkspaceStatus'); if(el) el.textContent=msg; }
  function validPath(path) {
    // Nie wykorzystuj ścieżek wskazujących poza wybrany katalog.
    const parts=path.replace(/\\/g,'/').split('/');
    return !!parts.length && parts.every(p=>p && p!=='.' && p!=='..') && !path.includes('\0');
  }
  function cleanView() {
    const tree=byId('acsWorkspaceTree'), preview=byId('acsWorkspacePreview');
    if(tree) tree.replaceChildren();
    if(preview) preview.textContent='Wybierz plik w drzewie projektu, aby zobaczyć jego zawartość.';
    const send=byId('acsWorkspaceAttach'); if(send) send.disabled=true;
    const label=byId('acsWorkspaceSelected'); if(label) label.textContent='Nie wybrano pliku';
  }
  function resetWorkspace() {
    openedProject=null; selectedPath=''; fileIndex=new Map(); collapsedFolders=new Set(); activeToken++;
    cleanView();
    status('Wybierz katalog projektu z dysku. Pliki nie zostaną zmodyfikowane.');
  }
  function syncProject() {
    if (openedProject && openedProject.project !== currentProject) resetWorkspace();
    const label=byId('acsWorkspaceProject'); if(label) label.textContent=acsIsSolo()?'Rozmowy niezależne':currentProject;
  }
  function folderNode(name, path) {
    return {name, path, folders:new Map(), files:[], count:0};
  }
  function rebuildTree(filter='') {
    const tree=byId('acsWorkspaceTree'); if(!tree)return;
    tree.replaceChildren();
    const needle=String(filter||'').toLocaleLowerCase('pl').trim();
    const visible=[...fileIndex.keys()].filter(path=>path.toLocaleLowerCase('pl').includes(needle));
    const root=folderNode('', '');
    // Budujemy prawdziwe drzewo hierarchiczne zamiast płaskiej listy
    // przeplatającej katalogi i pliki.
    for(const path of visible) {
      const parts=path.split('/');
      let current=root;
      current.count++;
      for(let i=0;i<parts.length-1;i++) {
        const name=parts[i];
        if(!current.folders.has(name)) current.folders.set(name,folderNode(name,parts.slice(0,i+1).join('/')));
        current=current.folders.get(name);
        current.count++;
      }
      current.files.push({name:parts[parts.length-1],path});
    }
    const byName=(a,b)=>a.localeCompare(b,'pl',{numeric:true,sensitivity:'base'});
    function renderFolder(node, target, depth) {
      const folder=document.createElement('div');folder.className='acs-ws-folder-group';
      const button=document.createElement('button');button.type='button';button.className='acs-ws-entry acs-ws-folder';
      const content=document.createElement('div');content.className='acs-ws-folder-content';
      const isCollapsed=!needle && collapsedFolders.has(node.path);
      const marker=document.createElement('span');marker.className='acs-ws-toggle';marker.textContent=isCollapsed?'▸':'▾';
      const label=document.createElement('span');label.className='acs-ws-entry-name';label.textContent=' '+node.name;
      const count=document.createElement('span');count.className='acs-ws-folder-count';count.textContent=String(node.count);
      button.append(marker,label,count);
      button.title=node.path+' — '+node.count+' plików';
      button.setAttribute('aria-expanded',String(!isCollapsed));
      button.addEventListener('click',()=>{
        const collapse=!content.hidden;
        content.hidden=collapse;
        marker.textContent=collapse?'▸':'▾';
        button.setAttribute('aria-expanded',String(!collapse));
        if(collapse)collapsedFolders.add(node.path);else collapsedFolders.delete(node.path);
      });
      content.hidden=isCollapsed;
      for(const sub of [...node.folders.values()].sort((a,b)=>byName(a.name,b.name)))renderFolder(sub,content,depth+1);
      for(const file of node.files.sort((a,b)=>byName(a.name,b.name)))renderFile(file,content);
      folder.append(button,content);target.append(folder);
    }
    function renderFile(file,target) {
      const button=document.createElement('button');button.type='button';
      button.className='acs-ws-entry acs-ws-file'+(file.path===selectedPath?' active':'');
      button.textContent='▤ '+file.name;button.dataset.path=file.path;button.title=file.path;
      button.addEventListener('click',()=>selectFile(file.path));
      target.append(button);
    }
    const fragment=document.createDocumentFragment();
    for(const folder of [...root.folders.values()].sort((a,b)=>byName(a.name,b.name)))renderFolder(folder,fragment,0);
    for(const file of root.files.sort((a,b)=>byName(a.name,b.name)))renderFile(file,fragment);
    tree.append(fragment);
    if(!visible.length){const p=document.createElement('p');p.className='acs-ws-muted';p.textContent=needle?'Brak plików pasujących do filtra.':'Katalog nie zawiera dostępnych plików.';tree.append(p);}
    tree.setAttribute('aria-label',`Drzewo projektu: ${visible.length} plików`);
  }
  function loadDirectory(input) {
    syncProject();
    const files=Array.from(input.files || []);
    input.value='';
    if(!files.length)return;
    if(files.length>LIMIT_FILES){status(`Katalog ma ${files.length} plików. Limit podglądu: ${LIMIT_FILES}. Wskaż mniejszy katalog.`);return;}
    const next=new Map();
    for(const f of files){
      const path=f.webkitRelativePath||f.name;
      if(!validPath(path) || next.has(path))continue;
      next.set(path,f);
    }
    if(!next.size){status('Nie udało się odczytać listy plików.');return;}
    fileIndex=next; selectedPath=''; collapsedFolders=new Set(); activeToken++;
    openedProject={project:currentProject,folder:[...next.keys()][0].split('/')[0]};
    cleanView();
    const search=byId('acsWorkspaceSearch');if(search)search.value='';
    rebuildTree();
    status(`Katalog „${openedProject.folder}” · ${next.size} plików · kliknij folder, aby rozwinąć lub zwinąć · tylko odczyt · projekt ACS: ${currentProject}`);
  }
  async function selectFile(path) {
    syncProject();
    const file=fileIndex.get(path); if(!file)return;
    const token=++activeToken; selectedPath=path;
    const label=byId('acsWorkspaceSelected');if(label)label.textContent=path+` (${formatBytes(file.size)})`;
    const send=byId('acsWorkspaceAttach');if(send)send.disabled=false;
    const preview=byId('acsWorkspacePreview');if(preview)preview.textContent='Odczytuję plik…';
    rebuildTree((byId('acsWorkspaceSearch')?.value)||'');
    if(!preview)return;
    if(BINARY_EXT.test(path)||!PREVIEW_EXT.test(path)){
      preview.textContent='Podgląd tekstowy niedostępny dla tego typu pliku. Możesz wybrać plik tekstowy/kodowy.';return;
    }
    if(file.size>LIMIT_PREVIEW){preview.textContent=`Plik jest za duży do podglądu (${formatBytes(file.size)}; limit ${formatBytes(LIMIT_PREVIEW)}). Nie odczytano treści.`;return;}
    try {const text=await file.text();if(token===activeToken)preview.textContent=text||'(Pusty plik)';}
    catch(err){if(token===activeToken)preview.textContent='Błąd odczytu pliku: '+err.message;}
  }
  async function attachSelected() {
    syncProject();
    const file=fileIndex.get(selectedPath);
    if(!file)return;
    if(!PREVIEW_EXT.test(selectedPath)||BINARY_EXT.test(selectedPath)){
      status('Do czatu można przekazać tylko obsługiwane pliki tekstowe/kodowe.');return;
    }
    if(file.size>2*1024*1024){status('Do czatu: plik przekracza limit 2 MB.');return;}
    // Używamy istniejącego mechanizmu ACS; żadnych automatycznych wysyłek.
    await queueAttachments([file]);
    status(`Plik „${selectedPath}” dodano do załączników czatu. Nie wysłano go do API.`);
    switchView('chat');
  }
  function init(){
    byId('acsWorkspaceFolderInput')?.addEventListener('change',e=>loadDirectory(e.target));
    byId('acsWorkspaceSearch')?.addEventListener('input',e=>rebuildTree(e.target.value));
    byId('acsWorkspaceAttach')?.addEventListener('click',attachSelected);
    byId('acsWorkspaceClear')?.addEventListener('click',resetWorkspace);
    const originalSelect=window.selectProject;
    if(typeof originalSelect==='function')window.selectProject=function(project){originalSelect(project);syncProject();};
    const originalSwitch=window.switchView;
    if(typeof originalSwitch==='function')window.switchView=function(view){originalSwitch(view);if(view==='workspace')syncProject();};
    syncProject();resetWorkspace();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true}); else init();
  window.acsWorkspace={loadDirectory,selectFile,resetWorkspace,syncProject,getSelectedPath:()=>selectedPath,getFileCount:()=>fileIndex.size};
})();
