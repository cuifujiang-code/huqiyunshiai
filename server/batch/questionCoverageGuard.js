/**
 * 题号覆盖护栏（决策 1 · 必须过这一关）
 *
 * 背景：AI 拆题常因 JSON 截断/字段损坏漏题（实测 28 题只返回 15 题）。
 * 本模块在 AI 返回后比对原文题号与产出题号，未达阈值时按缺失题号补拆，
 * 保证进入题库的题号对齐率 >= 95%。
 */
import { countQuestionMarkers, extractQuestionLabel, splitIntoCompleteQuestions } from './batchChunker.js'

const COVERAGE_THRESHOLD = Number(process.env.BATCH_COVERAGE_THRESHOLD || 0.95)
const MAX_SUPPLEMENT_ROUNDS = Number(process.env.BATCH_SUPPLEMENT_ROUNDS || 2)

/** 从原文提取题号序列（按出现顺序，去重保序） */
export function extractExpectedNumbers(text) {
  const parts = splitIntoCompleteQuestions(text)
  const nums = []
  const seen = new Set()
  for (const part of parts) {
    const label = extractQuestionLabel(part)
    if (label == null) continue
    const n = Number(label)
    if (Number.isFinite(n) && n > 0 && n <= 300 && !seen.has(n)) {
      seen.add(n)
      nums.push(n)
    }
  }
  return nums.length ? nums : Array.from({ length: countQuestionMarkers(text) }, (_, i) => i + 1)
}

/** 从题目对象里取题号：优先 question_number，其次 content 首行 */
function questionNumber(q, idx) {
  const direct = q?.question_number ?? q?.questionNumber ?? q?.sort_order ?? q?.sortOrder
  if (direct != null && Number.isFinite(Number(direct))) return Number(direct)
  const m = String(q?.content ?? q?.question ?? '').trim().match(/^\s*(\d{1,3})[\.．、]/)
  return m ? Number(m[1]) : idx + 1
}

/** 计算题号对齐率：期望题号中，有多少在返回结果中出现 */
export function analyzeCoverage(expectedNumbers, questions) {
  const expected = Array.isArray(expectedNumbers) ? expectedNumbers : []
  const got = new Set()
  for (let i = 0; i < (questions?.length || 0); i++) {
    got.add(questionNumber(questions[i], i))
  }
  const covered = expected.filter(n => got.has(n))
  const missing = expected.filter(n => !got.has(n))
  const rate = expected.length ? covered.length / expected.length : 1
  return {
    expectedCount: expected.length,
    actualCount: questions?.length || 0,
    coveredCount: covered.length,
    missingCount: missing.length,
    missingNumbers: missing,
    rate: Number(rate.toFixed(4)),
    passed: expected.length === 0 || rate >= COVERAGE_THRESHOLD,
    threshold: COVERAGE_THRESHOLD,
  }
}

/** 按缺失题号，从原文切出对应的独立片段（供补拆） */
export function buildSupplementChunks(text, missingNumbers) {
  const parts = splitIntoCompleteQuestions(text)
  const wanted = new Set(missingNumbers)
  const chunks = []
  for (const part of parts) {
    const label = extractQuestionLabel(part)
    if (label == null) continue
    const n = Number(label)
    if (wanted.has(n)) {
      chunks.push({ number: n, text: part.trim() })
    }
  }
  return chunks
}

/** 补拆结果合并：按题号排序去重，保留第一次出现的 */
export function mergeByQuestionNumber(base, supplements) {
  const seen = new Set()
  const merged = []
  for (const q of [...(base || []), ...(supplements || [])]) {
    const n = questionNumber(q, merged.length)
    if (seen.has(n)) continue
    seen.add(n)
    merged.push({ ...q, question_number: n, sort_order: merged.length + 1 })
  }
  return merged
}

export const COVERAGE_CONFIG = { COVERAGE_THRESHOLD, MAX_SUPPLEMENT_ROUNDS }
