import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9727;
const OUT=path.join(ROOT,'_reports/走查');
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1500,1150','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-flt-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.method==='Runtime.exceptionThrown') console.log('[EX]',(m.params.exceptionDetails?.exception?.description||'').slice(0,200)); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2000);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});localStorage.removeItem('huaqi.handout.lastDocId');`);
await cmd('Page.navigate',{url:BASE+'/teacher/handout-studio'});await sleep(4500);
await ev(`[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='题库选题')?.click()`);
await sleep(6000);
console.log('FILTER_UI', await ev(`JSON.stringify({
  total:(document.body.innerText.match(/共 (\\d+) 道匹配/)||[])[1]||'0',
  chips:[...document.querySelectorAll('.fixed.inset-0 button')].filter(b=>/全部|单选题|多选题|基础|中等|2025|2024/.test(b.innerText.trim())).map(b=>b.innerText.trim()).slice(0,12)
})`));
const shot1=await cmd('Page.captureScreenshot',{format:'png'});
if(shot1.result?.data){fs.writeFileSync(path.join(OUT,'24_深筛面板.png'),Buffer.from(shot1.result.data,'base64'))}
// 点难度"基础"筛选
await ev(`(()=>{const b=[...document.querySelectorAll('.fixed.inset-0 button')].find(x=>x.innerText.trim()==='基础');if(b){b.click();return true}return false})()`);
await sleep(4500);
console.log('AFTER_DIFF', await ev(`(document.body.innerText.match(/共 (\\d+) 道匹配/)||[])[1]||'0'`));
// 勾选两道
const picked = await ev(`(async()=>{
  const cards=[...document.querySelectorAll('.fixed.inset-0 button')].filter(b=>b.querySelector('.line-clamp-3'));
  if(cards.length<2) return 'cards:'+cards.length;
  cards[0].click(); await new Promise(r=>setTimeout(r,300));
  cards[1].click(); await new Promise(r=>setTimeout(r,300));
  return 'picked2';
})()`);
console.log('PICKED', picked);
const inserted = await ev(`(async()=>{
  const btn=[...document.querySelectorAll('button')].find(x=>/插入 \\d+ 道题/.test(x.innerText));
  if(!btn) return 'no-btn';
  btn.click();
  await new Promise(r=>setTimeout(r,1500));
  const ed=document.querySelector('.ProseMirror');
  return JSON.stringify({srcQid:ed.querySelectorAll('[data-src-qid]').length, math:document.querySelectorAll('.math-node').length, blocks:ed.children.length});
})()`);
console.log('INSERTED', inserted);
await sleep(1500);
const shot2=await cmd('Page.captureScreenshot',{format:'png'});
if(shot2.result?.data){fs.writeFileSync(path.join(OUT,'25_批量插入.png'),Buffer.from(shot2.result.data,'base64'))}
console.log('SHOTS_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
