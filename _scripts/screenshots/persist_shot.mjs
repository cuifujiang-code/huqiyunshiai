import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9567;
const OUT=path.join(ROOT,'_reports/走查'); fs.mkdirSync(OUT,{recursive:true});
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1500,1200','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-persist-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2200);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});localStorage.removeItem('huaqi.handout.lastDocId');`);
await cmd('Page.navigate',{url:BASE+'/teacher/handout-studio'});await sleep(4500);

// 改标题（绕过 React 受控 input）
const setTitle = await ev(`(()=>{
  const i=document.querySelector('input[placeholder="讲义标题"]');
  if(!i) return 'no-input';
  const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  setter.call(i,'落库验证 — 函数的单调性与最值');
  i.dispatchEvent(new Event('input',{bubbles:true}));
  return i.value;
})()`);
console.log('TITLE_SET', setTitle);
await sleep(4000); // 等自动保存
const savedId = await ev(`localStorage.getItem('huaqi.handout.lastDocId')`);
console.log('DOC_ID', savedId);
console.log('SAVED_HINT', await ev(`document.body.innerText.match(/草稿已保存[^\\n]*/)?.[0] || ''`));

// 刷新，验证恢复
await cmd('Page.reload');await sleep(5000);
const after = await ev(`JSON.stringify({
  title: document.querySelector('input[placeholder="讲义标题"]')?.value || '',
  hasEditor: !!document.querySelector('.ProseMirror'),
  blocks: document.querySelectorAll('.ProseMirror blockquote').length,
  math: document.querySelectorAll('.math-node').length
})`);
console.log('AFTER_RELOAD', after);
const shot=await cmd('Page.captureScreenshot',{format:'png'});
if(shot.result?.data){fs.writeFileSync(path.join(OUT,'18_落库恢复.png'),Buffer.from(shot.result.data,'base64'))}
console.log('SHOT_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
