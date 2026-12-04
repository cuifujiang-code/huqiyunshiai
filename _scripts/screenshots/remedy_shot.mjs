import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9837;
const OUT=path.join(ROOT,'_reports/走查');
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1300,1700','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-rm2-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(1800);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});`);
await cmd('Page.navigate',{url:BASE+'/parent/roadmap'});await sleep(5500);
console.log('RED_NODES', await ev(`document.querySelectorAll('button').length && [...document.querySelectorAll('button')].filter(b=>b.innerText.includes('查看补救方案')).length`));
const shot1=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
if(shot1.result?.data){fs.writeFileSync(path.join(OUT,'32_红灯预警路线图.png'),Buffer.from(shot1.result.data,'base64'))}
// 点开补救方案
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('查看补救方案'));if(b){b.click();return true}return false})()`);
await sleep(12000);
console.log('DIALOG', await ev(`document.body.innerText.includes('AI 补救方案')?'open':'no'`));
console.log('HAS_PDF', await ev(`!!document.querySelector('a[download]')`));
const shot2=await cmd('Page.captureScreenshot',{format:'png'});
if(shot2.result?.data){fs.writeFileSync(path.join(OUT,'33_补救方案弹窗.png'),Buffer.from(shot2.result.data,'base64'))}
console.log('SHOTS_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
