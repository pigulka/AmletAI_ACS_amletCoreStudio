'use strict';
// Test czystych funkcji wyboru profilu źródeł z app.js (bez przeglądarki): node --test backend/test-source-profiles.js
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
const a=src.indexOf('function acsDetectSourceCategory');
const b=src.indexOf("window.addEventListener('DOMContentLoaded',acsUpdateSourceMode);");
const modes=/const ACS_SOURCE_MODES=(\[[^\]]*\]);/.exec(src)[1];
const ctx=vm.createContext({});
vm.runInContext('const ACS_SOURCE_MODES='+modes+';\n'+src.slice(a,b)+'\nthis.detect=acsDetectSourceCategory;this.profile=acsSearchProfile;this.modes=ACS_SOURCE_MODES;',ctx);
const cases=[
 ['Guru Meditation Error: Core 1 panic\'ed (LoadProhibited) na ESP32','forums'],
 ['dlaczego ESP32 nie działa z WiFi po deep sleep','forums'],
 ["error: 'bad' was not declared in this scope",'forums'],
 ['biblioteka do DHT22 na ESP32','code'],
 ['szukam repozytorium z przykładem OTA na GitHub','code'],
 ['datasheet BME280','datasheet'],
 ['pinout ESP32-S3 DevKitC','datasheet'],
 ['dokumentacja ESP-IDF v5.3','docs'],
 ['esp-idf release notes','docs'],
 ['zamiennik dla LM2596 w TME','parts'],
 ['cena Arduino Uno w sklepach','products'],
 ['najnowsze wiadomości o Raspberry Pi','news'],
 ['jaka jest stolica Francji','general']];
for(const [q,expected] of cases)test('wykrywanie: '+q,()=>assert.equal(ctx.detect(q),expected));
test('profile: każdy tryb ma instrukcję, a nowe tryby zakazują zmyślania i długich cytatów',()=>{
  for(const m of ctx.modes.filter(x=>x!=='auto')){const p=ctx.profile('x',m);assert.ok(p.name&&p.instruction.length>40,m);}
  assert.match(ctx.profile('x','forums').instruction,/niesprawdzon/);
  assert.match(ctx.profile('x','code').instruction,/Nie wklejaj długich fragmentów/);
  assert.match(ctx.profile('x','parts').instruction,/WYŁĄCZNIE gdy źródło/);
});
test('profile: tryb auto wybiera na podstawie zapytania',()=>assert.equal(ctx.profile('biblioteka do OLED SSD1306','auto').name,'GitHub / biblioteki i kod'));
