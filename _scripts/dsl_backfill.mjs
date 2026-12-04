/**
 * 几何 DSL 补图（线上执行）
 * 题干 → DeepSeek 提取拓扑 DSL → 8804 渲染 PNG → 落盘 storage
 *
 * 用法：node /var/teacher-api/_jobs/dsl_backfill.mjs <input.json> <out.json> [concurrency]
 * input.json: [{ id, content }]
 * out.json:   [{ id, ok, url, width, height, validation, reason }]
 */
import fs from 'node:fs'
import path from 'node:path'
import { callDoubaoAI } from '../server/doubaoClient.js'

const INPUT = process.argv[2] || '/tmp/dsl_input.json'
const OUT = process.argv[3] || '/tmp/dsl_out.json'
const CONC = Number(process.argv[4] || 3)
const FIG_DIR = '/var/teacher-api/storage/exam-papers/figures'
const PUB_BASE = 'https://huqiyunshiai.online/storage/exam-papers/figures'

// 直接读 Python 里的权威 Prompt，避免两套协议漂移
const pySrc = fs.readFileSync('/var/teacher-api/geometry_dsl/dsl.py', 'utf8')
const pm = pySrc.match(/GEOMETRY_DSL_SYSTEM_PROMPT = """([\s\S]*?)"""/)
if (!pm) throw new Error('无法从 dsl.py 读取 GEOMETRY_DSL_SYSTEM_PROMPT')
const SYSTEM = pm[1]

function stripHtml(html) {
  return String(html || '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractDsl(raw) {
  const patterns = [
    /\[\[DSL:\s*(\{[\s\S]*?\})\s*\]\]/,
    /```(?:json)?\s*(\{[\s\S]*?\})\s*```/,
  ]
  for (const p of patterns) {
    const m = raw.match(p)
    if (m) {
      try { return JSON.parse(m[1]) } catch { /* try next */ }
    }
  }
  const s = raw.indexOf('{')
  const e = raw.lastIndexOf('}')
  if (s >= 0 && e > s) {
    try { return JSON.parse(raw.slice(s, e + 1)) } catch { /* ignore */ }
  }
  return null
}

async function one(q) {
  const stem = stripHtml(q.content).slice(0, 900)
  if (!stem) return { id: q.id, ok: false, reason: '题干为空' }
  try {
    const raw = await callDoubaoAI(
      SYSTEM,
      `题目：\n${stem}\n\n请只输出一段 [[DSL: {...}]]，不要任何解释。`,
      { label: 'DSL-Backfill', maxTokens: 1400, temperature: 0.15, timeoutMs: 90000 },
    )
    const dsl = extractDsl(raw)
    if (!dsl) return { id: q.id, ok: false, reason: 'AI 未输出合法 DSL' }

    const resp = await fetch('http://127.0.0.1:8804/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dsl, style: 'textbook', validate: true }),
    })
    const j = await resp.json()
    if (!j?.ok || !j.png_base64) {
      return { id: q.id, ok: false, reason: `渲染失败: ${j?.error || j?.reason || resp.status}` }
    }
    const file = path.join(FIG_DIR, `dsl_${q.id}.png`)
    fs.writeFileSync(file, Buffer.from(j.png_base64, 'base64'))
    return {
      id: q.id,
      ok: true,
      url: `${PUB_BASE}/dsl_${q.id}.png`,
      width: j.width,
      height: j.height,
      validation: j.validation || null,
      warnings: j.warnings || [],
    }
  } catch (e) {
    return { id: q.id, ok: false, reason: String(e?.message || e).slice(0, 160) }
  }
}

const list = JSON.parse(fs.readFileSync(INPUT, 'utf8'))
const results = []
let cursor = 0
let done = 0

async function worker() {
  while (cursor < list.length) {
    const q = list[cursor++]
    const r = await one(q)
    results.push(r)
    done += 1
    console.log(`[${done}/${list.length}] ${r.ok ? 'OK' : 'FAIL'} ${r.id.slice(0, 8)} ${r.reason || ''}`)
  }
}

await Promise.all(Array.from({ length: Math.min(CONC, list.length) }, worker))
fs.writeFileSync(OUT, JSON.stringify(results, null, 2))
const okCount = results.filter((r) => r.ok).length
console.log(`DONE ok=${okCount} fail=${results.length - okCount} -> ${OUT}`)
