/**
 * 黑匣子：每一次重大调度 / 裁决都留痕（JSONL，追加写，永不覆盖）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LOG_FILE = process.env.AGENT_ACTION_LOG || path.resolve(HERE, 'agent_action.log')

const SENSITIVE = /(api[_-]?key|token|secret|password|authorization|cookie)/i

function sanitize(value, depth = 0) {
  if (depth > 4) return '[depth-limit]'
  if (Array.isArray(value)) return value.map(v => sanitize(v, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE.test(k) ? '[redacted]' : sanitize(v, depth + 1)
    }
    return out
  }
  return value
}

/** 写一条动作记录；失败只告警，绝不阻断主流程 */
export function logAction({ actor = 'workbuddy', action, decision = '', reason = '',
                            details = {}, level = 'INFO' } = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level: String(level).toUpperCase(),
    actor,
    action,
    decision,
    reason: String(reason || '').slice(0, 500),
    details: sanitize(details || {}),
  })
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true })
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf-8')
  } catch (err) {
    console.warn('[agent-log] 写入失败:', err?.message || err)
  }
  return line
}

/** 读最近 N 条（运维/追溯用） */
export function readActions(tail = 50) {
  try {
    if (!fs.existsSync(LOG_FILE)) return []
    return fs.readFileSync(LOG_FILE, 'utf-8').split('\n').filter(Boolean).slice(-tail).map(l => {
      try { return JSON.parse(l) } catch { return { raw: l } }
    })
  } catch {
    return []
  }
}

export function actionLogPath() { return LOG_FILE }
