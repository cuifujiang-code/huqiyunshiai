import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9917;
const OUT=path.join(ROOT,'_reports/走查');
const T_TEACHER=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const T_STUDENT=fs.readFileSync(path.join(ROOT,'_reports/student_token.txt'),'utf8').trim();
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1400,1300','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-e2e-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
const setToken=async (t)=>{ await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(t)});localStorage.setItem('huaqi.auth.user',JSON.stringify({id:'${t===T_TEACHER?'a0000000-0000-4000-8000-000000009999':'d0000001-0001-4001-8001-000000000001'}',user_metadata:{role:'${t===T_TEACHER?'teacher':'student'}'}}));`)};
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(1800);

// 1) 老师学情看板
await setToken(T_TEACHER);
await cmd('Page.navigate',{url:BASE+'/teacher/student-analytics'});await sleep(6500);
console.log('ANALYTICS', await ev(`document.body.innerText.slice(0,220).replace(/\\n/g,' | ')`));
let s1=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
if(s1.result?.data){fs.writeFileSync(path.join(OUT,'41_真实学生学情看板.png'),Buffer.from(s1.result.data,'base64'))}

// 2) 学生端我的规划
await setToken(T_STUDENT);
await cmd('Page.navigate',{url:BASE+'/student/my-plan'});await sleep(5000);
console.log('MYPLAN', (await ev(`document.body.innerText.slice(0,110).replace(/\\n/g,' | ')`)));
let s2=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
if(s2.result?.data){fs.writeFileSync(path.join(OUT,'42_学生我的规划.png'),Buffer.from(s2.result.data,'base64'))}

// 3) 家长端红灯 + 微卷
await setToken(T_TEACHER);
await cmd('Page.navigate',{url:BASE+'/parent/roadmap'});await sleep(6000);
await ev(`(()=>{const s=document.querySelector('select');if(!s)return 'no-select';const setter=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set;setter.call(s,'0');s.dispatchEvent(new Event('change',{bubbles:true}));return s.value})()`);
await sleep(2500);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('查看补救方案'));if(b){b.click();return true}return false})()`);
await sleep(13000);
console.log('DIALOG', await ev(`document.body.innerText.includes('AI 补救方案')?'open':'no'`));
let s3=await cmd('Page.captureScreenshot',{format:'png'});
if(s3.result?.data){fs.writeFileSync(path.join(OUT,'43_真实学生家长端微卷.png'),Buffer.from(s3.result.data,'base64'))}
console.log('SHOTS_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
