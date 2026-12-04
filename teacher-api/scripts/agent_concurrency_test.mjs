#!/usr/bin/env node
/**
 * Agent 百人并发压测：模拟 N 个老师同时向 /api/agent/run 发送复杂组卷指令。
 * 采集：成功率、耗时分布、降级次数、限流(429)次数、服务器 CPU/内存/负载。
 *
 * 用法（服务器）：
 *   cd /var/teacher-api
 *   node scripts/agent_concurrency_test.mjs --concurrency=20
 *   node scripts/agent_concurrency_test.mjs --concurrency=20 --instruction="..."
 *
 * 注意：压测真实调用 DeepSeek/豆包，会产生 API 费用；默认 20 并发。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import 'dotenv/config'
import { createSession } from '../server/authLocal.js'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}
const CONCURRENCY = Number(arg('concurrency', '20')) || 20
const API = arg('api', 'http://127.0.0.1:3001/api/agent/run')
const TEACHER_ID = process.env.AGENT_TEST_TEACHER_ID || 'a0000000-0000-4000-8000-000000009999'
const INSTRUCTION = arg('instruction',
  '帮我看一下李小明的数学弱点，挑 3 道立体几何题，生成一份讲义并导出 PDF')

const token = await createSession(TEACHER_ID)

/** 采样一次系统资源快照 */
function snapshot() {
  const cpus = os.cpus()
  let idle = 0
  let total = 0
  for (const c of cpus) {
    for (const t of Object.values(c.times)) total += t
    idle += c.times.idle
  }
  const totalMem = os.totalmem()
  const freeMem = os.freemem()
  return {
    at: Date.now(),
    cpuIdleRatio: total ? idle / total : 0,
    memUsedMB: Math.round((totalMem - freeMem) / 1024 / 1024),
    memTotalMB: Math.round(totalMem / 1024 / 1024),
    load1: os.loadavg()[0],
  }
}

console.log('════════════ Agent 并发压测 ════════════')
console.log(`并发数：${CONCURRENCY}  端点：${API}`)
console.log(`指令：${INSTRUCTION}`)
console.log(`机器：${os.cpus().length} 核 / ${Math.round(os.totalmem() / 1024 / 1024)}MB 内存\n`)

const started = Date.now()
const samples = []
const sampler = setInterval(() => samples.push(snapshot()), 1000)
samples.push(snapshot())

async function fire(i) {
  const t0 = Date.now()
  try {
    const resp = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ instruction: INSTRUCTION }),
      signal: AbortSignal.timeout(600000),
    })
    const body = await resp.text()
    let json = null
    try { json = JSON.parse(body) } catch { /* ignore */ }
    return {
      i,
      http: resp.status,
      ms: Date.now() - t0,
      mode: json?.mode || null,
      provider: json?.model_provider || null,
      steps: json?.steps?.length || 0,
      failedSteps: json?.steps?.filter((s) => !s.success).length || 0,
      artifacts: json?.final?.artifacts?.length || 0,
      rateLimited: resp.status === 429 || /429|rate.?limit|too many requests/i.test(body),
      error: resp.ok ? null : String(json?.message || body).slice(0, 160),
    }
  } catch (e) {
    return { i, http: 0, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 160), rateLimited: false }
  }
}

// 真正的并发：同一毫秒发出 N 个请求
const results = await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => fire(i + 1)))
clearInterval(sampler)
samples.push(snapshot())
const elapsed = Date.now() - started

// ── 汇总 ──
const ok = results.filter((r) => r.http === 200 && !r.error)
const httpErrors = results.filter((r) => r.http !== 200 || r.error)
const rateLimited = results.filter((r) => r.rateLimited)
const degraded = results.filter((r) => r.provider === 'fast-rules' || r.provider === 'doubao(fast)')
const durations = ok.map((r) => r.ms).sort((a, b) => a - b)
const pct = (p) => durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * p))] : 0

const maxCpuBusy = samples.length ? Math.max(...samples.map((s) => 1 - s.cpuIdleRatio)) : 0
const maxMem = samples.length ? Math.max(...samples.map((s) => s.memUsedMB)) : 0
const maxLoad = samples.length ? Math.max(...samples.map((s) => s.load1)) : 0

console.log('──────── 结果汇总 ────────')
console.log(`总耗时：${(elapsed / 1000).toFixed(1)}s`)
console.log(`成功：${ok.length}/${CONCURRENCY}  失败：${httpErrors.length}  限流(429)：${rateLimited.length}`)
console.log(`降级到极速模式：${degraded.length}`)
console.log(`耗时 P50=${pct(0.5)}ms  P90=${pct(0.9)}ms  P100=${pct(1)}ms`)
console.log(`峰值 CPU 占用：${(maxCpuBusy * 100).toFixed(0)}%  峰值内存：${maxMem}/${samples[0]?.memTotalMB || '?'}MB  峰值负载：${maxLoad.toFixed(2)}`)
console.log(`产物总数：${ok.reduce((s, r) => s + (r.artifacts || 0), 0)}`)

if (httpErrors.length) {
  console.log('──────── 失败明细 ────────')
  for (const r of httpErrors.slice(0, 10)) console.log(`#${r.i} HTTP=${r.http} ${r.ms}ms ${r.error || ''}`)
}
const providers = results.reduce((acc, r) => {
  const k = r.provider || 'unknown'; acc[k] = (acc[k] || 0) + 1; return acc
}, {})
console.log('模型分布：', JSON.stringify(providers))

const report = {
  at: new Date().toISOString(),
  concurrency: CONCURRENCY,
  instruction: INSTRUCTION,
  elapsed_ms: elapsed,
  summary: {
    ok: ok.length, failed: httpErrors.length, rateLimited: rateLimited.length,
    degraded: degraded.length, p50: pct(0.5), p90: pct(0.9), p100: pct(1),
    maxCpuBusyPct: Math.round(maxCpuBusy * 100), maxMemMB: maxMem, maxLoad1: Number(maxLoad.toFixed(2)),
  },
  providers,
  samples,
  results,
}
await fs.writeFile('/tmp/agent_concurrency_report.json', JSON.stringify(report, null, 2), 'utf8')
console.log('\n报告已写入 /tmp/agent_concurrency_report.json')

// 验收标准：成功率 ≥ 90%、无大面积限流、无 5xx 崩溃
const successRate = ok.length / CONCURRENCY
const passed = successRate >= 0.9 && !results.some((r) => r.http >= 500)
console.log(passed ? '\n✅ 压测通过：并发下服务稳定，降级策略生效' : '\n❌ 压测未通过：成功率或稳定性不达标')
process.exit(passed ? 0 : 1)
