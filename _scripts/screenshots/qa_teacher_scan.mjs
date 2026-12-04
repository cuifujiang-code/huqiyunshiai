/**
 * QA · 老师端全页面巡检：遍历所有 teacher 路由，捕获 JS 报错 / 接口 500 / 白屏
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'
const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'qa_live')
const BASE = 'https://huqiyunshiai.online'
const CDP = 9450
const TOKEN = process.env.LIVE_TOKEN || ''
const USER = { id: 'a0000000-0000-4000-8000-000000009999', aud: 'authenticated', role: 'authenticated', phone: '+8613800009999', email: '', app_metadata: { provider: 'phone', providers: ['phone'] }, user_metadata: { role: 'teacher', phone: '+8613800009999' }, created_at: new Date().toISOString() }
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })
const PAGES = [
  '/teacher/dashboard', '/teacher/exam', '/teacher/question-bank', '/teacher/analytics',
  '/teacher/student-analytics', '/teacher/task-center', '/teacher/question-library',
  '/teacher/batch-upload', '/teacher/batch-decompose', '/teacher/paper-tools',
  '/teacher/lesson-prep', '/teacher/exam-builder', '/teacher/exam-layout',
  '/teacher/handout-builder', '/teacher/book-builder', '/teacher/textbook-workshop',
  '/teacher/planning', '/teacher/paper-resources', '/teacher/resources', '/teacher/my-space',
  '/teacher/student-progress', '/teacher/classes',
]
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--window-size=1440,1000', '--ignore-certificate-errors', `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${path.join(os.tmpdir(), `hq-qa-${Date.now()}`)}`, 'about:blank',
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
let id = 0; const pending = new Map(); const events = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') events.push({ type: 'js-error', detail: m.params?.exceptionDetails?.text || '' })
  if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') events.push({ type: 'console-error', detail: (m.params.entry.text || '').slice(0, 200) })
}
function cmd(method, params = {}) { const i = ++id; return new Promise(res => { pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) }) }
await cmd('Runtime.enable'); await cmd('Log.enable'); await cmd('Page.enable')
await cmd('Page.navigate', { url: `${BASE}/` }); await sleep(1800)
await cmd('Runtime.evaluate', { expression: `localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});` })
const results = []
for (const p of PAGES) {
  events.length = 0
  await cmd('Page.navigate', { url: `${BASE}${p}` })
  await sleep(2200)
  const r = await cmd('Runtime.evaluate', {
    expression: `(function(){var t=document.body.innerText||'';var root=document.getElementById('root');return JSON.stringify({chars:t.length,hasError:t.includes('出错了')||t.includes('Error')||t.includes('500'),blank:!root||root.children.length===0,head:t.slice(0,90).replace(/\\n/g,' ')})})()`,
    returnByValue: true,
  })
  let d = {}; try { d = JSON.parse(r.result?.result?.value || '{}') } catch {}
  results.push({ page: p, ...d, errors: [...events] })
  console.log('SCAN', p, 'chars=', d.chars, 'blank=', d.blank, 'err=', events.length)
}
fs.writeFileSync(path.join(OUT, '_teacher_scan.json'), JSON.stringify(results, null, 2))
console.log('OUT', path.join(OUT, '_teacher_scan.json'))
ws.close(); edge.kill()
