import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9491;
const OUT=path.join(ROOT,'_reports/走查'); fs.mkdirSync(OUT,{recursive:true});
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1600,1200','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-bugbefore-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2500);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});`);
await cmd('Page.navigate',{url:BASE+'/teacher/question-bank'});await sleep(4000);
// 切公域题库
const click=async txt=>ev(`(()=>{const e=[...document.querySelectorAll('button,span,div,a')].find(x=>x.children.length===0&&(x.textContent||'').trim()===${JSON.stringify(txt)});if(e){e.click();return 'clicked'}return 'notfound'})()`);
console.log('CLICK_PUBLIC',await click('公域题库'));await sleep(4000);
const diag=await ev(`JSON.stringify({
  url:location.href,
  total:(document.body.innerText.match(/共\\s*(\\d+)\\s*题/)||[])[1]||null,
  cards:document.querySelectorAll('.question-content-render').length,
  bracketText:(document.body.innerText.match(/\\[图片:\\d+\\]/g)||[]).slice(0,10),
  bareLatex:(document.body.innerText.match(/\\\\[a-zA-Z]+/g)||[]).slice(0,10),
  katex:document.querySelectorAll('.katex').length,
  imgs:document.querySelectorAll('.question-content-render img').length,
  firstCard:(document.querySelector('.question-content-render')?.innerText||'').slice(0,300)
})`);
console.log('DIAG',diag);
const shot=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
if(shot.result?.data){fs.writeFileSync(path.join(OUT,'00_题库裸文本_修复前.png'),Buffer.from(shot.result.data,'base64'));console.log('SHOT saved')}
ws.close();edge.kill('SIGKILL');process.exit(0);
