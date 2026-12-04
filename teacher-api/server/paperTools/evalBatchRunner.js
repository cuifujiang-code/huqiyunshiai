/**
 * server/paperTools/evalBatchRunner.js —— 评测批量入口（并发≤3、单题超时 30s）
 */
import { diagnoseQuestion } from './diagnoseService.js'

const MAX_CONCURRENCY = 3
const ITEM_TIMEOUT_MS = 30000
const MAX_ITEMS = 50

const rateBuckets = new Map() // key -> {start,count}
const RATE_WINDOW_MS = 60000
const RATE_LIMIT = 30 // 每分钟 30 次请求

export function checkEvalRate(key) {
  const now = Date.now()
  const b = rateBuckets.get(key)
  if (!b || now - b.start > RATE_WINDOW_MS) {
    rateBuckets.set(key, { start: now, count: 1 })
    return { ok: true, remaining: RATE_LIMIT - 1 }
  }
  b.count += 1
  if (b.count > RATE_LIMIT) return { ok: false, remaining: 0, retryAfterSec: Math.ceil((b.start + RATE_WINDOW_MS - now) / 1000) }
  return { ok: true, remaining: RATE_LIMIT - b.count }
}

function withTimeout(promise, ms, id) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ id, error: `timeout>${ms}ms`, ok: false }), ms)
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve({ id, ok: true, result: v }) },
      (e) => { clearTimeout(timer); resolve({ id, ok: false, error: String(e?.message || e).slice(0, 300) }) },
    )
  })
}

function normalizeItem(it, idx) {
  return {
    id: String(it?.id ?? `item_${idx}`),
    stem: String(it?.stem || ''),
    standardAnswer: String(it?.standardAnswer ?? it?.standard_answer ?? it?.answer ?? ''),
    studentProcess: String(it?.studentProcess ?? it?.student_process ?? ''),
    imageBase64: it?.imageBase64 || null,
    mimeType: it?.mimeType || 'image/png',
    bbox: it?.bbox || null,
    steps: it?.steps,
    fullScore: it?.fullScore,
  }
}

/**
 * @param {Array} items 评测输入（字段：id/stem/standardAnswer/studentProcess）
 * @returns {Promise<{count:number, elapsedMs:number, results:Array}>}
 */
export async function runEvalBatch(items = [], opts = {}) {
  if (!Array.isArray(items) || !items.length) throw new Error('items 不能为空')
  if (items.length > MAX_ITEMS) throw new Error(`items 超过上限 ${MAX_ITEMS}`)
  const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, Number(opts.concurrency) || MAX_CONCURRENCY))
  const normalized = items.map(normalizeItem)
  const results = new Array(normalized.length)
  let cursor = 0
  const started = Date.now()
  async function worker() {
    while (cursor < normalized.length) {
      const i = cursor++
      const it = normalized[i]
      if (!it.stem || !it.standardAnswer) {
        results[i] = { id: it.id, ok: false, error: '缺少 stem 或 standardAnswer' }
        continue
      }
      if (!it.studentProcess && !it.imageBase64) {
        results[i] = {
          id: it.id, ok: true, result: {
            correct: false, score: 0, fullScore: Number(it.fullScore) || 10, firstFailStep: -1,
            dimensions: { knowledge: null, ability: null, process: null },
            mainCause: null, secondaryCause: null,
            evidence: ['未提供可识别的学生作答证据（过程为空或不可识别）'],
            confidence: 0.1, undetermined: true, enumVersion: 'v2',
          },
        }
        continue
      }
      results[i] = await withTimeout(
        diagnoseQuestion({
          stem: it.stem, standardAnswer: it.standardAnswer, studentProcess: it.studentProcess,
          imageBase64: it.imageBase64, mimeType: it.mimeType, bbox: it.bbox,
          steps: it.steps, fullScore: it.fullScore,
        }), ITEM_TIMEOUT_MS, it.id)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return { count: results.length, elapsedMs: Date.now() - started, results, concurrency, itemTimeoutMs: ITEM_TIMEOUT_MS }
}
