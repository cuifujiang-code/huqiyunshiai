/**
 * 第五阶段 · 真机线上验收截图（真实生产域名 + 真实登录态）
 * - 目标：https://huqiyunshiai.online（生产，非 mock）
 * - 登录：注入后端真实签发的 session token（13800009999 教师账号）
 * - Edge headless via CDP，逐页截图 + 抓取页面文本用于白底白字/裸LaTeX检测
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'ui_shots_live')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9444
const TOKEN = process.env.LIVE_TOKEN || ''
const UID = 'a0000000-0000-4000-8000-000000009999'
const USER = {
  id: UID, aud: 'authenticated', role: 'authenticated',
  phone: '+8613800009999', email: '',
  app_metadata: { provider: 'phone', providers: ['phone'] },
  user_metadata: { role: 'teacher', phone: '+8613800009999' },
  created_at: new Date().toISOString(),
}
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const profile = path.join(os.tmpdir(), `hq-edge-live-${Date.now()}`)
const edge = spawn(edgePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--window-size=1440,1000', '--ignore-certificate-errors',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function cdpTargets() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const arr = await res.json()
      const page = arr.find((t) => t.type === 'page')
      if (page) return page
    } catch {}
    await sleep(250)
  }
  throw new Error('Edge CDP 启动失败')
}
const target = await cdpTargets()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
let msgId = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
}
function cmd(method, params = {}) {
  const id = ++msgId
  return new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
}
await cmd('Page.enable')
await cmd('Runtime.enable')
// 注入真实登录态（先访问域名建立 origin，再写入 localStorage）
await cmd('Page.navigate', { url: `${BASE}/` })
await sleep(2000)
await cmd('Runtime.evaluate', {
  expression: `localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});`,
})

const PAGES = [
  { name: '01_首页_线上', url: '/' },
  { name: '02_教研资源库_线上', url: '/teacher/resources' },
  { name: '03_学情看板_线上', url: '/teacher/analytics' },
  { name: '04_教辅书工坊_线上', url: '/teacher/book-builder' },
  { name: '05_我的空间_线上', url: '/teacher/my-space' },
]
const report = []
for (const p of PAGES) {
  await cmd('Page.navigate', { url: `${BASE}${p.url}` })
  await sleep(3200)
  const shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (shot.result?.data) {
    fs.writeFileSync(path.join(OUT, `${p.name}.png`), Buffer.from(shot.result.data, 'base64'))
    console.log('CAPTURED', p.name)
  } else console.error('FAILED', p.name, JSON.stringify(shot.error || shot.result))
  // 抓取可见文本做静态检测
  const textRes = await cmd('Runtime.evaluate', {
    expression: `document.body.innerText.slice(0,40000)`, returnByValue: true,
  })
  const txt = textRes.result?.result?.value || ''
  const issues = []
  if (/\$[^$\n]{3,}\$/.test(txt)) issues.push('疑似裸LaTeX')
  if (/undefined|NaN|\[object Object\]/.test(txt)) issues.push('疑似渲染异常')
  report.push({ page: p.name, chars: txt.length, issues, head: txt.slice(0, 120).replace(/\n/g, ' | ') })
}
fs.writeFileSync(path.join(OUT, '_report.json'), JSON.stringify(report, null, 2))
console.log('REPORT', JSON.stringify(report, null, 2))
ws.close()
edge.kill()
console.log('OUT_DIR', OUT)
