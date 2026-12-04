import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9557;
const OUT=path.join(ROOT,'_reports/走查'); fs.mkdirSync(OUT,{recursive:true});
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1500,1200','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-ml-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2200);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});`);
await cmd('Page.navigate',{url:BASE+'/teacher/handout-studio'});await sleep(4500);
// 点「公式」按钮
const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='公式');if(b){b.click();return true}return false})()`);
console.log('CLICKED', clicked);
await sleep(1600);
const hasField = await ev(`!!document.querySelector('math-field')`);
console.log('MATH_FIELD', hasField);
// 往 math-field 里写一个分式，并打开虚拟键盘
await ev(`(()=>{const mf=document.querySelector('math-field');if(!mf)return 'no-field';mf.value='\\\\frac{a+b}{c-d}';mf.dispatchEvent(new Event('input'));try{mf.executeCommand('toggleVirtualKeyboard')}catch(e){}return 'ok'})()`);
await sleep(1800);
let shot=await cmd('Page.captureScreenshot',{format:'png'});
if(shot.result?.data){fs.writeFileSync(path.join(OUT,'17_MathLive键盘.png'),Buffer.from(shot.result.data,'base64'))}
console.log('SHOT_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
