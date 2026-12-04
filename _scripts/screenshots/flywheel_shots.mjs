import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9857;
const OUT=path.join(ROOT,'_reports/走查');
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1300,1200','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-fw-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(1800);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});`);

// 1) 老师待办中心
await cmd('Page.navigate',{url:BASE+'/teacher/tasks'});await sleep(4000);
console.log('TASKS_TEXT', (await ev(`document.body.innerText.slice(0,160).replace(/\\n/g,' | ')`)));
let s1=await cmd('Page.captureScreenshot',{format:'png'});
if(s1.result?.data){fs.writeFileSync(path.join(OUT,'34_老师待办中心.png'),Buffer.from(s1.result.data,'base64'))}

// 2) 家长端：红灯 + 补救弹窗 + 发送
await cmd('Page.navigate',{url:BASE+'/parent/roadmap'});await sleep(5500);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('查看补救方案'));if(b){b.click();return true}return false})()`);
await sleep(13000);
const sent = await ev(`(async()=>{
  const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('发送给老师审核'));
  if(!b) return 'no-btn';
  b.click();
  await new Promise(r=>setTimeout(r,2500));
  return document.body.innerText.includes('已发送，等待老师审核') ? 'sent' : 'pending';
})()`);
console.log('SEND', sent);
let s2=await cmd('Page.captureScreenshot',{format:'png'});
if(s2.result?.data){fs.writeFileSync(path.join(OUT,'35_家长发送审核.png'),Buffer.from(s2.result.data,'base64'))}
console.log('SHOTS_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
