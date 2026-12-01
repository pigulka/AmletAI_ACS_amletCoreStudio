/* ACS R0.22.0 — drobne zachowania interfejsu: menu „Narzędzia”, pasek stanu czatu, karty startowe w pustym czacie, szuflada paska bocznego na wąskich ekranach. */
(function(){'use strict';
 const $=id=>document.getElementById(id);

 function toolsMenu(){
  const menu=$('acsToolsMenu');if(!menu)return;
  document.addEventListener('click',e=>{if(menu.open&&!menu.contains(e.target))menu.open=false;});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu.open){menu.open=false;const s=menu.querySelector('summary');if(s)s.focus();}});
 }

 // Pastylki stanu: kolor wynika z tekstu ustawianego przez app.js (zielony = działa, pomarańczowy = wymaga uwagi).
 function statusPills(){
  ['acsInternetStatus','acsBackendStatus'].forEach(id=>{
   const n=$(id);if(!n)return;
   const sync=()=>{
    const t=(n.textContent||'').trim();
    const lvl=/^(✅|🟢)|aktywny|włączon/i.test(t)?'ok':/^(⚠|❌|🔴)|niedostępn|brak|błąd/i.test(t)?'warn':'muted';
    if(n.dataset.level!==lvl)n.dataset.level=lvl;
    if(n.title!==t)n.title=t;
   };
   sync();new MutationObserver(sync).observe(n,{childList:true,characterData:true,subtree:true});
  });
 }

 // Karty startowe: tylko podpowiadają treść pola wpisywania — niczego nie wysyłają.
 const STARTERS=[
  {t:'Znajdź datasheet',d:'Parametry, piny, napięcia i noty katalogowe układu.',q:'Znajdź datasheet i najważniejsze parametry (zasilanie, piny, interfejsy) układu: ',mode:'datasheet'},
  {t:'Zdiagnozuj błąd kompilacji',d:'Szukaj rozwiązań na forach dla komunikatu z arduino-cli.',q:'Szukaj na forach rozwiązania błędu kompilacji (ESP32 / Arduino): ',mode:'forums'},
  {t:'Biblioteka lub przykład kodu',d:'Gotowe biblioteki i przykłady dla czujnika lub modułu.',q:'Znajdź bibliotekę Arduino i przykładowy kod do: ',mode:'code'},
  {t:'Szkic i wgrywanie',d:'Otwórz panel Arduino: szkic, pętla AI, kompilacja, port.',view:'arduino'}
 ];
 function starters(){
  const chat=$('chatContainer'),input=$('userInput');if(!chat||!input)return;
  const sync=()=>{
   const has=chat.querySelector('.acs-starters'),used=chat.querySelector('.msg-user-box');
   if(used){if(has)has.remove();return;}
   chat.querySelectorAll('.acs-starters').forEach((x,i)=>{if(i>0)x.remove();});
   if(has||!chat.children.length)return;
   const box=document.createElement('div');box.className='acs-starters';box.setAttribute('role','group');box.setAttribute('aria-label','Na początek');
   STARTERS.forEach((s,i)=>{
    const b=document.createElement('button');b.type='button';b.className='acs-starter';b.dataset.idx=String(i);
    const st=document.createElement('strong');st.textContent=s.t;const sp=document.createElement('span');sp.textContent=s.d;b.append(st,sp);
    box.append(b);
   });
   chat.append(box);
  };
  // delegacja: czat bywa przebudowywany przez innerHTML, co gubi słuchacze zdarzeń z samych przycisków
  chat.addEventListener('click',e=>{
   const b=e.target.closest&&e.target.closest('.acs-starter');if(!b)return;
   const s=STARTERS[Number(b.dataset.idx)];if(!s)return;
   if(s.view){if(typeof switchView==='function')switchView(s.view);return;}
   if(s.mode&&typeof acsSetSourceMode==='function'){try{acsSetSourceMode(s.mode);}catch(_){}}
   input.value=s.q;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
   try{input.setSelectionRange(input.value.length,input.value.length);}catch(_){}
  });
  sync();new MutationObserver(sync).observe(chat,{childList:true});
 }

 // Wąskie ekrany: pasek boczny jest szufladą nad treścią; zamyka się po wyborze pozycji lub kliknięciu w tło.
 function drawer(){
  const mq=window.matchMedia('(max-width:760px)');
  const bd=document.createElement('div');bd.className='acs-backdrop';bd.setAttribute('aria-hidden','true');document.body.append(bd);
  const close=()=>{if(mq.matches&&!document.body.classList.contains('sidebar-collapsed')&&typeof toggleSidebar==='function')toggleSidebar();};
  bd.addEventListener('click',close);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
  const sb=$('appSidebar');
  if(sb)sb.addEventListener('click',e=>{
   const t=e.target.closest&&e.target.closest('.sidebar-command,.nav-item,.conversation-item,.chat-row,.project-chip');
   if(t&&!e.target.closest('.chat-more,.section-add,button.section-collapse'))setTimeout(close,120);
  });
  // pierwsze uruchomienie na wąskim ekranie: szuflada zamknięta, jeśli użytkownik nie wybrał inaczej
  let pref=null;try{pref=localStorage.getItem('amlet_sidebar_collapsed');}catch(_){}
  if(mq.matches&&pref===null)document.body.classList.add('sidebar-collapsed');
 }
 function init(){toolsMenu();statusPills();starters();drawer();}
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
