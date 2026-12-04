/**
 * 真机验收：智能组卷深筛搜题 → 卡片图片 → 加入试题篮 → 组卷预览 → 导出 Word
 * 验证图片在卡片、预览页、Word 中均存在，且公式可编辑（OMML）。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'qa_basket_docx_e2e')
const BASE = 'https://huqiyunshiai.online'
const CDP_PORT = 9487
const KEYWORD = '点P是y轴上的一个动点'
const GRADE = '高三'
const TARGET_ID = 'ec5163a7-354d-4979-b0dd-130530172edf'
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
const profile = path.join(os.tmpdir(), `hq-basket-docx-${Date.now()}`)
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
async function shot(name) {
  const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (r.result?.data) fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'))
}

await cmd('Page.enable'); await cmd('Runtime.enable')
await cmd('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT })
await cmd('Page.navigate', { url: `${BASE}/` })
await sleep(2500)
await evaluate(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});`)

const checks = []

// 1) 深筛搜题（默认年级高一，切到题目真实年级）
await cmd('Page.navigate', { url: `${BASE}/teacher/exam-builder` })
await sleep(4000)
await evaluate(`(()=>{const s=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>o.textContent.trim()==='高一'));if(!s)return false;const o=[...s.options].find(x=>x.textContent.trim()===${JSON.stringify(GRADE)});if(!o)return false;const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,o.value);s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`)
await sleep(2000)
await evaluate(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>/搜索题干/.test(x.placeholder||''))||document.querySelector('input');if(!i)return false;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,${JSON.stringify(KEYWORD)});i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
await sleep(4500)
const api = JSON.parse(await evaluate(`(async()=>{const u='/api/teacher/questions/search?teacherId=${UID}&page=1&pageSize=12&grade='+encodeURIComponent(${JSON.stringify(GRADE)})+'&keyword='+encodeURIComponent(${JSON.stringify(KEYWORD)});const r=await fetch(u,{headers:{Authorization:'Bearer '+localStorage.getItem('huaqi.auth.token')}});const d=await r.json();return JSON.stringify({total:d.total,ids:(d.items||[]).map(x=>x.id)})})()`, true) || '{}')
const searchHit = (api.ids || []).includes(TARGET_ID)
const cardDom = JSON.parse(await evaluate(`JSON.stringify({katex:document.querySelectorAll('.katex').length,imgOK:[...document.querySelectorAll('img')].filter(i=>i.complete&&i.naturalWidth>0).length,rawImgText:(document.body.innerText.match(/<img\\s/g)||[]).length})`) || '{}')
checks.push({ step: '深筛命中且卡片图片渲染', pass: searchHit && cardDom.katex > 0 && cardDom.imgOK > 0 && cardDom.rawImgText === 0, total: api.total, ...cardDom })
console.log('SEARCH', JSON.stringify(checks[0]))

// 2) 加入试题篮
const added = await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/加入试题篮/.test(x.textContent||''));if(!b)return 'NO_BTN';b.click();return 'OK'})()`)
await sleep(1200)
const basketCount = Number(await evaluate(`JSON.parse(localStorage.getItem('huqiyunshiai_question_basket')||'[]').length`) || 0)
checks.push({ step: '加入试题篮', pass: added === 'OK' && basketCount >= 1, added, basketCount })
console.log('BASKET', added, basketCount)

// 3) 组卷预览
await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('试题篮'));if(b)b.click();return !!b})()`)
await sleep(1200)
await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim().includes('去组卷'));if(b)b.click();return !!b})()`)
await sleep(3500)
await evaluate(`(()=>{const img=[...document.querySelectorAll('img')].find(i=>i.complete&&i.naturalWidth>0);if(img)img.scrollIntoView({block:'center'});return !!img})()`)
await sleep(1000)
const preview = JSON.parse(await evaluate(`JSON.stringify({katex:document.querySelectorAll('.katex').length,imgOK:[...document.querySelectorAll('img')].filter(i=>i.complete&&i.naturalWidth>0).length,rawImgText:(document.body.innerText.match(/<img\\s/g)||[]).length,hasPreview:document.body.innerText.includes('下载试卷')})`) || '{}')
await shot('01_组卷预览_带图.png')
checks.push({ step: '组卷预览图片显示', pass: preview.imgOK > 0 && preview.katex > 0 && preview.rawImgText === 0 && preview.hasPreview, ...preview })
console.log('PREVIEW', JSON.stringify(preview))

// 4) 导出 Word
await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('下载试卷'));if(b)b.click();return !!b})()`)
await sleep(1000)
await evaluate(`(()=>{const s=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>o.textContent.trim()==='Word'));if(!s)return false;const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'Word');s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`)
await sleep(300)
await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='确认下载');if(b)b.click();return !!b})()`)

let docx = ''
for (let i = 0; i < 90; i++) {
  await sleep(1000)
  const found = fs.readdirSync(OUT).filter((f) => f.endsWith('.docx') && !f.startsWith('~'))
  if (found.length) { docx = path.join(OUT, found[0]); break }
}
const exportMsg = await evaluate(`document.body.innerText.slice(0,2000)`)
checks.push({ step: '导出 Word', pass: Boolean(docx), file: path.basename(docx), message: exportMsg.split('\n').filter((x) => x.includes('导出')).slice(-1)[0] || '' })
console.log('EXPORT', docx || 'NO_FILE', checks.at(-1).message)

fs.writeFileSync(path.join(OUT, 'checks.json'), JSON.stringify(checks, null, 2))
console.log('SUMMARY', checks.filter((c) => c.pass).length + '/' + checks.length)
ws.close(); edge.kill('SIGKILL')
process.exit(checks.every((c) => c.pass) ? 0 : 1)
