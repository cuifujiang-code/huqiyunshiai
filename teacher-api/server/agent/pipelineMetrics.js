/**
 * server/agent/pipelineMetrics.js —— rebuild / diagnose 流水线指标（供 agent-board）
 *
 * 记录：每次运行成功/失败、耗时、失败原因、自检结果；
 * 连续失败 ≥3 → suspended=true（失败挂起），下次成功自动恢复。
 * 存储：storage/pipeline_metrics.json（可用 PIPELINE_METRICS_FILE 覆盖）
 */
import fs from 'node:fs'
import path from 'node:path'

const FILE = process.env.PIPELINE_METRICS_FILE
  || path.join(process.cwd(), 'storage', 'pipeline_metrics.json')
const PIPELINES = ['rebuild', 'diagnose']
const MAX_RUNS = 80

function ensureDir() {
  const dir = path.dirname(FILE)
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* noop */ }
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    if (j && typeof j === 'object') return j
  } catch { /* noop */ }
  return { pipelines: {} }
}

function save(state) {
  ensureDir()
  try {
    const tmp = FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(state, null, 1), 'utf8')
    fs.renameSync(tmp, FILE)
  } catch (e) {
    console.warn('[pipelineMetrics] 写入失败', String(e?.message || e).slice(0, 160))
  }
}

export function recordPipelineRun(pipeline, info = {}) {
  if (!PIPELINES.includes(pipeline)) return
  const state = load()
  const p = state.pipelines[pipeline] || {
    runs: [], consecutiveFailures: 0, suspended: false, suspendedAt: null, suspendedReason: null,
  }
  const run = {
    at: new Date().toISOString(),
    ok: info.ok !== false,
    durationMs: Math.max(0, Number(info.durationMs) || 0),
    reason: info.reason ? String(info.reason).slice(0, 240) : null,
    selfCheck: info.selfCheck && typeof info.selfCheck === 'object' ? info.selfCheck : null,
  }
  p.runs = [...(p.runs || []), run].slice(-MAX_RUNS)
  if (run.ok) {
    p.consecutiveFailures = 0
    p.suspended = false
    p.suspendedAt = null
    p.suspendedReason = null
  } else {
    p.consecutiveFailures = (p.consecutiveFailures || 0) + 1
    if (p.consecutiveFailures >= 3) {
      p.suspended = true
      p.suspendedAt = run.at
      p.suspendedReason = run.reason || '连续失败 3 次'
    }
  }
  p.lastRun = run
  state.pipelines[pipeline] = p
  save(state)
}

export function getPipelineMetrics(now = Date.now()) {
  const state = load()
  const dayAgo = now - 24 * 3600 * 1000
  const pipelines = {}
  for (const name of PIPELINES) {
    const p = state.pipelines[name] || { runs: [] }
    const runs = (p.runs || []).filter((r) => new Date(r.at).getTime() >= dayAgo)
    const done = runs.length
    const success = runs.filter((r) => r.ok).length
    const durations = runs.filter((r) => r.ok).map((r) => Number(r.durationMs) || 0)
    const reasons = {}
    for (const r of runs) if (!r.ok && r.reason) reasons[r.reason] = (reasons[r.reason] || 0) + 1
    pipelines[name] = {
      running: 0,
      failed: runs.filter((r) => !r.ok).length,
      recentMetrics: {
        successLast24h: success,
        totalLast24h: done,
        successRate: done ? Math.round((success / done) * 1000) / 10 : null,
        avgDurationSec: durations.length
          ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) / 100) / 10 : null,
        failureReasons: reasons,
        lastActivity: runs.length ? runs[runs.length - 1].at : null,
      },
      selfCheck: p.lastRun?.selfCheck || null,
      suspended: !!p.suspended,
      suspendedAt: p.suspendedAt || null,
      suspendedReason: p.suspendedReason || null,
      consecutiveFailures: p.consecutiveFailures || 0,
      lastRun: p.lastRun || null,
    }
  }
  return { generatedAt: new Date(now).toISOString(), pipelines }
}

export default { recordPipelineRun, getPipelineMetrics }
