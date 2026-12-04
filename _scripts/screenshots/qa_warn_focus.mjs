import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import os from 'node:os';
const ROOT=process.cwd(),OUT=path.join(ROOT,'_reports/visual_fix_shots'),BASE='https://huqiyunshiai.online',PORT=9484;
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1440,1100','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-if-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let page;for(let i=0;i<100;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async(e)=>{const r=await cmd('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});return r.result?.result?.value};
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2500);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});1`);
await cmd('Page.navigate',{url:BASE+'/teacher/question-bank'});await sleep(4000);
for(let i=0;i<10;i++){await ev(`(()=>{const e=[...document.querySelectorAll('*')].find(x=>x.children.length===0&&(x.textContent||'').trim()==='公域题库');if(e)e.click();return 1})()`);await sleep(1000);if(Number(await ev(`document.querySelectorAll('.question-content-render').length`))>0)break}
await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>/全文搜索/.test(x.placeholder||''));const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'水轮');i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 1})()`);await sleep(9000);
const imgInfo=await ev(`(()=>{const w=[...document.querySelectorAll('*')].find(x=>x.children.length===0&&/源图丢失/.test(x.textContent||''));if(!w)return 'NO_WARN';w.scrollIntoView({block:'center'});return JSON.stringify({warn:w.textContent.trim(),warns:(document.body.innerText.match(/源图丢失/g)||[]).length})})()`);
console.log('WARN',imgInfo); await sleep(1200);
const s=await cmd('Page.captureScreenshot',{format:'png'});if(s.result?.data)fs.writeFileSync(path.join(OUT,'06_无图题红色警告特写.png'),Buffer.from(s.result.data,'base64'));
ws.close();edge.kill('SIGKILL');process.exit(0);
