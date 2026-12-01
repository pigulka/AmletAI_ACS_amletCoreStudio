'use strict';
// Testy kontrolera Arduino: uruchom `node backend/test-arduino-controller.js` (bez zależności).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {makeController,sha}=require('./arduino-controller');

function tmpSketch(name='Blink',files={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'acs-ard-'));
  const dir=path.join(root,name);fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,name+'.ino'),'void setup(){}\r\nvoid loop(){}\r\n');
  for(const [f,c] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(dir,f)),{recursive:true});fs.writeFileSync(path.join(dir,f),c);}
  return {root,dir};
}
function fakeExec(map){
  return (bin,args,opts,cb)=>{
    const key=args.join(' ');
    if(bin==='which'||bin==='where.exe')return cb(null,'/usr/bin/arduino-cli\n','');
    for(const [k,v] of Object.entries(map))if(key.startsWith(k))return cb(v instanceof Error?v:null,v instanceof Error?'':v,v instanceof Error?v.message:'');
    cb(new Error('unexpected '+key),'','unexpected '+key);
  };
}
function fakeSpawn(output,code){
  const calls=[];
  const fn=(exe,args,opts)=>{
    calls.push({exe,args,opts});
    const p=new EventEmitter();p.stdout=new EventEmitter();p.stderr=new EventEmitter();p.pid=1;p.kill=()=>{};
    setImmediate(()=>{p.stdout.emit('data',output);p.emit('close',code,null);});
    return p;
  };
  fn.calls=calls;return fn;
}

