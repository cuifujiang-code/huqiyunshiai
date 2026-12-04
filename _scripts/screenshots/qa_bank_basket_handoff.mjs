/** 验收：题库页「试卷筐」→ 智能组卷试题篮跨页贯通 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

const ROOT = process.cwd()
const BASE = 'https://huqiyunshiai.online'
const PORT = 9491
const KEYWORD = '点P是y轴上的一个动点'
const TOKEN = fs.readFileSync(path.join(ROOT, '_reports', 'live_token.txt'), 'utf8').trim()
const UID = 'a0000000-0000-4000-8000-000000009999'
const USER = { id: UID, aud: 'authenticated', role: 'authenticated', phone: '+8613800009999', email: '', app_metadata: { provider: 'local', providers: ['local'] }, user_metadata: { role: 'teacher', phone: '+8613800009999' }, created_at: new Date().toISOString() }
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--window-size=1440,1000', '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), `hq-handoff-${Date.now()}`)}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let ws
for (let i = 0; i < 80; i++) {
  try {
    const arr = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    const page = arr.find((t) => t.type === 'page')
    if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break }
  } catch {}
  await sleep(250)
}
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
let id = 0
const pending = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const cmd = (method, params = {}) => { const n = ++id; return new Promise((r) => { pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) }) }
const ev = async (expression, awaitPromise = false) => (await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })).result?.result?.value

await cmd('Page.enable'); await cmd('Runtime.enable')
await cmd('Page.navigate', { url: `${BASE}/` }); await sleep(2500)
await ev(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});`)
await cmd('Page.navigate', { url: `${BASE}/teacher/question-bank` }); await sleep(3500)
await ev(`(()=>{const e=[...document.querySelectorAll('button,span,div,a')].find(x=>x.children.length===0&&(x.textContent||'').trim()==='公域题库');if(e)e.click();return !!e})()`); await sleep(2200)
await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>/全文搜索|题干/.test(x.placeholder||''))||document.querySelector('input');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,${JSON.stringify(KEYWORD)});i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`); await sleep(300)
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='筛选');if(b)b.click();return !!b})()`); await sleep(4200)
const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/加入试卷筐/.test(x.textContent||''));if(!b)return false;b.click();return true})()`); await sleep(1000)
const bankCount = Number(await ev(`JSON.parse(localStorage.getItem('huqiyunshiai_question_basket')||'[]').length`) || 0)
await cmd('Page.navigate', { url: `${BASE}/teacher/exam-builder` }); await sleep(4000)
const drawerClicked = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('试题篮'));if(!b)return false;b.click();return true})()`); await sleep(1200)
const drawerText = await ev(`document.body.innerText`)
const drawerHasItem = drawerText.includes('去组卷') && drawerText.includes('试题篮 1')
const pass = clicked && bankCount >= 1 && drawerClicked && drawerHasItem
console.log(JSON.stringify({ clicked, bankCount, drawerClicked, drawerHasItem, pass }))
ws.close(); edge.kill('SIGKILL')
process.exit(pass ? 0 : 1)
