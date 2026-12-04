/** QA · 微卷生成 + 作答闭环（真实浏览器） */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'
const ROOT = process.cwd()
const OUT = path.join(ROOT, '_reports', 'qa_live')
const BASE = 'https://huqiyunshiai.online'
const CDP = 9473
const TOKEN = fs.readFileSync(path.join(ROOT, '_temp', 'student_token.txt'), 'utf8').trim()
const REPORT = fs.readFileSync(path.join(ROOT, '_temp', 'planning_report_qa.json'), 'utf8').trim()
const USER = { id: 'd0000001-0001-4001-8001-000000000001', aud: 'authenticated', role: 'authenticated', phone: '+8613800000001', email: '', app_metadata: { provider: 'phone', providers: ['phone'] }, user_metadata: { role: 'student', phone: '+8613800000001' }, created_at: new Date().toISOString() }
fs.mkdirSync(OUT, { recursive: true })
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1440,1200',
  '--ignore-certificate-errors', `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${path.join(os.tmpdir(), `hq-qamicro-${Date.now()}`)}`, 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function target() {
  for (let i = 0; i < 80; i++) {
    try { const a = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json(); const p = a.find(t => t.type === 'page'); if (p) return p } catch {}
    await sleep(250)
  }
  throw new Error('CDP failed')
}
const t = await target()
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0; const pending = new Map(); const events = []; const netLog = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') events.push('js-error: ' + (m.params?.exceptionDetails?.text || ''))
  if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') events.push('console: ' + (m.params.entry.text || '').slice(0, 160))
}
ws.onmessage = (function(orig){ return function(e){
  const m = JSON.parse(e.data)
  if (m.method === 'Network.responseReceived' && /exam-builder/.test(m.params?.response?.url||'')) netLog.push('RESP '+m.params.response.status+' '+m.params.response.url)
  if (m.method === 'Network.responseReceived' && m.params?.response?.status>=400) netLog.push(m.params.response.status+' '+m.params.response.url)
  if (m.method === 'Network.loadingFailed') netLog.push('FAIL '+(m.params.errorText||''))
  orig(e)
}})(ws.onmessage)
const cmd = (method, params = {}) => { const i = ++id; return new Promise(res => { pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) }) }
const ev = async (expression) => {
  const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return r.result?.result?.value
}
await cmd('Runtime.enable'); await cmd('Log.enable'); await cmd('Network.enable'); await cmd('Page.enable')
await cmd('Page.navigate', { url: `${BASE}/` }); await sleep(1500)
await ev(`localStorage.setItem('huaqi.auth.token', ${JSON.stringify(TOKEN)});localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});localStorage.setItem('huaqi_planning_reports', ${JSON.stringify(REPORT)});`)
await cmd('Page.navigate', { url: `${BASE}/student/planning` }); await sleep(4000)
let info = await ev(`(function(){
  var els=[].slice.call(document.querySelectorAll('button,[role=tab],a'));
  var rec=els.find(b=>/我的规划记录/.test(b.textContent||''));
  if(rec){rec.click();return 'clicked:'+(rec.textContent||'').trim()}
  return 'no-records-tab'
})()`)
console.log('STEP tab:', info)
await sleep(2500)
// 点开报告详情
info = await ev(`(function(){
  var b=[].slice.call(document.querySelectorAll('button,a')).find(x=>/查看详情/.test(x.textContent||''));
  if(b){b.click();return 'opened-detail'}
  return 'no-detail-btn'
})()`)
console.log('STEP detail:', info)
await sleep(2500)

// 找到"生成微卷"按钮
info = await ev(`(function(){
  var btns=[].slice.call(document.querySelectorAll('button'));
  var g=btns.find(b=>/生成微卷/.test(b.textContent||''));
  if(g){g.click();return 'clicked-gen'}
  // 兜底：任何 title 含针对性的
  var g2=[].slice.call(document.querySelectorAll('[title*="针对性"]'))[0];
  if(g2){g2.click();return 'clicked-gen-title'}
  return 'no-gen-btn; text='+(document.body.innerText||'').slice(0,300).replace(/\\n/g,' ')
})()`)
console.log('STEP gen:', info)
await sleep(20000) // 等 AI 组卷

const examState = await ev(`(function(){
  var t=document.body.innerText||'';
  return JSON.stringify({
    hasMicro:/靶向巩固微卷/.test(t),
    qCount:(t.match(/\\d+\\.\\s|第\\d+题/g)||[]).length,
    hasSubmit:/提交并核对答案/.test(t),
    katex:document.querySelectorAll('.katex').length,
    rawLatex:/\\$[^$\\n]{3,}\\$/.test(t),
    tail:t.slice(-500).replace(/\\n/g,' ')
  })
})()`)
const perf404 = await ev(`(function(){return JSON.stringify(performance.getEntriesByType('resource').filter(r=>/\.(js|css)/.test(r.name)).map(r=>({n:r.name.split('/').pop(),sz:r.transferSize})).slice(-30))})()`)
console.log('PERF404-check:', perf404)
const apiCalls = await ev(`(function(){return JSON.stringify(performance.getEntriesByType('resource').filter(r=>/exam-builder|teacher/.test(r.name)).map(r=>r.name))})()`)
console.log('APICALLS:', apiCalls)
console.log('EXAM:', examState)
await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }).then(r => {
  fs.writeFileSync(path.join(OUT, 'micro_exam_generated.png'), Buffer.from(r.result.data, 'base64'))
})

// 作答：点第一个选项 + 提交
const answer = await ev(`(function(){
  var opts=[].slice.call(document.querySelectorAll('input[type=radio],label'));
  if(opts.length){opts[0].click();return 'picked-option:'+opts.length}
  return 'no-option'
})()`)
console.log('STEP answer:', answer)
await sleep(500)
const submit = await ev(`(function(){
  var b=[].slice.call(document.querySelectorAll('button')).find(x=>/提交并核对答案/.test(x.textContent||''));
  if(b){b.click();return 'submitted'}
  return 'no-submit'
})()`)
console.log('STEP submit:', submit)
await sleep(1200)
const after = await ev(`(function(){
  var t=document.body.innerText||'';
  return JSON.stringify({answerShown:/正确答案|答案[:：]/.test(t),hideAnswer:/隐藏答案与解析/.test(t),rawLatex:/\\$[^$\\n]{3,}\\$/.test(t),katex:document.querySelectorAll('.katex').length,tail:t.slice(-600).replace(/\\n/g,' ')})
})()`)
console.log('AFTER:', after)
await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }).then(r => {
  fs.writeFileSync(path.join(OUT, 'micro_exam_answered.png'), Buffer.from(r.result.data, 'base64'))
})
console.log('NETLOG:', JSON.stringify(netLog)); console.log('ERRORS:', JSON.stringify([...new Set(events)]))
fs.writeFileSync(path.join(OUT, '_micro_exam.json'), JSON.stringify({ examState, answer, submit, after, errors: [...new Set(events)], netLog: [...new Set(netLog)] }, null, 2))
console.log('OUT', path.join(OUT, '_micro_exam.json'))
ws.close(); edge.kill()
