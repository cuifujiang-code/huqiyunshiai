import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process'; import os from 'node:os';
const ROOT=process.cwd(), BASE='https://huqiyunshiai.online', PORT=9627;
const OUT=path.join(ROOT,'_reports/走查');
const TOKEN=fs.readFileSync(path.join(ROOT,'_reports/live_token.txt'),'utf8').trim();
const UID='a0000000-0000-4000-8000-000000009999';
const USER={id:UID,aud:'authenticated',role:'authenticated',phone:'+8613800009999',email:'',app_metadata:{provider:'local',providers:['local']},user_metadata:{role:'teacher',phone:'+8613800009999'},created_at:new Date().toISOString()};
const edge=spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--window-size=1500,1150','--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'hq-ggb-'+Date.now())}`,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let page;for(let i=0;i<80;i++){try{const a=await(await fetch(`http://127.0.0.1:${PORT}/json`)).json();page=a.find(t=>t.type==='page');if(page)break}catch{}await sleep(250)}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.method==='Runtime.exceptionThrown') console.log('[EX]',(m.params.exceptionDetails?.exception?.description||'').slice(0,200)); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const cmd=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>(await cmd('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result.result.value;
await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Page.navigate',{url:BASE+'/'});await sleep(2000);
await ev(`localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});`);
await cmd('Page.navigate',{url:BASE+'/teacher/handout-studio'});await sleep(4000);
const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='插入图形');if(b){b.click();return true}return false})()`);
console.log('CLICKED', clicked);
await sleep(11000);
const state = await ev(`(()=>{
  const f=document.querySelector('iframe[src="/ggb_host.html"]');
  if(!f) return 'no-iframe';
  const w=f.contentWindow;
  return JSON.stringify({hasCreate: typeof w.createGGB, hasApi: !!w.api, hasGet: typeof w.getBoardData});
})()`);
console.log('IFRAME_STATE', state);
// 在画板里画四棱锥
const drawn = await ev(`(()=>{
  const f=document.querySelector('iframe[src="/ggb_host.html"]');
  const w=f?.contentWindow; if(!w?.api) return 'no-api';
  const cmds=['A=(0,0)','B=(3,0)','C=(4.2,1.1)','D=(1.2,1.1)','P=(0.6,3.2)',
    'Polygon(A,B,C,D)','Segment(P,A)','Segment(P,B)','Segment(P,C)','Segment(P,D)'];
  for(const c of cmds){ try{ w.api.evalCommand(c) }catch(e){} }
  for(const n of w.api.getAllObjectNames()){ const t=w.api.getObjectType(n);
    try{ if(t==='point'){w.api.setPointSize(n,1);w.api.setColor(n,0,0,0)}
      else if(t==='segment'||t==='polygon'){w.api.setLineThickness(n,4);w.api.setColor(n,0,0,0); if(t==='polygon')w.api.evalCommand('SetFilling('+n+',0)')} }catch(e){} }
  w.api.setAxesVisible(false,false); w.api.setGridVisible(false);
  return 'drawn:'+w.api.getAllObjectNames().length;
})()`);
console.log('DRAWN', drawn);
await sleep(1200);
const shot=await cmd('Page.captureScreenshot',{format:'png'});
if(shot.result?.data){fs.writeFileSync(path.join(OUT,'20_GGB画板.png'),Buffer.from(shot.result.data,'base64'))}
// 试验保存
const saved = await ev(`(()=>{ const f=document.querySelector('iframe[src="/ggb_host.html"]'); const d=f?.contentWindow?.getBoardData?.(2); return d? JSON.stringify({png: (d.png||'').length, xml:(d.xml||'').length}) : 'null' })()`);
console.log('BOARD_DATA', saved);
console.log('SHOT_SAVED');
ws.close();edge.kill('SIGKILL');process.exit(0);
