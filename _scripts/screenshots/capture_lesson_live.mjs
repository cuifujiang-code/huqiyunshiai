/**
 * 智能备课 · 真机线上生成验收
 * - 注入真实登录态 → 打开 /teacher/lesson-prep → 点击「AI 补充题目」→ 等生成 → 截图
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'
const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'ui_shots_live')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9445
const TOKEN = process.env.LIVE_TOKEN || ''
const USER = {
  id: 'a0000000-0000-4000-8000-000000009999', aud: 'authenticated', role: 'authenticated',
  phone: '+8613800009999', email: '',
  app_metadata: { provider: 'phone', providers: ['phone'] },
  user_metadata: { role: 'teacher', phone: '+8613800009999' }, created_at: new Date().toISOString(),
}
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const profile = path.join(os.tmpdir(), `hq-edge-lesson-${Date.now()}`)
const edge = spawn(edgePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--window-size=1440,1000', '--ignore-certificate-errors',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function cdpTargets() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`); const a = await r.json(); const p = a.find(t => t.type === 'page'); if (p) return p } catch {}
    await sleep(250)
  }
  throw new Error('CDP failed')
}
const target = await cdpTargets()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0; const pending = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
function cmd(method, params = {}) { const i = ++id; return new Promise(res => { pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) }) }
await cmd('Page.enable'); await cmd('Runtime.enable')
await cmd('Page.navigate', { url: `${BASE}/` }); await sleep(1800)
await cmd('Runtime.evaluate', { expression: `localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});` })
await cmd('Page.navigate', { url: `${BASE}/teacher/lesson-prep` }); await sleep(3200)

// 初始态截图
let shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
if (shot.result?.data) { fs.writeFileSync(path.join(OUT, '06_智能备课_初始_线上.png'), Buffer.from(shot.result.data, 'base64')); console.log('CAPTURED initial') }

// 定位并点击 AI 补充题目按钮
const clickRes = await cmd('Runtime.evaluate', {
  expression: `(function(){var bs=[...document.querySelectorAll('button')];var b=bs.find(x=>x.textContent.includes('AI 补充题目'));if(!b)return 'NOT_FOUND';b.click();return 'CLICKED:'+b.textContent.trim()})()`,
  returnByValue: true,
})
console.log('CLICK', clickRes.result?.result?.value)
// 等待生成（最多 60s，轮询按钮恢复 + 消息出现）
let done = false
for (let i = 0; i < 30; i++) {
  await sleep(2000)
  const state = await cmd('Runtime.evaluate', {
    expression: `(function(){var t=document.body.innerText;var gen=t.includes('生成中');var msg=t.includes('AI 已生成')||t.includes('生成失败')||t.includes('失败');return JSON.stringify({gen:gen,msg:msg})})()`,
    returnByValue: true,
  })
  let s = {}; try { s = JSON.parse(state.result?.result?.value || '{}') } catch {}
  if (!s.gen && i >= 2) { done = true; console.log('GEN_DONE at', (i + 1) * 2, 's'); break }
}
// 结果态截图
await sleep(800)
shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
if (shot.result?.data) { fs.writeFileSync(path.join(OUT, '07_智能备课_生成后_线上.png'), Buffer.from(shot.result.data, 'base64')); console.log('CAPTURED after') }
// 抓取结果文本检测
const txtRes = await cmd('Runtime.evaluate', { expression: `document.body.innerText.slice(0,20000)`, returnByValue: true })
const txt = txtRes.result?.result?.value || ''
const issues = []
if (/\$[^$\n]{3,}\$/.test(txt)) issues.push('疑似裸LaTeX')
console.log('LESSON_TEXT_HEAD', txt.slice(0, 300).replace(/\n/g, ' | '))
console.log('ISSUES', JSON.stringify(issues))
ws.close(); edge.kill()
console.log('OUT_DIR', OUT)
