/** 真机截图：新版试卷详情页（格式切换 + 定制下载 5 学币） */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'
const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'custom_export_ui')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9461
const TOKEN = fs.readFileSync(path.join(ROOT, '_reports', 'live_token.txt'), 'utf8').trim()
const UID = 'a0000000-0000-4000-8000-000000009999'
const USER = { id: UID, aud: 'authenticated', role: 'authenticated', phone: '+8613800009999',
  app_metadata: { provider: 'local', providers: ['local'] },
  user_metadata: { role: 'teacher', phone: '+8613800009999' }, created_at: new Date().toISOString() }
fs.mkdirSync(OUT, { recursive: true })
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1500,1050',
  '--ignore-certificate-errors', `--remote-debugging-port=${CDP_PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), 'hq-custom-ui-' + Date.now())}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let target
for (let i = 0; i < 80; i++) {
  try { const a = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json(); target = a.find(t => t.type === 'page'); if (target) break } catch {}
  await sleep(250)
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
let id = 0; const pending = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const cmd = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
await cmd('Page.enable'); await cmd('Runtime.enable')
await cmd('Page.navigate', { url: BASE + '/' }); await sleep(2000)
await cmd('Runtime.evaluate', { expression: `localStorage.setItem('huaqi.auth.token',${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(USER))});` })
const r = await cmd('Runtime.evaluate', { expression: `(async()=>{const q=await fetch('/api/papers?userId=${UID}&page=1&pageSize=3',{headers:{Authorization:'Bearer '+localStorage.getItem('huaqi.auth.token')}});const d=await q.json();return d.items[0].id})()`, awaitPromise: true, returnByValue: true })
const paperId = r.result?.result?.value
console.log('PAPER_ID', paperId)
await cmd('Page.navigate', { url: `${BASE}/teacher/paper/${paperId}` })
await sleep(7000)
await cmd('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1050, deviceScaleFactor: 1, mobile: false })
const shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
fs.writeFileSync(path.join(OUT, 'detail_ui.png'), Buffer.from(shot.result.data, 'base64'))
const txt = await cmd('Runtime.evaluate', { expression: `document.body.innerText.slice(0,1500)`, returnByValue: true })
console.log('UI_TEXT', txt.result?.result?.value?.slice(0, 400).replace(/\n/g, ' | '))
console.log('HAS_FORMAT', /Word（可编辑）/.test(txt.result?.result?.value || ''))
console.log('HAS_CHARGE', /定制下载（5 学币）/.test(txt.result?.result?.value || ''))
ws.close(); edge.kill()
console.log('SHOT', path.join(OUT, 'detail_ui.png'))
