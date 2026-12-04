/**
 * AI Token 计量器：从 API 响应 usage 累加到 JSONL 文件（本地、不联网）
 * 每行 { ts, provider, model, label, prompt_tokens, completion_tokens, total_tokens }
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../_reports/token-meter')
export const METER_FILE = path.join(DIR, 'usage.jsonl')

export function recordUsage({ provider = 'deepseek', model = '', label = '', usage = {} } = {}) {
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0
  const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0
  const total = Number(usage.total_tokens ?? (prompt + completion)) || 0
  if (!total) return null
  const rec = {
    ts: new Date().toISOString(), provider, model, label,
    prompt_tokens: prompt, completion_tokens: completion, total_tokens: total,
  }
  try {
    if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true })
    appendFileSync(METER_FILE, JSON.stringify(rec) + '\n', 'utf8')
  } catch (err) {
    console.warn('[tokenMeter] 写入失败', err?.message)
  }
  return rec
}

export function summarizeUsage(filter = {}) {
  try {
    if (!existsSync(METER_FILE)) return { records: 0, total_tokens: 0 }
    const lines = readFileSync(METER_FILE, 'utf8').splitlines().filter(Boolean)
    let sum = 0, prompt = 0, completion = 0, n = 0
    for (const line of lines) {
      const r = JSON.parse(line)
      if (filter.since && r.ts < filter.since) continue
      if (filter.label && !String(r.label).includes(filter.label)) continue
      n++; prompt += r.prompt_tokens || 0; completion += r.completion_tokens || 0; sum += r.total_tokens || 0
    }
    return { records: n, prompt_tokens: prompt, completion_tokens: completion, total_tokens: sum }
  } catch (err) {
    return { records: 0, error: err?.message }
  }
}