test('odczyt i lista plików; blokada ścieżek spoza szkicu',()=>{
  const {dir}=tmpSketch('Blink',{'util.h':'#pragma once\n','src/a.cpp':'int a;\n','notes.txt':'x'});
  const c=makeController({execFile:fakeExec({})});
  const list=c.listFiles(dir);
  assert.deepEqual(list.files.map(f=>f.path),['Blink.ino','util.h','src/a.cpp']);
  assert.equal(c.readFile(dir,'util.h').content,'#pragma once\n');
  for(const bad of ['../x.ino','/etc/passwd.ino','a/../../b.ino','.acs-backup/x.ino','notes.txt','x.exe'])
    assert.throws(()=>c.readFile(dir,bad),e=>['INVALID_PATH','EXT_NOT_ALLOWED'].includes(e.errorCode),bad);
});
test('folder bez pasującego .ino jest odrzucany',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'acs-ard-'));
  const c=makeController({execFile:fakeExec({})});
  assert.throws(()=>c.listFiles(root),e=>e.errorCode==='NOT_A_SKETCH');
  assert.throws(()=>c.listFiles('relative/path'),e=>e.errorCode==='INVALID_FOLDER');
});
test('dowiązanie symboliczne wychodzące poza szkic jest odrzucane',()=>{
  const {dir,root}=tmpSketch('Sym');
  const outside=path.join(root,'secret.h');fs.writeFileSync(outside,'secret');
  try{fs.symlinkSync(outside,path.join(dir,'link.h'));}catch{return;}
  const c=makeController({execFile:fakeExec({})});
  assert.throws(()=>c.readFile(dir,'link.h'),e=>e.errorCode==='INVALID_PATH');
});
test('zapis: kopia zapasowa, zachowanie CRLF, wykrycie konfliktu',()=>{
  const {dir}=tmpSketch('Blink');
  const c=makeController({execFile:fakeExec({})});
  const before=c.readFile(dir,'Blink.ino');
  assert.equal(before.eol,'crlf');
  const res=c.writeFile(dir,'Blink.ino','void setup(){pinMode(2,OUTPUT);}\nvoid loop(){}\n',before.hash);
  const after=fs.readFileSync(path.join(dir,'Blink.ino'),'utf8');
  assert.equal(after,'void setup(){pinMode(2,OUTPUT);}\r\nvoid loop(){}\r\n');
  assert.equal(fs.readFileSync(path.join(dir,res.backup),'utf8'),'void setup(){}\r\nvoid loop(){}\r\n');
  assert.equal(res.hash,sha(after));
  // stary hash = plik zmieniony poza ACS
  assert.throws(()=>c.writeFile(dir,'Blink.ino','x',before.hash),e=>e.errorCode==='CONFLICT');
  assert.equal(fs.readFileSync(path.join(dir,'Blink.ino'),'utf8'),after);
});
test('nowy plik: tworzony bez hasha, nie nadpisuje istniejącego bez hasha',()=>{
  const {dir}=tmpSketch('Blink');
  const c=makeController({execFile:fakeExec({})});
  const r=c.writeFile(dir,'config.h','#define X 1\n','');
  assert.equal(r.created,true);assert.equal(r.backup,'');
  assert.throws(()=>c.writeFile(dir,'config.h','#define X 2\n',''),e=>e.errorCode==='CONFLICT');
  assert.throws(()=>c.writeFile(dir,'new.h','x','abc'),e=>e.errorCode==='CONFLICT');
  assert.throws(()=>c.writeFile(dir,'bad.exe','x',''),e=>e.errorCode==='EXT_NOT_ALLOWED');
});
test('kompilacja: argumenty bez powłoki, diagnostyka, zużycie pamięci',async()=>{
  const {dir}=tmpSketch('Blink');
  const out=dir+'/Blink.ino:3:5: error: \'foo\' was not declared in this scope\n'+
    'Sketch uses 1234 bytes (3%) of program storage space. Maximum is 32256 bytes.\n'+
    'Global variables use 200 bytes (9%) of dynamic memory, leaving 1848 bytes for local variables. Maximum is 2048 bytes.\n';
  const spawn=fakeSpawn(out,1);
  const c=makeController({execFile:fakeExec({}),spawn});
  await c.compile(dir,'arduino:avr:uno');
  await new Promise(r=>setTimeout(r,20));
  const s=c.state();
  assert.equal(s.state,'failed');
  assert.deepEqual(spawn.calls[0].args.slice(0,3),['compile','--fqbn','arduino:avr:uno']);
  assert.equal(spawn.calls[0].opts.shell,undefined);
  assert.equal(s.diagnostics[0].file,'Blink.ino');assert.equal(s.diagnostics[0].line,3);assert.equal(s.diagnostics[0].severity,'error');
  assert.equal(s.usage.flash.percent,3);assert.equal(s.usage.ram.max,2048);
});
test('kompilacja: FQBN walidowany, zapis zablokowany w trakcie',async()=>{
  const {dir}=tmpSketch('Blink');
  let proc;
  const spawn=()=>{proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.pid=1;proc.kill=()=>{};return proc;};
  const c=makeController({execFile:fakeExec({}),spawn});
  for(const bad of ['','--help','a b:c:d','esp32:esp32','x:y:z;rm -rf /'])
    await assert.rejects(()=>c.compile(dir,bad),e=>e.errorCode==='INVALID_FQBN',bad);
  await c.compile(dir,'esp32:esp32:esp32:PartitionScheme=huge_app');
  await assert.rejects(()=>c.compile(dir,'arduino:avr:uno'),e=>e.errorCode==='BUSY');
  assert.throws(()=>c.writeFile(dir,'Blink.ino','x',sha(fs.readFileSync(path.join(dir,'Blink.ino'),'utf8'))),e=>e.errorCode==='BUSY');
  assert.equal(c.stop(),true);
  proc.emit('close',null,'SIGTERM');
  assert.equal(c.state().state,'stopped');
});
test('płytki i rdzenie: oba formaty JSON arduino-cli',async()=>{
  const newer=JSON.stringify({detected_ports:[{port:{address:'COM3',protocol:'serial',label:'COM3'},matching_boards:[{name:'Arduino Uno',fqbn:'arduino:avr:uno'}]}]});
  const older=JSON.stringify([{address:'COM4',protocol:'serial',boards:[{name:'ESP32 Dev',fqbn:'esp32:esp32:esp32'}]}]);
  let c=makeController({execFile:fakeExec({'board list':newer})});
  assert.equal((await c.boards()).ports[0].boards[0].fqbn,'arduino:avr:uno');
  c=makeController({execFile:fakeExec({'board list':older})});
  assert.equal((await c.boards()).ports[0].address,'COM4');
  c=makeController({execFile:fakeExec({'core list':JSON.stringify({platforms:[{id:'esp32:esp32',installed_version:'3.0.7'}]})})});
  assert.deepEqual((await c.cores()).cores,[{id:'esp32:esp32',version:'3.0.7'}]);
  await assert.rejects(()=>c.boardSearch('--config-file x'),e=>e.errorCode==='INVALID_QUERY');
});
test('brak arduino-cli daje czytelny komunikat',async()=>{
  const c=makeController({execFile:(b,a,o,cb)=>cb(new Error('nf'),'',''),env:{},platform:'linux'});
  assert.equal((await c.detect()).available,false);
  await assert.rejects(()=>c.boards(),e=>e.errorCode==='CLI_MISSING');
});

