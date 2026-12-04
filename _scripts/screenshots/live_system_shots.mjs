/** 底层活物化验收截图：教师端全局铃铛 / 学生端铃铛 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const BASE = 'https://huqiyunshiai.online'
const PORT = 9979
const OUT = path.join(ROOT, '_reports/走查')
const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').trim()
const T = {
  teacher: rd('_temp/teacher_final_token.txt'),
  student: rd('_temp/stu_final_token.txt'),
}
const edge = spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1440,1100',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), 'hq-live-' + Date.now())}`, 'about:blank',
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
if (!page) throw new Error('CDP 未启动')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => { ws.onopen = r })
let id = 0
const pend = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
}
const cmd = (method, params = {}) => new Promise((r) => {
  const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params }))
})
const ev = async (expr) => (await cmd('Runtime.evaluate', {
  expression: expr, returnByValue: true, awaitPromise: true,
})).result?.result?.value
await cmd('Page.enable'); await cmd('Runtime.enable')

async function go(role, route, wait = 4000) {
  await cmd('Page.navigate', { url: BASE + '/' })
  await sleep(700)
  await ev(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(T[role])});`)
  await cmd('Page.navigate', { url: BASE + route })
  await sleep(wait)
}
// 教师首页：打开铃铛
await go('teacher', '/teacher/dashboard', 5000)
const clicked = await ev(`(() => {
  const b = document.querySelector('button[aria-label="通知"]');
  if (!b) return 'NO_BELL';
  b.click(); return 'CLICKED';
})()`)
console.log('TEACHER_BELL', clicked)
await sleep(1200)
const bellText = await ev(`document.body.innerText.includes('家长提交补救微卷审核申请')`)
console.log('TEACHER_NOTICE_VISIBLE', bellText)
const r1 = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
if (r1.result?.data) fs.writeFileSync(path.join(OUT, '52_教师端_全局通知铃铛.png'), Buffer.from(r1.result.data, 'base64'))

// 学生作业页：打开铃铛
await go('student', '/student/assignments', 4500)
const clicked2 = await ev(`(() => {
  const b = document.querySelector('button[aria-label="通知"]');
  if (!b) return 'NO_BELL';
  b.click(); return 'CLICKED';
})()`)
console.log('STUDENT_BELL', clicked2)
await sleep(1000)
const r2 = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
if (r2.result?.data) fs.writeFileSync(path.join(OUT, '53_学生端_作业通知铃铛.png'), Buffer.from(r2.result.data, 'base64'))

ws.close()
edge.kill('SIGTERM')
console.log('DONE')
