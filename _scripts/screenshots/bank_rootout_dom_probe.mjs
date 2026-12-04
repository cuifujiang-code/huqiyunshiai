import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9499;
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1600,1400','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-probe-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2000);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});`);
await cmd('Page.navigate',{url:BASE+'/teacher/exam-builder'});await sleep(4000);
await ev(`(()=>{const i=document.querySelector('input[placeholder*="搜索"],input[placeholder*="关键词"]');if(i){const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;setter.call(i,'正方体的外接球');i.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
await sleep(600);
await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
await sleep(4000);
const d=await ev(`JSON.stringify({
  articles:document.querySelectorAll('article').length,
  firstArticleHTML:(document.querySelector('article')?.innerHTML||'').slice(0,1500),
  imgsInArticle:document.querySelectorAll('article img').length,
  rawImgText:document.body.innerText.includes('<img')
})`);
console.log(d);
const shot=await cmd('Page.captureScreenshot',{format:'png'});
if(shot.result?.data){fs.writeFileSync(path.join(process.cwd(),'_reports/走查/03_几何题DOM探针.png'),Buffer.from(shot.result.data,'base64'))}
ws.close();edge.kill('SIGKILL');process.exit(0);
