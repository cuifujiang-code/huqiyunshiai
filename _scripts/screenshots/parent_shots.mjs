import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9817;
const OUT=path.join(ROOT,'_reports/走查');
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1200,900','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-pn-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');
// 1) 登录页（无登录态）
await ev(`localStorage.clear()`).catch(()=>{});
await cmd('Page.navigate',{url:BASE+'/parent/login'});await sleep(4000);
console.log('LOGIN_TEXT', (await ev(`document.body.innerText.slice(0,80).replace(/\\n/g,' | ')`)));
let s1=await cmd('Page.captureScreenshot',{format:'png'});
if(s1.result?.data){fs.writeFileSync(path.join(OUT,'30_家长登录页.png'),Buffer.from(s1.result.data,'base64'))}
// 2) 绑定页（新账号无绑定）
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});`);
await cmd('Page.navigate',{url:BASE+'/parent/roadmap'});await sleep(5000);
console.log('ROADMAP_STATE', await ev(`document.body.innerText.includes('绑定你的孩子')?'bind':'plan'`));
let s2=await cmd('Page.captureScreenshot',{format:'png'});
if(s2.result?.data){fs.writeFileSync(path.join(OUT,'31_绑定孩子页.png'),Buffer.from(s2.result.data,'base64'))}
console.log('SHOTS_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