const PORTS=JSON.stringify({detected_ports:[{port:{address:'COM3',protocol:'serial',label:'COM3'},matching_boards:[{name:'ESP32 Dev Module',fqbn:'esp32:esp32:esp32'}]},{port:{address:'192.168.1.5',protocol:'network',label:'net'},matching_boards:[]}]});
test('upload: wymaga potwierdzenia, walidacji i widoczności portu; polecenie compile --upload',async()=>{
  const {dir}=tmpSketch('Blink');
  const spawn=fakeSpawn('Writing at 0x1000... (100 %)\nHard resetting via RTS pin...\n',0);
  const c=makeController({execFile:fakeExec({'board list':PORTS}),spawn});
  await assert.rejects(()=>c.upload(dir,'esp32:esp32:esp32','COM3',false),e=>e.errorCode==='CONFIRM_REQUIRED');
  await assert.rejects(()=>c.upload(dir,'esp32:esp32:esp32','COM3; calc',true),e=>e.errorCode==='INVALID_PORT');
  await assert.rejects(()=>c.upload(dir,'esp32:esp32:esp32','--help',true),e=>e.errorCode==='INVALID_PORT');
  await assert.rejects(()=>c.upload(dir,'esp32:esp32:esp32','COM9',true),e=>e.errorCode==='PORT_NOT_FOUND');
  await assert.rejects(()=>c.upload(dir,'esp32:esp32:esp32','/dev/ttyUSB0',true),e=>e.errorCode==='PORT_NOT_FOUND');
  assert.equal(spawn.calls.length,0,'żaden proces nie powinien wystartować przy odrzuceniu');
  await c.upload(dir,'esp32:esp32:esp32','COM3',true);
  await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(spawn.calls[0].args.slice(0,6),['compile','--upload','--port','COM3','--fqbn','esp32:esp32:esp32']);
  assert.equal(spawn.calls[0].opts.shell,undefined);
  const s=c.state();assert.equal(s.kind,'upload');assert.equal(s.state,'completed');assert.equal(s.port,'COM3');
});
test('monitor: walidacja parametrów, koniec po czasie ze stanem completed, zebrane wyjście',async()=>{
  const c0=makeController({execFile:fakeExec({'board list':PORTS})});
  await assert.rejects(()=>c0.monitor('COM3',12345,5),e=>e.errorCode==='INVALID_BAUD');
  await assert.rejects(()=>c0.monitor('COM3',115200,0),e=>e.errorCode==='INVALID_DURATION');
  await assert.rejects(()=>c0.monitor('COM3',115200,999),e=>e.errorCode==='INVALID_DURATION');
  await assert.rejects(()=>c0.monitor('COM7',115200,5),e=>e.errorCode==='PORT_NOT_FOUND');
  let proc;const calls=[];
  const spawn=(exe,args,opts)=>{calls.push(args);proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.pid=1;
    proc.kill=()=>setImmediate(()=>proc.emit('close',null,'SIGTERM'));setImmediate(()=>proc.stdout.emit('data','Temp: 24.5\nTemp: 24.6\n'));return proc;};
  const c=makeController({execFile:fakeExec({'board list':PORTS}),spawn});
  await c.monitor('COM3',115200,1);
  await assert.rejects(()=>c.monitor('COM3',115200,1),e=>e.errorCode==='BUSY');
  await new Promise(r=>setTimeout(r,1300));
  const s=c.state();
  assert.deepEqual(calls[0],['monitor','--port','COM3','--config','baudrate=115200','--quiet']);
  assert.equal(s.kind,'monitor');assert.equal(s.state,'completed');assert.match(s.log,/Temp: 24\.6/);
});
test('monitor zatrzymany przez użytkownika ma stan stopped',async()=>{
  let proc;
  const spawn=()=>{proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.pid=1;proc.kill=()=>setImmediate(()=>proc.emit('close',null,'SIGTERM'));return proc;};
  const c=makeController({execFile:fakeExec({'board list':PORTS}),spawn});
  await c.monitor('COM3',9600,30);
  assert.equal(c.stop(),true);
  await new Promise(r=>setTimeout(r,30));
  assert.equal(c.state().state,'stopped');
});

