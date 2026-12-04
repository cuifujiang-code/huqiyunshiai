/**
 * 全站核心路由体检：首屏可见耗时 / DOMContentLoaded / 白屏 / 控制台错误
 * 用 Edge CDP，无需 puppeteer 依赖。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const BASE = 'https://huqiyunshiai.online'
const PORT = 9973
const OUT = path.join(ROOT, '_reports/route_health.json')
const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').trim()

const TOKENS = {
  teacher: rd('_temp/teacher_final_token.txt'),
  student: rd('_temp/stu_final_token.txt'),
  parent: rd('_temp/parent_token.txt'),
}

const ROUTES = [
  ['teacher', '/teacher/handouts', '我的讲义'],
  ['teacher', '/teacher/my-resources', '我的资源'],
  ['teacher', '/teacher/handout-studio?id=', '教辅工作台'],
  ['teacher', '/teacher/tasks', '老师待办'],
  ['teacher', '/teacher/student-detail/d0000001-0001-4001-8001-000000000001', '学生详情'],
  ['teacher', '/teacher/analytics', '学情看板'],
  ['student', '/student/dashboard', '学生首页'],
  ['student', '/student/assignments', '我的作业'],
  ['student', '/student/my-plan', '我的规划'],
  ['student', '/student/profile', '我的档案'],
  ['parent', '/parent/roadmap', '家长路线图'],
]

const edge = spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1440,900',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), 'hq-health-' + Date.now())}`, 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let page
for (let i = 0; i < 80; i += 1) {
  try {
    const a = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    page = a.find((t) => t.type === 'page')
    if (page) break
  } catch { /* retry */ }
  await sleep(200)
}
if (!page) throw new Error('Edge CDP 未启动')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => { ws.onopen = r })
let id = 0
const pend = new Map()
let consoleErrors = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
  if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') {
    consoleErrors.push(String(m.params.entry.text || '').slice(0, 200))
  }
}
const cmd = (method, params = {}) => new Promise((r) => {
  const i = ++id
  pend.set(i, r)
  ws.send(JSON.stringify({ id: i, method, params }))
})
const ev = async (expr) => (await cmd('Runtime.evaluate', {
  expression: expr, returnByValue: true, awaitPromise: true,
})).result?.result?.value

await cmd('Page.enable')
await cmd('Runtime.enable')
await cmd('Log.enable')

const results = []
let lastRole = ''
for (const [role, route, label] of ROUTES) {
  consoleErrors = []
  // 身份注入：每次先回首页写 localStorage，避免跨路由串身份
  await cmd('Page.navigate', { url: BASE + '/' })
  await sleep(900)
  await ev(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKENS[role])});`)
  lastRole = role

  const t0 = Date.now()
  await cmd('Page.navigate', { url: BASE + route })
  let visibleMs = -1
  for (let i = 0; i < 120; i += 1) {
    await sleep(100)
    const len = await ev(`document.body ? document.body.innerText.trim().length : 0`)
    if (Number(len) > 120) { visibleMs = Date.now() - t0; break }
  }
  const perf = await ev(`(() => {
    const n = performance.getEntriesByType('navigation')[0];
    return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : { dcl: -1, load: -1 };
  })()`) || {}
  const title = await ev(`document.title`) || ''
  const hasSpinner = await ev(`!!document.querySelector('.animate-spin')`)
  results.push({
    role, route, label, visibleMs, dclMs: perf.dcl, loadMs: perf.load,
    title, hasSpinner, consoleErrors: [...new Set(consoleErrors)].slice(0, 3),
  })
  console.log(`${label.padEnd(10)} ${String(visibleMs).padStart(5)}ms  DCL ${String(perf.dcl).padStart(5)}ms  spinner=${hasSpinner ? 'Y' : 'N'}  err=${consoleErrors.length}`)
}

fs.writeFileSync(OUT, JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2))
console.log('\n报告:', OUT)
console.log('身份样例:', lastRole, 'token长度', TOKENS[lastRole]?.length)
ws.close()
edge.kill()
