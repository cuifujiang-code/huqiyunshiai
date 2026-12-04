/** 终极缝合验收截图：教师错题布置 / 我的资源 / 家长全维度建档 / 学生题库 3 练 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const BASE = 'https://huqiyunshiai.online'
const PORT = 9977
const OUT = path.join(ROOT, '_reports/走查')
const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').trim()
const T = {
  teacher: rd('_temp/teacher_final_token.txt'),
  student: rd('_temp/stu_final_token.txt'),
  parent: rd('_temp/parent_token.txt'),
}

const edge = spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1440,1200',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), 'hq-ultimate-' + Date.now())}`, 'about:blank',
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

async function go(role, route, wait = 3500) {
  await cmd('Page.navigate', { url: BASE + '/' })
  await sleep(800)
  await ev(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(T[role])});`)
  await cmd('Page.navigate', { url: BASE + route })
  await sleep(wait)
}
async function shot(name, beyond = true) {
  const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: beyond })
  if (r.result?.data) {
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'))
    console.log('SHOT', name)
  }
}

// 1) 老师学情详情：勾选两道错题，露出「生成针对性作业」
await go('teacher', '/teacher/student-detail/d0000001-0001-4001-8001-000000000001', 5000)
const checked = await ev(`(() => {
  const boxes = [...document.querySelectorAll('input[type=checkbox]')].slice(0, 2);
  boxes.forEach(b => b.click());
  return boxes.length;
})()`)
console.log('CHECKED', checked)
await sleep(600)
await ev(`(() => {
  const h = [...document.querySelectorAll('h2')].find(x => x.textContent.includes('最近错题明细'));
  if (h) h.scrollIntoView({ block: 'start' });
})()`)
await sleep(500)
await shot('48_教师端_错题勾选生成作业.png')

// 2) 我的资源
await go('teacher', '/teacher/my-resources', 3000)
await shot('49_教师端_我的资源.png')

// 3) 家长建档：若有「重新建档」先点开
await go('parent', '/parent/roadmap', 4000)
await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '重新建档');
  if (b) b.click();
})()`)
await sleep(1200)
console.log('FORM_FIELDS', await ev(`document.body.innerText.includes('选科意向') && document.body.innerText.includes('学习动力')`))
await shot('50_家长端_全维度建档.png')

// 4) 学生题库 3 练：切错题 Tab → 点「同题 3 练」
await go('student', '/student/photo-search', 4000)
const tabClicked = await ev(`(() => {
  const b = [...document.querySelectorAll('button, [role=tab]')].find(x => /错题本/.test(x.textContent || ''));
  if (!b) return false; b.click(); return true;
})()`)
console.log('MISTAKE_TAB', tabClicked)
await sleep(2500)
const practiceClicked = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes('同题 3 练'));
  if (!b) return false; b.click(); return true;
})()`)
console.log('PRACTICE_CLICKED', practiceClicked)
await sleep(4000)
console.log('PANEL_TEXT', (await ev(`document.body.innerText.includes('同知识点 3 题即时练')`)))
await ev(`document.querySelectorAll('[class*=backdrop-blur]').forEach(e => e.style.backdropFilter = 'none')`)
await sleep(300)
await shot('51_学生端_题库3练.png', false)

ws.close(); edge.kill('SIGKILL'); process.exit(0)
