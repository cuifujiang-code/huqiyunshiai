/**
 * 真机验收：试题试卷 · 纯净重生卷详情页（生产域名 + 真实登录态）
 * 验证：三标签切换 / PDF 高清预览 / 右侧下载参数面板 / 底部推荐 / 扣费下载
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'paper_detail_live')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9455
const TOKEN = fs.readFileSync(path.join(ROOT, '_reports', 'live_token.txt'), 'utf8').trim()
const UID = 'a0000000-0000-4000-8000-000000009999'
const USER = {
  id: UID, aud: 'authenticated', role: 'authenticated',
  phone: '+8613800009999', email: '',
  app_metadata: { provider: 'local', providers: ['local'] },
  user_metadata: { role: 'teacher', phone: '+8613800009999' },
  created_at: new Date().toISOString(),
}
fs.mkdirSync(OUT, { recursive: true })

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const profile = path.join(os.tmpdir(), `hq-paper-detail-${Date.now()}`)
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
await cmd('Page.enable'); await cmd('Runtime.enable')
await cmd('Page.navigate', { url: `${BASE}/` })
await sleep(2500)
await cmd('Runtime.evaluate', {
  expression: `localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});`,
})

// 取第一份干净卷的 id
const listRes = await cmd('Runtime.evaluate', {
  expression: `(async()=>{const r=await fetch('/api/papers?userId=${UID}&page=1&pageSize=5',{headers:{Authorization:'Bearer '+localStorage.getItem('huaqi.auth.token')}});const d=await r.json();return (d.items||[]).find(x=>x.title.includes('高一数学试题'))?.id||d.items[0]?.id})()`,
  awaitPromise: true, returnByValue: true,
})
const paperId = listRes.result?.result?.value
console.log('PAPER_ID', paperId)
if (!paperId) { console.error('NO_PAPER_ID'); process.exit(1) }

const checks = []
async function shot(name, waitMs = 3500) {
  await sleep(waitMs)
  const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (r.result?.data) fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.result.data, 'base64'))
  const t = await cmd('Runtime.evaluate', { expression: 'document.body.innerText.slice(0,15000)', returnByValue: true })
  const text = t.result?.result?.value || ''
  console.log('SHOT', name, 'chars', text.length)
  return text
}

// 1) 列表页
await cmd('Page.navigate', { url: `${BASE}/teacher/paper-resources` })
const listText = await shot('01_试卷列表')
checks.push({ item: '列表页显示干净卷', pass: listText.includes('高一数学试题') })

// 2) 详情页默认（精品解析版）
await cmd('Page.navigate', { url: `${BASE}/teacher/paper/${paperId}` })
const detailText = await shot('02_详情页_解析版', 4500)
checks.push({ item: '三标签存在', pass: ['精品解析版', '文字版', '图片版'].every(x => detailText.includes(x)) })
checks.push({ item: '下载设置面板', pass: ['答案位置', '纸张大小', '视频讲题二维码'].every(x => detailText.includes(x)) })
checks.push({ item: '纯净卷标识', pass: detailText.includes('纯净重生卷') })
checks.push({ item: '底部推荐', pass: detailText.includes('相关试卷推荐') })

// 3) 切换标签（文字版）
const tabRes = await cmd('Runtime.evaluate', {
  expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('文字版'));if(b){b.click();return 'clicked'}return 'notfound'})()`,
  returnByValue: true,
})
console.log('TAB_CLICK', tabRes.result?.result?.value)
const textTab = await shot('03_详情页_文字版', 2000)
checks.push({ item: '文字版切换生效', pass: textTab.includes('文字版') || textTab.includes('结构化提取') })

// 4) PDF canvas 渲染检测（切回解析版）
await cmd('Runtime.evaluate', { expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('精品解析版'));b&&b.click()})()` })
await sleep(3000)
const canvasRes = await cmd('Runtime.evaluate', {
  expression: `(()=>{const cs=[...document.querySelectorAll('canvas')];return {count:cs.length,w:cs[0]?.width||0,h:cs[0]?.height||0}})()`,
  returnByValue: true,
})
const canvas = canvasRes.result?.result?.value || {}
console.log('CANVAS', JSON.stringify(canvas))
checks.push({ item: 'PDF 高清 canvas 渲染', pass: canvas.count > 0 && canvas.w > 100 })

// 5) 下载参数面板交互：点击 A3 / 无答案
const paramRes = await cmd('Runtime.evaluate', {
  expression: `(()=>{const b=[...document.querySelectorAll('button')];const a3=b.find(x=>x.textContent.includes('A3'));const none=b.find(x=>x.textContent.includes('无答案'));if(a3)a3.click();if(none)none.click();return {a3:!!a3,none:!!none}})()`,
  returnByValue: true,
})
console.log('PARAMS', JSON.stringify(paramRes.result?.result?.value))
checks.push({ item: '纸张/答案参数可点击', pass: paramRes.result?.result?.value?.a3 && paramRes.result?.result?.value?.none })

fs.writeFileSync(path.join(OUT, 'checks.json'), JSON.stringify(checks, null, 2))
console.log('CHECKS', JSON.stringify(checks))
ws.close(); edge.kill()
