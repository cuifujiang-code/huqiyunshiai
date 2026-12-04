/**
 * 题库净化战报：5 道随机题真机截图（生产域名 + 真实登录态）
 * 数据源：_reports/qa_final_report_data.json（只读 SQL 随机抽取的公域干净题）
 * 校验：每题必须在题库 API 第 1 页命中目标 ID，卡片内 KaTeX 公式与图片均真实渲染。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'qa_purify_shots_bank')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9479
const TOKEN = fs.readFileSync(path.join(ROOT, '_reports', 'live_token.txt'), 'utf8').trim()
const UID = 'a0000000-0000-4000-8000-000000009999'
const USER = {
  id: UID, aud: 'authenticated', role: 'authenticated',
  phone: '+8613800009999', email: '',
  app_metadata: { provider: 'local', providers: ['local'] },
  user_metadata: { role: 'teacher', phone: '+8613800009999' },
  created_at: new Date().toISOString(),
}
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, '_reports', 'qa_final_report_data.json'), 'utf8'))
fs.mkdirSync(OUT, { recursive: true })

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const profile = path.join(os.tmpdir(), `hq-qa-purify-${Date.now()}`)
const edge = spawn(edgePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--window-size=1440,1100', '--ignore-certificate-errors',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function cdpTargets() {
  for (let i = 0; i < 80; i++) {
    try {
      const arr = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()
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
async function evaluate(expression, awaitPromise = false) {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
  return r.result?.result?.value
}

await cmd('Page.enable'); await cmd('Runtime.enable')
await cmd('Page.navigate', { url: `${BASE}/` })
await sleep(2500)
await evaluate(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});`)

await cmd('Page.navigate', { url: `${BASE}/teacher/question-bank` })
await sleep(3500)
await evaluate(`(()=>{const e=[...document.querySelectorAll('button,span,div,a')].find(x=>x.children.length===0&&(x.textContent||'').trim()==='公域题库');if(e)e.click();return !!e})()`)
await sleep(2500)

const checks = []
for (const s of DATA.samples) {
  const kw = JSON.stringify(s.keyword)
  await evaluate(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>/全文搜索|题干/.test(x.placeholder||''))||document.querySelector('input');if(!i)return false;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,${kw});i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
  await sleep(300)
  await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='筛选');if(b){b.click();return true}return false})()`)
  await sleep(4200)

  // 核对 API 第一页确实包含目标题（避免截到同关键词的其他题）
  const apiCheck = await evaluate(`(async()=>{const u='/api/teacher/questions?teacherId=${UID}&page=1&pageSize=8&visibility=public&keyword='+encodeURIComponent(${kw});const r=await fetch(u,{headers:{Authorization:'Bearer '+localStorage.getItem('huaqi.auth.token')}});const d=await r.json();return JSON.stringify({total:d.total,ids:(d.items||[]).map(x=>x.id)})})()`, true)
  const api = JSON.parse(apiCheck || '{}')
  const idHit = (api.ids || []).includes(s.id)

  // 把目标卡片滚到视口顶部
  await evaluate(`(()=>{const cards=[...document.querySelectorAll('div')].filter(d=>typeof d.className==='string'&&d.className.includes('rounded-xl')&&d.className.includes('p-5')&&d.querySelector('.katex'));const c=cards[0];if(c)c.scrollIntoView({block:'start'});return cards.length})()`)
  await sleep(1200)
  const dom = JSON.parse(await evaluate(`JSON.stringify({katex:document.querySelectorAll('.katex').length,imgs:document.querySelectorAll('.question-content-render img, .katex img').length,imgOK:[...document.querySelectorAll('img')].filter(i=>i.complete&&i.naturalWidth>0).length,rawCases:(document.body.innerText.match(/\\\\begin\\{cases\\}/g)||[]).length,text:document.body.innerText.slice(0,4000)})`) || '{}')
  const filename = `${String(s.no).padStart(2, '0')}_随机题_${s.id.slice(0, 8)}`
  const shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (shot.result?.data) fs.writeFileSync(path.join(OUT, filename + '.png'), Buffer.from(shot.result.data, 'base64'))
  const pass = idHit && dom.katex > 0 && dom.imgOK > 0 && dom.rawCases === 0
  checks.push({ no: s.no, id: s.id, keyword: s.keyword, apiTotal: api.total, idHit, katex: dom.katex, imgOK: dom.imgOK, rawCases: dom.rawCases, pass, file: filename + '.png' })
  console.log('SHOT', s.no, s.id.slice(0, 8), 'kw=', s.keyword, 'apiTotal=', api.total, 'idHit=', idHit, 'katex=', dom.katex, 'imgOK=', dom.imgOK, 'PASS=', pass)
}

fs.writeFileSync(path.join(OUT, 'checks.json'), JSON.stringify(checks, null, 2))
console.log('SUMMARY', checks.filter((c) => c.pass).length + '/' + checks.length)
ws.close(); edge.kill('SIGKILL')
process.exit(checks.every((c) => c.pass) ? 0 : 1)
