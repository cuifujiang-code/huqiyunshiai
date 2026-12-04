import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9927;
const OUT=path.join(ROOT,'_reports/走查');
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1400,1400','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-dt-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(1800);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});`);

await cmd('Page.navigate',{url:BASE+'/teacher/student-analytics'});await sleep(7000);
console.log('HAS_NAME', await ev(`document.body.innerText.includes('李小明')?'yes':'no'`));
let s1=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
if(s1.result?.data){fs.writeFileSync(path.join(OUT,'44_学情看板_真实姓名.png'),Buffer.from(s1.result.data,'base64'))}

await cmd('Page.navigate',{url:BASE+'/teacher/student-detail/d0000001-0001-4001-8001-000000000001'});await sleep(6000);
console.log('DETAIL', (await ev(`document.body.innerText.slice(0,140).replace(/\\n/g,' | ')`)));
let s2=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
if(s2.result?.data){fs.writeFileSync(path.join(OUT,'45_学生个人学情页.png'),Buffer.from(s2.result.data,'base64'))}
console.log('SHOTS_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
