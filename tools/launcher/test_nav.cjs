const { spawn } = require('node:child_process');
const os=require('node:os'),path=require('node:path');
const EDGE='C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',PORT=9354;
const f=path.join(process.cwd(),'_reports','pitch_deck','index.html').replace(/\\/g,'/');
const edge=spawn(EDGE,['--headless=new','--disable-gpu','--no-first-run',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'nav_'+Date.now())}`,'--window-size=1600,900','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>res(null),20000)})}
const cur=(ws,id)=>rpc(ws,id,'Runtime.evaluate',{expression:`document.getElementById('cur').textContent`,returnByValue:true}).then(r=>r?.result?.value);
(async()=>{
  for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok)break}catch{}await sleep(400)}
  const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json();
  const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=1;
  await rpc(ws,id++,'Page.navigate',{url:'file:///'+encodeURI(f)});await sleep(2000);
  const key=async(k,code,vk)=>{await rpc(ws,id++,'Input.dispatchKeyEvent',{type:'keyDown',key:k,code,windowsVirtualKeyCode:vk});await sleep(60);await rpc(ws,id++,'Input.dispatchKeyEvent',{type:'keyUp',key:k,code,windowsVirtualKeyCode:vk});await sleep(700)};
  console.log('start',await cur(ws,id++));
  await key('ArrowRight','ArrowRight',39);console.log('after →',await cur(ws,id++));
  await key('ArrowLeft','ArrowLeft',37);console.log('after ←',await cur(ws,id++));
  await rpc(ws,id++,'Runtime.evaluate',{expression:`document.getElementById('next').click()`});await sleep(700);console.log('after btn-next',await cur(ws,id++));
  await rpc(ws,id++,'Runtime.evaluate',{expression:`document.getElementById('prev').click()`});await sleep(700);console.log('after btn-prev',await cur(ws,id++));
  await key('End','End',35);console.log('after End',await cur(ws,id++));
  await sleep(500);await key('ArrowLeft','ArrowLeft',37);console.log('after ← from end',await cur(ws,id++));
  try{edge.kill()}catch{}process.exit(0);
})().catch(e=>{console.error(e);try{edge.kill()}catch{}process.exit(1)});
