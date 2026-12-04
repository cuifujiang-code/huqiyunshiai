/**
 * 终极彩排验收截图
 *  1. 家长端「学情详情」Tab — 复用 StudentProfileView（雷达/错题/规划甘特）
 *  2. 家长端「学涯路线图」Tab — 真实 OCR 诊断触发的红灯节点
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const BASE = 'https://huqiyunshiai.online'
const PORT = 9961
const OUT = path.join(ROOT, '_reports/走查')
const TOKEN = fs.readFileSync(path.join(ROOT, '_temp/parent_token.txt'), 'utf8').trim()

const edge = spawn('C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1440,1500',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), 'hq-final-' + Date.now())}`, 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let page
for (let i = 0; i < 80; i += 1) {
  try {
    const a = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    page = a.find((t) => t.type === 'page')
    if (page) break
  } catch { /* retry */ }
  await sleep(250)
}
if (!page) throw new Error('Edge CDP 未启动')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => { ws.onopen = r })
let id = 0
const pend = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
}
const cmd = (method, params = {}) => new Promise((r) => {
  const i = ++id
  pend.set(i, r)
  ws.send(JSON.stringify({ id: i, method, params }))
})
const ev = async (expr) => (await cmd('Runtime.evaluate', {
  expression: expr, returnByValue: true, awaitPromise: true,
})).result.result.value

await cmd('Page.enable')
await cmd('Runtime.enable')
await cmd('Page.navigate', { url: BASE + '/' })
await sleep(1500)
await ev(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});`)

await cmd('Page.navigate', { url: BASE + '/parent/roadmap' })
await sleep(6000)

// 多孩子时切到「李小明」（真实诊断对象）
const switched = await ev(`(() => {
  const sels = [...document.querySelectorAll('select')];
  const sel = sels.find(s => [...s.options].some(o => o.text.includes('李小明')));
  if (!sel) return false;
  const idx = [...sel.options].findIndex(o => o.text.includes('李小明'));
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, String(idx));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`)
console.log('SWITCHED_CHILD', switched)
await sleep(2500)

// 切到「学情详情」Tab
const clicked = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '学情详情');
  if (!b) return false;
  b.click(); return true;
})()`)
console.log('DETAIL_TAB_CLICKED', clicked)
await sleep(5000)
console.log('DETAIL_TEXT', (await ev(`document.body.innerText.slice(0, 220).replace(/\\n/g,' | ')`)))

const shot1 = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
if (shot1.result?.data) fs.writeFileSync(path.join(OUT, '46_家长端_学情详情复用.png'), Buffer.from(shot1.result.data, 'base64'))

// 回到路线图，截真实诊断红灯
await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '学涯路线图');
  if (b) b.click();
})()`)
await sleep(3000)
console.log('RED_COUNT', await ev(`(document.body.innerText.match(/需关注/g)||[]).length`))
const shot2 = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
if (shot2.result?.data) fs.writeFileSync(path.join(OUT, '47_家长端_真实诊断红灯.png'), Buffer.from(shot2.result.data, 'base64'))

console.log('SHOTS_SAVED')
ws.close()
edge.kill('SIGKILL')
process.exit(0)
