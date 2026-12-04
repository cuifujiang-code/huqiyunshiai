import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9515;
const OUT=path.join(ROOT,'_reports/走查'); fs.mkdirSync(OUT,{recursive:true});
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1680,1400','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-fig-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2500);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});`);
await cmd('Page.navigate',{url:BASE+'/teacher/exam-builder'});await sleep(5000);

async function search(kw){
  // 找到所有 input，定位搜索框
  const found=await ev(`(()=>{const ins=[...document.querySelectorAll('input')];const i=ins.find(x=>(x.placeholder||'').includes('搜索')||(x.placeholder||'').includes('关键词'));if(!i)return 'noinput:'+ins.map(x=>x.placeholder).join('|');const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;setter.call(i,${JSON.stringify(kw)});i.dispatchEvent(new Event('input',{bubbles:true}));i.focus();return 'typed'})()`);
  console.log('SEARCH_SETUP',found);
  await sleep(1200); // 等 debounce
  await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await sleep(5500);
}

const results={};
for(const kw of ['外接球被平面','函数的部分图象如图']){
  await search(kw);
  const d=await ev(`JSON.stringify({
    kw:${JSON.stringify(kw)},
    articles:document.querySelectorAll('article').length,
    imgs:document.querySelectorAll('article img').length,
    imgSrcs:[...document.querySelectorAll('article img')].map(i=>i.src).slice(0,3),
    imgLoaded:[...document.querySelectorAll('article img')].filter(i=>i.complete&&i.naturalWidth>0).length,
    katex:document.querySelectorAll('article .katex').length,
    bracketCount:[...document.querySelectorAll('article')].reduce((a,e)=>a+((e.innerText||'').match(/\\[图片[:：]?\\d+\\]/g)||[]).length,0),
    badgeCount:[...document.querySelectorAll('article')].reduce((a,e)=>a+((e.innerText||'').match(/原图缺失/g)||[]).length,0),
    firstText:(document.querySelector('article')?.innerText||'').slice(0,120)
  })`);
  results[kw]=JSON.parse(d);
  console.log('RESULT',d);
  const shot=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  if(shot.result?.data){fs.writeFileSync(path.join(OUT,`08_组卷_v6_${kw}.png`),Buffer.from(shot.result.data,'base64'))}
}
fs.writeFileSync(path.join(OUT,'08_组卷_v6_diag.json'),JSON.stringify(results,null,2));
console.log('ALL SHOTS SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
