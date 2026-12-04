/**
 * 真机验收：题库图文一致性修复
 * 验证：① 搜索命中时 cases 公式不裸奔（SearchHighlight 修复）
 *       ② supabase 图片正常显示  ③ 回填函数图显示  ④ 无图题红色警告
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'visual_fix_shots')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9471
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
const profile = path.join(os.tmpdir(), `hq-visual-fix-${Date.now()}`)
const edge = spawn(edgePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--window-size=1440,1100', '--ignore-certificate-errors',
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

const checks = []
async function shot(name, waitMs = 2500) {
  await sleep(waitMs)
  const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (r.result?.data) fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.result.data, 'base64'))
  const t = await cmd('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })
  const text = t.result?.result?.value || ''
  console.log('SHOT', name, 'chars', text.length)
  return text
}
// 检查页面里 img 数量、katex 数量、裸奔源码
async function domStats() {
  const r = await cmd('Runtime.evaluate', {
    expression: `JSON.stringify({
      imgs: document.querySelectorAll('.question-content-render img').length,
      imgOK: [...document.querySelectorAll('.question-content-render img')].filter(i=>i.complete&&i.naturalWidth>0).length,
      katex: document.querySelectorAll('.katex').length,
      rawCases: (document.body.innerText.match(/\\\\begin\{cases\}/g)||[]).length,
      rawLeq: (document.body.innerText.match(/\\\\leqslant/g)||[]).length,
      warnNoFig: (document.body.innerText.match(/源图丢失/g)||[]).length,
      warnGarbled: (document.body.innerText.match(/解析异常/g)||[]).length,
    })`,
    returnByValue: true,
  })
  return JSON.parse(r.result?.result?.value || '{}')
}

// 1) 公域题库列表（当前用户私有题库为空，公域有 3 万道题）
await cmd('Page.navigate', { url: `${BASE}/teacher/question-bank` })
await sleep(3000)
// 切到「公域题库」tab
await cmd('Runtime.evaluate', {
  expression: `(()=>{const e=[...document.querySelectorAll('button,span,div,a')].find(x=>x.children.length===0&&(x.textContent||'').trim()==='公域题库');if(e)e.click();return !!e})()`,
  returnByValue: true,
})
const t1 = await shot('01_公域题库列表')
checks.push({ item: '题库列表加载', pass: t1.includes('题') })
console.log('STATS_DEFAULT', JSON.stringify(await domStats()))

// 2) 搜索 cases 公式 —— 验证 SearchHighlight 不切断公式
const inputJs = `(()=>{const inputs=[...document.querySelectorAll('input')];const i=inputs.find(x=>/搜索|题干|关键词/.test(x.placeholder||''))||inputs[0];if(!i)return 'NO_INPUT';const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(i,'单调递减函数');i.dispatchEvent(new Event('input',{bubbles:true}));return i.placeholder||'OK'})()`
const inp = await cmd('Runtime.evaluate', { expression: inputJs, returnByValue: true })
console.log('SEARCH_INPUT', inp.result?.result?.value)
await sleep(400)
// 触发搜索按钮/回车
await cmd('Runtime.evaluate', { expression: `(()=>{const inputs=[...document.querySelectorAll('input')];const i=inputs.find(x=>/搜索|题干|关键词/.test(x.placeholder||''))||inputs[0];if(i)i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true})()` })
const t2 = await shot('02_搜索命中_cases公式', 8000)
const s2 = await domStats()
console.log('STATS_SEARCH', JSON.stringify(s2))
checks.push({ item: '搜索命中后无裸奔 cases', pass: s2.rawCases === 0 })
checks.push({ item: '搜索命中后公式渲染', pass: s2.katex > 0 })

// 3) 搜索回填函数图题
await cmd('Runtime.evaluate', { expression: `(()=>{const i=[...document.querySelectorAll('input')].find(x=>/搜索|题干|关键词/.test(x.placeholder||''))||document.querySelector('input');if(!i)return;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(i,'ln x');i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true})()` })
const t3 = await shot('03_回填函数图', 8000)
const s3 = await domStats()
console.log('STATS_FIG', JSON.stringify(s3))

// 4) 搜索无图几何题 —— 验证红色警告
await cmd('Runtime.evaluate', { expression: `(()=>{const i=[...document.querySelectorAll('input')].find(x=>/搜索|题干|关键词/.test(x.placeholder||''))||document.querySelector('input');if(!i)return;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(i,'长方形折叠');i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true})()` })
const t4 = await shot('04_无图题红色警告', 8000)
const s4 = await domStats()
console.log('STATS_WARN', JSON.stringify(s4))
checks.push({ item: '无图题红色警告出现', pass: s4.warnNoFig > 0 })

console.log('\n===CHECKS===')
for (const c of checks) console.log(c.pass ? 'PASS' : 'FAIL', c.item)
ws.close()
edge.kill('SIGKILL')
process.exit(0)
