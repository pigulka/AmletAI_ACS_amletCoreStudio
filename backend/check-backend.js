'use strict';
// FIX55: bezpieczna diagnostyka dostępności lokalnego czytnika WWW i PDF.
// Nie pobiera zewnętrznych adresów ani nie wypisuje tokenu sesji.
const http = require('node:http');
const endpoint = 'http://127.0.0.1:8765/health';
const attempts = Number(process.argv[2] || 8);
function request() {
  return new Promise(resolve => {
    const req = http.get(endpoint, {headers:{Origin:'null'},timeout:800}, res => {
      const chunks=[];
      res.on('data',d=>chunks.push(d));
      res.on('end',()=>{
        try {
          const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(res.statusCode===200 && data.service==='acs-local-reader' && data.status==='ready');
        } catch (_) { resolve(false); }
      });
    });
    req.on('timeout',()=>req.destroy());
    req.on('error',()=>resolve(false));
  });
}
(async()=>{
  for(let i=0;i<attempts;i++){
    if(await request()){
      console.log('ACS FIX55: Backend WWW/PDF gotowy: http://127.0.0.1:8765');
      process.exitCode=0;
      return;
    }
    if(i+1<attempts)await new Promise(r=>setTimeout(r,400));
  }
  console.error('ACS FIX55: Backend nie odpowiada. Sprawdz okno "ACS Backend WWW-PDF" (np. zajety port 8765).');
  process.exitCode=1;
})();
