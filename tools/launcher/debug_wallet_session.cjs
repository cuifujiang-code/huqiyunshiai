const { spawn } = require('node:child_process')
const os=require('node:os'),path=require('node:path')
const EDGE='C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',PORT=9356
const edge=spawn(EDGE,['--headless=new','--disable-gpu','--no-first-run',`--remote-debugging-port=${PORT}`,`--user-data-dir=${path.join(os.tmpdir(),'wdbg_'+Date.now())}`,'--window-size=1400,900','about:blank'],{stdio:'ignore'})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>res(null),25000)})}
(async()=>{
 for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok)break}catch{}await sleep(400)}
 const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json()
 const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=1
 await rpc(ws,id++,'Page.navigate',{url:'https://huqiyunshiai.online/'});await sleep(2500)
 await rpc(ws,id++,'Runtime.evaluate',{expression:`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(process.env.WTOKEN)});'OK'`,returnByValue:true})
 await rpc(ws,id++,'Page.navigate',{url:'https://huqiyunshiai.online/wallet-center'});await sleep(4500)
 const r=await rpc(ws,id++,'Runtime.evaluate',{expression:`JSON.stringify({tok:localStorage.getItem('huaqi.auth.token')?.slice(0,25),body:document.body.innerText.slice(0,200)})`,returnByValue:true})
 console.log('STATE',r?.result?.value)
 const s=await rpc(ws,id++,'Runtime.evaluate',{expression:`fetch('/api/auth/session',{headers:{Authorization:'Bearer '+localStorage.getItem('huaqi.auth.token')}}).then(r=>r.text()).then(t=>t.slice(0,300))`,returnByValue:true,awaitPromise:true})
 console.log('SESSION',s?.result?.value)
 try{edge.kill()}catch{}process.exit(0)
})().catch(e=>{console.error(e);process.exit(1)})
