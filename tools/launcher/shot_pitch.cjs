const { spawn } = require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const EDGE='C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',PORT=9353;
const f=path.join(process.cwd(),'_reports','pitch_deck','index.html').replace(/\\/g,'/');
const OUT=path.join(process.cwd(),'_reports','ui_shots');
const edge=spawn(EDGE,['--headless=new','--disable-gpu','--no-first-run',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'pitch_'+Date.now())}`,'--window-size=1600,900','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>res(null),25000)})}
(async()=>{
  for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok)break}catch{}await sleep(400)}
  const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json();
  const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
  let id=1;
  await rpc(ws,id++,'Page.navigate',{url:'file:///'+encodeURI(f)});await sleep(2500);
  for(let s=1;s<=8;s++){
    const info=await rpc(ws,id++,'Runtime.evaluate',{expression:`JSON.stringify({cur:document.getElementById('cur').textContent,active:[...document.querySelectorAll('.slide')].findIndex(x=>x.classList.contains('active'))+1,title:document.querySelector('.slide.active h1,.slide.active h2')?.innerText.slice(0,40),imgs:document.querySelectorAll('.slide.active img').length,broken:Array.from(document.querySelectorAll('.slide.active img')).filter(i=>!i.complete||i.naturalWidth===0).length})`,returnByValue:true});
    console.log('SLIDE '+s+': '+(info?.result?.value||'ERR'));
    if(s===1||s===2||s===5||s===8){
      const shot=await rpc(ws,id++,'Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      if(shot?.data)fs.writeFileSync(path.join(OUT,'路演P'+s+'.png'),Buffer.from(shot.data,'base64'));
    }
    if(s<8){await rpc(ws,id++,'Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await rpc(ws,id++,'Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await sleep(900);}
  }
  // 测按钮返回
  await rpc(ws,id++,'Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});await rpc(ws,id++,'Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});await sleep(700);
  const back=await rpc(ws,id++,'Runtime.evaluate',{expression:`document.getElementById('cur').textContent`,returnByValue:true});
  console.log('AFTER LEFT: '+back?.result?.value);
  try{edge.kill()}catch{}process.exit(0);
})().catch(e=>{console.error(e);try{edge.kill()}catch{}process.exit(1)});
