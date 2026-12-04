const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EDGE = 'C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9351;
const files = [['index.html','护航台'],['01_黄金组卷.html','组卷'],['03_黄金学情报告.html','报告']];
const base = path.join(process.cwd(), '_reports', 'golden').replace(/\\/g,'/');
const OUT = path.join(process.cwd(), '_reports', 'ui_shots');
const udd = path.join(os.tmpdir(), 'edge_golden_' + Date.now());
const edge = spawn(EDGE,['--headless=new','--disable-gpu','--no-first-run',`--remote-debugging-port=${PORT}`,`--user-data-dir=${udd}`,'--window-size=1440,1000','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>{ws.removeEventListener('message',h);res(null)},25000)})}
(async()=>{
  for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);if(r.ok)break}catch{}await sleep(400)}
  for(let i=0;i<files.length;i++){
    const [f,name]=files[i];
    const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json();
    const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
    let id=1;
    await rpc(ws,id++,'Page.navigate',{url:'file:///'+base+'/'+encodeURIComponent(f)});
    await sleep(3000);
    const res=await rpc(ws,id++,'Runtime.evaluate',{expression:'document.body.innerText.slice(0,450)',returnByValue:true});
    console.log('\n=== '+name+' ===\n'+(res?.result?.value||'ERR'));
    const shot=await rpc(ws,id++,'Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    if(shot?.data)fs.writeFileSync(path.join(OUT,'黄金_'+name+'.png'),Buffer.from(shot.data,'base64'));
    ws.close();
  }
  try{edge.kill()}catch{}process.exit(0);
})().catch(e=>{console.error(e);try{edge.kill()}catch{}process.exit(1)});
