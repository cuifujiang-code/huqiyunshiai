/**
 * 纯后端 Agent 闭环压测：不经过任何前端 UI，直接向 AgentRouter 发送复杂多步指令。
 * 用法（服务器）：cd /var/teacher-api && node scripts/agent_pressure_test.mjs
 */
import fs from 'fs/promises'
import 'dotenv/config'
import { createSession } from '../server/authLocal.js'

const TEACHER_ID = process.env.AGENT_TEST_TEACHER_ID || 'a0000000-0000-4000-8000-000000009999'
const API = process.env.AGENT_TEST_API || 'http://127.0.0.1:3001/api/agent/run'
const INSTRUCTION = process.argv.slice(2).join(' ') ||
  '帮我看一下李小明的弱点，挑 3 道立体几何题，再画一张四棱锥示意图，最后生成一份讲义并导出 PDF'

const token = await createSession(TEACHER_ID)
console.log('[压测] 指令：', INSTRUCTION)
console.log('[压测] 身份：教师 token 已生成（身份由后端反查，指令里不带任何 user_id）\n')

const started = Date.now()
const resp = await fetch(API, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ instruction: INSTRUCTION }),
  signal: AbortSignal.timeout(600000),
})
const text = await resp.text()
if (!resp.ok) {
  console.error('[压测] HTTP', resp.status, text.slice(0, 800))
  process.exit(1)
}
const result = JSON.parse(text)

console.log('──────── Agent 执行日志 ────────')
for (const entry of result.logs || []) console.log(`[${entry.level === 'warn' ? 'WARN' : ' INFO'}] ${entry.message}`)
console.log('──────── 执行链路 ────────')
for (const s of result.steps || []) {
  console.log(`${s.seq}. ${s.success ? '✓' : '✗'} ${s.tool} (${s.duration_ms}ms) — ${s.summary || s.error}`)
}
console.log('──────── 最终回执 ────────')
console.log(result.final?.summary || '')
console.log(`模式：${result.mode}；总耗时：${result.elapsed_ms ?? Date.now() - started}ms`)

const artifacts = result.final?.artifacts || []
let failed = false
for (const a of artifacts) {
  try {
    const st = await fs.stat(a.path)
    console.log(`[产物] ${a.path} — ${st.size} bytes`)
    if (st.size < 4096) failed = true
  } catch (e) {
    console.error('[产物] 文件不存在：', a.path, e.message)
    failed = true
  }
}
const names = (result.steps || []).map((s) => s.tool)
const required = ['Tool_GetStudentWeakness', 'Tool_SearchQuestions', 'Tool_GenerateLayout', 'Tool_DrawGeometry']
const missing = required.filter((n) => !names.includes(n))
if (missing.length) { console.error('[压测] 缺少关键工具调用：', missing.join('、')); failed = true }
if (result.steps?.some((s) => !s.success)) failed = true
if (!artifacts.some((a) => a.path?.endsWith('.pdf'))) { console.error('[压测] 未生成 PDF'); failed = true }

await fs.writeFile('/tmp/agent_pressure_report.json', JSON.stringify(result, null, 2), 'utf8')
console.log(failed ? '\n[压测] ❌ 未通过' : '\n[压测] ✅ 通过：多步链式调用 + 真实 PDF 产物')
process.exit(failed ? 1 : 0)
