/** QA · 学生端全页面巡检 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'
const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'qa_live')
const BASE = 'https://huqiyunshiai.online'
const CDP = 9470
const TOKEN = process.env.LIVE_TOKEN || ''
const USER = { id: 'd0000001-0001-4001-8001-000000000001', aud: 'authenticated', role: 'authenticated', phone: '+8613800000001', email: '', app_metadata: { provider: 'phone', providers: ['phone'] }, user_metadata: { role: 'student', phone: '+8613800000001' }, created_at: new Date().toISOString() }
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })
const PAGES = [
  '/student/dashboard', '/student/diagnosis', '/student/planning', '/student/photo-search',
  '/student/my-textbooks', '/student/classes', '/student/paper-resources', '/student/resources',
  '/student/exam-review', '/student/paper-analysis', '/student/parent-bind',
]
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1440,1000',
  '--ignore-certificate-errors', `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${path.join(os.tmpdir(), `hq-qastu-${Date.now()}`)}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function target() {
  for (let i = 0; i < 80; i++) {
    try { const a = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json(); const p = a.find(t => t.type === 'page'); if (p) return p } catch {}
    await sleep(250)
  }
  throw new Error('CDP failed')
}
const t = await target()
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0; const pending = new Map(); const events = []; const netFails = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') events.push('js-error: ' + (m.params?.exceptionDetails?.text || ''))
  if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') events.push('console-error: ' + (m.params.entry.text || '').slice(0, 160))
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) netFails.push(m.params.response.status + ' ' + m.params.response.url)
}
const cmd = (method, params = {}) => { const i = ++id; return new Promise(res => { pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) }) }
await cmd('Runtime.enable'); await cmd('Log.enable'); await cmd('Network.enable'); await cmd('Page.enable')
await cmd('Page.navigate', { url: `${BASE}/` }); await sleep(1500)
await cmd('Runtime.evaluate', { expression: `localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});` })
const results = []
for (const p of PAGES) {
  events.length = 0; netFails.length = 0
  await cmd('Page.navigate', { url: `${BASE}${p}` })
  await sleep(4500)
  const r = await cmd('Runtime.evaluate', {
    expression: `(function(){var t=document.body.innerText||'';var root=document.getElementById('root');return JSON.stringify({chars:t.length,blank:!root||root.children.length===0,head:t.slice(0,80).replace(/\\n/g,' '),rawLatex:/\\$[^$\\n]{3,}\\$/.test(t)})})()`,
    returnByValue: true,
  })
  let d = {}; try { d = JSON.parse(r.result?.result?.value || '{}') } catch {}
  results.push({ page: p, ...d, errors: [...events], netFails: [...new Set(netFails)] })
  console.log('SCAN', p, 'chars=', d.chars, 'blank=', d.blank, 'err=', events.length, 'net=', netFails.length)
}
fs.writeFileSync(path.join(OUT, '_student_scan.json'), JSON.stringify(results, null, 2))
console.log('OUT', path.join(OUT, '_student_scan.json'))
ws.close(); edge.kill()