test('folder: przyjmuje ścieżkę pliku .ino, cudzysłów i końcowy ukośnik',()=>{
  const {dir}=tmpSketch();
  const c=makeController({execFile:fakeExec({})});
  const sep=path.sep;
  for(const form of [dir,dir+sep,`"${dir}"`,path.join(dir,'Blink.ino'),`"${path.join(dir,'Blink.ino')}"`]){
    const r=c.listFiles(form);
    assert.equal(r.sketch,'Blink',form);
    assert.ok(r.files.some(f=>f.path==='Blink.ino'));
  }
  assert.throws(()=>c.listFiles(path.join(dir,'..')),e=>e.errorCode==='NOT_A_SKETCH'); // folder nadrzędny nie jest szkicem
});

function lockedFs(failRename,failDirect){
  const real={...fs};let renames=0;
  return {fs:{...fs,
    renameSync(a,b){renames++;if(failRename)throw Object.assign(new Error('EPERM: operation not permitted'),{code:'EPERM'});return fs.renameSync(a,b);},
    writeFileSync(f,d,e){if(failDirect&&!String(f).endsWith('.acs-tmp')&&String(f).endsWith('.ino')&&!String(f).includes('.acs-backup'))throw Object.assign(new Error('EBUSY'),{code:'EBUSY'});return fs.writeFileSync(f,d,e);}},
   renames:()=>renames};
}
test('zapis: rename blokowany (EPERM) -> zapis bezpośredni, bez śmieci',()=>{
  const {dir}=tmpSketch();const l=lockedFs(true,false);
  const c=makeController({execFile:fakeExec({}),fs:l.fs});
  const r=c.readFile(dir,'Blink.ino');
  const w=c.writeFile(dir,'Blink.ino','#define LED_BUILTIN 2\nvoid setup(){}\n',r.hash);
  assert.ok(l.renames()>=2);
  assert.match(fs.readFileSync(path.join(dir,'Blink.ino'),'utf8'),/LED_BUILTIN 2/);
  assert.ok(!fs.existsSync(path.join(dir,'Blink.ino.acs-tmp')));
  assert.ok(w.backup);
});
test('zapis: plik całkowicie zablokowany -> czytelny błąd, oryginał nietknięty',()=>{
  const {dir}=tmpSketch();const l=lockedFs(true,true);
  const c=makeController({execFile:fakeExec({}),fs:l.fs});
  const r=c.readFile(dir,'Blink.ino');const before=fs.readFileSync(path.join(dir,'Blink.ino'),'utf8');
  assert.throws(()=>c.writeFile(dir,'Blink.ino','x\n',r.hash),e=>e.errorCode==='FILE_LOCKED'&&/inny program/.test(e.message));
  assert.equal(fs.readFileSync(path.join(dir,'Blink.ino'),'utf8'),before);
  assert.ok(!fs.existsSync(path.join(dir,'Blink.ino.acs-tmp')));
});

