/**
 * 真机验收 v2：题库图文一致性修复（轮询等待，稳定版）
 */
import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), OUT=path.join(ROOT,'_reports/visual_fix_shots'), BASE='https://huqiyunshiai.online', PORT=9480;
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
fs.mkdirSync(OUT,{recursive:true});
const edge=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1440,1100','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-vfix-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<100;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async(expr)=>{const r=await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});return r.result?.result?.value};
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2500);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});1`);
await cmd('Page.navigate',{url:BASE+'/teacher/question-bank'});await sleep(4000);

// 轮询：反复点「公域题库」直到 cards>0
let cards=0;
for(let i=0;i<12;i++){
  await ev(`(()=>{const e=[...document.querySelectorAll('button,span,div,a')].find(x=>x.children.length===0&&(x.textContent||'').trim()==='公域题库');if(e)e.click();return !!e})()`);
  await sleep(1500);
  cards=Number(await ev(`document.querySelectorAll('.question-content-render').length`))||0;
  if(cards>0){console.log('PUBLIC_TAB_READY',cards);break}
}
const stats=async()=>JSON.parse(await ev(`JSON.stringify({cards:document.querySelectorAll('.question-content-render').length,imgs:document.querySelectorAll('.question-content-render img').length,imgOK:[...document.querySelectorAll('.question-content-render img')].filter(i=>i.complete&&i.naturalWidth>0).length,katex:document.querySelectorAll('.katex').length,rawCases:(document.body.innerText.match(/\\\\begin\{cases\}/g)||[]).length,rawLeq:(document.body.innerText.match(/\\\\leqslant/g)||[]).length,warnNoFig:(document.body.innerText.match(/源图丢失/g)||[]).length,warnGarbled:(document.body.innerText.match(/解析异常/g)||[]).length,loading:(document.body.innerText.match(/加载中/g)||[]).length})`));
async function shot(name){const r=await cmd('Page.captureScreenshot',{format:'png'});if(r.result?.data)fs.writeFileSync(path.join(OUT,name+'.png'),Buffer.from(r.result.data,'base64'));console.log('SHOT',name,JSON.stringify(await stats()))}

await shot('01_公域题库_公式正常');
// 搜索：填入关键词并按回车，轮询等加载完成
async function search(kw){
  await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>/全文搜索/.test(x.placeholder||''))||document.querySelector('input');if(!i)return 0;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,${JSON.stringify(kw)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 1})()`);
  for(let i=0;i<20;i++){await sleep(1000);const s=await stats();if(s.loading===0&&i>1)break}
  return await stats();
}
const s2=await search('单调递减函数');await shot('02_搜索_cases公式');
console.log('CHECK cases裸奔=',s2.rawCases,'katex=',s2.katex);
const s3=await search('ln x');await shot('03_搜索_回填函数图');
const s4=await search('长方形折叠');await shot('04_搜索_无图警告');
ws.close();edge.kill('SIGKILL');process.exit(0);
