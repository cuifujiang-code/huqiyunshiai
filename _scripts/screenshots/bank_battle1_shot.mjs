import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9525;
const OUT=path.join(ROOT,'_reports/走查'); fs.mkdirSync(OUT,{recursive:true});
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1600,1200','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-compliance-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2200);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});`);
await cmd('Page.navigate',{url:BASE+'/teacher/question-bank'});await sleep(3500);
const click=async txt=>ev(`(()=>{const e=[...document.querySelectorAll('button,span,div,a')].find(x=>x.children.length===0&&(x.textContent||'').trim()===${JSON.stringify(txt)});if(e){e.click();return 'clicked'}return 'notfound'})()`);
await click("公域题库");await sleep(5500);await click("公域题库");await sleep(2500);

async function search(kw){
  await ev(`(()=>{const i=document.querySelector('input[placeholder*="搜索"]');if(i){const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;setter.call(i,${JSON.stringify(kw)});i.dispatchEvent(new Event('input',{bubbles:true}));return 'typed'}return 'noinput'})()`);
  await sleep(600);
  await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await sleep(3500);
}

const results={};
for(const kw of ['如图','函数']){
  await search(kw);
  const d=await ev(`JSON.stringify({
    kw:${JSON.stringify(kw)},
    cards:document.querySelectorAll('.question-content-render').length,
    supabaseInPage:((document.body.innerText||'').match(/supabase/gi)||[]).length,
    supabaseImgSrc:[...document.querySelectorAll('img')].filter(i=>/supabase/i.test(i.getAttribute('src')||'')).length,
    bracketCount:[...document.querySelectorAll('.question-content-render')].reduce((a,e)=>a+((e.innerText||'').match(/\\[图片:\\d+\\]/g)||[]).length,0),
    katex:document.querySelectorAll('.question-content-render .katex').length,
    imgs:document.querySelectorAll('.question-content-render img.question-figure').length,
    first:(document.querySelector('.question-content-render')?.innerText||'').slice(0,120)
  })`);
  results[kw]=JSON.parse(d);
  console.log('RESULT',d);
  const shot=await cmd('Page.captureScreenshot',{format:'png'});
  if(shot.result?.data){fs.writeFileSync(path.join(OUT,`12_战役一_搜索_${kw}.png`),Buffer.from(shot.result.data,'base64'))}
}
fs.writeFileSync(path.join(OUT,'12_战役一_diag.json'),JSON.stringify(results,null,2));
console.log('ALL SHOTS SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