test('zapis: plik tylko do odczytu -> wprost rozpoznany, z instrukcją attrib',()=>{
  const {dir}=tmpSketch();
  const ro={...fs,accessSync(f,m){if(String(f).endsWith('Blink.ino'))throw Object.assign(new Error('EPERM'),{code:'EPERM'});return fs.accessSync(f,m);}};
  const c=makeController({execFile:fakeExec({}),fs:ro});
  const r=c.readFile(dir,'Blink.ino');
  assert.throws(()=>c.writeFile(dir,'Blink.ino','x\n',r.hash),e=>e.errorCode==='READ_ONLY'&&/attrib -R/.test(e.message));
  assert.ok(!fs.existsSync(path.join(dir,'Blink.ino.acs-tmp')));
});

test('odblokowanie: zdejmuje „tylko do odczytu” z jednego pliku, nic więcej',()=>{
  const {dir}=tmpSketch('Blink',{'util.h':'x\n'});
  const file=path.join(dir,'Blink.ino'),other=path.join(dir,'util.h');
  fs.chmodSync(file,0o444);fs.chmodSync(other,0o444);
  const asRoot=process.getuid&&process.getuid()===0; // root ignoruje bit zapisu — wtedy symulujemy przez fs
  let ro=true;
  const sim={...fs,accessSync(f,m){if(String(f)===file&&ro&&m===fs.constants.W_OK)throw Object.assign(new Error('EPERM'),{code:'EPERM'});return fs.accessSync(f,m);},
   chmodSync(f,m){if(String(f)===file)ro=false;return fs.chmodSync(f,m);}};
  const c=makeController({execFile:fakeExec({}),fs:asRoot?sim:fs});
  const r=c.unlockFile(dir,'Blink.ino');
  assert.deepEqual([r.path,r.wasReadOnly,r.changed],['Blink.ino',true,true]);
  if(!asRoot){assert.ok(fs.statSync(file).mode&0o200);assert.ok(!(fs.statSync(other).mode&0o200));}
  const again=c.unlockFile(dir,'Blink.ino');assert.equal(again.changed,false);
  assert.throws(()=>c.unlockFile(dir,'../x.ino'),e=>e.errorCode==='INVALID_PATH');
  assert.throws(()=>c.unlockFile(dir,'notes.txt'),e=>e.errorCode==='EXT_NOT_ALLOWED');
});
test('odblokowanie: gdy się nie da — czytelny błąd z instrukcją',()=>{
  const {dir}=tmpSketch();const file=path.join(dir,'Blink.ino');
  const stuck={...fs,accessSync(f,m){if(String(f)===file&&m===fs.constants.W_OK)throw Object.assign(new Error('EPERM'),{code:'EPERM'});return fs.accessSync(f,m);},chmodSync(){}};
  const c=makeController({execFile:fakeExec({}),fs:stuck});
  assert.throws(()=>c.unlockFile(dir,'Blink.ino'),e=>e.errorCode==='UNLOCK_FAILED'&&/attrib -R/.test(e.message));
});

test('listFiles: .h/.cpp/podfoldery, sortowanie i metadane',()=>{
  const {dir}=tmpSketch('Demo',{'b.cpp':'int b;','a.h':'#pragma once','util.hpp':'//','extra.ino':'//','src/x.cxx':'//','src/drv/y.h':'//','notes.txt':'x'});
  const d=makeController({execFile:fakeExec({})}).listFiles(dir);
  const names=d.files.map(f=>f.path);
  assert.equal(names[0],'Demo.ino');
  assert.ok(names.indexOf('extra.ino')<names.indexOf('a.h')&&names.indexOf('a.h')<names.indexOf('b.cpp'));
  assert.ok(names.includes('src/x.cxx')&&names.includes('src/drv/y.h'));
  assert.ok(!names.includes('notes.txt'));
  assert.ok(d.totalBytes>0&&d.truncated===false);
});
