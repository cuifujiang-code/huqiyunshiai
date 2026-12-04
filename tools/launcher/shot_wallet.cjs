const { spawn } = require('node:child_process')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const EDGE = 'C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', PORT = 9355
const BASE = 'https://huqiyunshiai.online'
const OUT = path.join(process.cwd(), '_reports', 'ui_shots')
const edge = spawn(EDGE, ['--headless=new','--disable-gpu','--no-first-run',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'walletshot_'+Date.now())}`,'--window-size=1600,1000','about:blank'], { stdio:'ignore' })
const sleep = ms => new Promise(r => setTimeout(r, ms))
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>res(null),30000)})}
(async()=>{
  for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok)break}catch{}await sleep(400)}
  const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json()
  const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r)
  let id=1
  await rpc(ws,id++,'Page.navigate',{url:BASE+'/'}); await sleep(2200)
  await rpc(ws,id++,'Runtime.evaluate',{expression:`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(process.env.WTOKEN)}); localStorage.setItem('huaqi.auth.user', ${JSON.stringify(process.env.WUSER)}); 'OK'`,returnByValue:true})
  for (const [name, url] of [['钱包中心','/wallet-center'],['教师工作台','/teacher/dashboard']]) {
    await rpc(ws,id++,'Page.navigate',{url:BASE+url}); await sleep(4500)
    const r=await rpc(ws,id++,'Runtime.evaluate',{expression:`JSON.stringify({url:location.pathname,text:document.body.innerText.slice(0,700),badge:Array.from(document.querySelectorAll('button')).map(b=>b.innerText).filter(x=>x.includes('积分')).slice(0,3)})`,returnByValue:true})
    console.log('\n=== '+name+' ===\n'+(r?.result?.value||'ERR'))
    const s=await rpc(ws,id++,'Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
    if(s?.data) fs.writeFileSync(path.join(OUT,'线上_'+name+'.png'),Buffer.from(s.data,'base64'))
  }
  try{edge.kill()}catch{} process.exit(0)
})().catch(e=>{console.error(e);try{edge.kill()}catch{}process.exit(1)})
