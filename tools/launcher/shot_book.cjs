const { spawn } = require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const EDGE='C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',PORT=9352;
const f=path.join(process.cwd(),'_reports','golden','02_黄金辅导书.html').replace(/\\/g,'/');
const edge=spawn(EDGE,['--headless=new','--disable-gpu','--no-first-run',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'egb_'+Date.now())}`,'--window-size=1440,1000','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>res(null),30000)})}
(async()=>{for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok)break}catch{}await sleep(400)}
const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json();const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
await rpc(ws,1,'Page.navigate',{url:'file:///'+encodeURI(f)});await sleep(8000);
const r=await rpc(ws,2,'Runtime.evaluate',{expression:'JSON.stringify({text:document.body.innerText.slice(0,400),imgs:document.querySelectorAll("img").length,math:document.querySelectorAll("math").length,katexErr:document.querySelectorAll(".katex-error").length,brokenImg:Array.from(document.images).filter(i=>!i.complete||i.naturalWidth===0).length})',returnByValue:true});
console.log(r?.result?.value||'ERR');
const s=await rpc(ws,3,'Page.captureScreenshot',{format:'png',captureBeyondViewport:false});if(s?.data)fs.writeFileSync(path.join(process.cwd(),'_reports','ui_shots','黄金_辅导书.png'),Buffer.from(s.data,'base64'));
try{edge.kill()}catch{}process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
