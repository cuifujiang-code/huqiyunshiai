/**
 * B2 端到端验收（round3/b）
 * ─────────────────────────
 * 真实 HTTP /api/paper-tools/parse（挂载真实 handler），样张 18_real.png，
 * 链路：OCR → 低清判定 → fold spec → 模板渲染 → stats → exam-layout-pdf（脚注）。
 * 不做任何桩替换（除身份字段）。
 */
import fs from 'node:fs'
import path from 'node:path'

// 密钥只放主仓一处
for (const f of ['E:/华祺云师AI/.env.local', 'E:/华祺云师AI/teacher-api/.env.local']) {
  try {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
      if (!m) continue
      let v = m[2].trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      if (!process.env[m[1]]) process.env[m[1]] = v
    }
  } catch { /* ignore */ }
}

const express = (await import('express')).default
const { default: handler } = await import('./api/paper-tools/index.js')

const app = express()
app.use(express.json({ limit: '200mb' }))
app.use(express.urlencoded({ extended: true }))
app.use((req, _res, next) => {
  req.identity = { id: 'e2e-teacher', role: 'teacher', isBanned: false }
  next()
})
app.use((req, res) => handler(req, res))

const PORT = 3101
const srv = app.listen(PORT, '127.0.0.1', () => console.log(`[e2e] listen ${PORT}`))

const OUT = 'C:/Users/Administrator/WorkBuddy/2026-10-31-00-22-54/migrate/qa_evidence'
const CASE = process.argv[2] || '18_real'
const FIX = path.resolve(`../_eval/round3_fixtures/${CASE}.png`)
const b64 = fs.readFileSync(FIX).toString('base64')
console.log(`[e2e] fixture=${FIX} bytes=${b64.length}`)

const H = { 'Content-Type': 'application/json' }
const t0 = Date.now()
const pr = await fetch(`http://127.0.0.1:${PORT}/api/paper-tools/parse`, {
  method: 'POST', headers: H,
  body: JSON.stringify({
    images: [{ base64: b64, mimeType: 'image/png', name: '18_real.png' }],
    title: '数学解答题训练 第18题（真题实拍·低清）',
  }),
})
const pj = await pr.json().catch(() => ({}))
console.log(`[e2e] PARSE http=${pr.status} ms=${Date.now() - t0}`)
if (!pj.success) {
  console.log('[e2e] PARSE FAILED', JSON.stringify(pj).slice(0, 800))
  srv.close()
  process.exit(2)
}
console.log('[e2e] ===== STATS =====')
console.log(JSON.stringify(pj.stats, null, 2))
console.log('[e2e] ===== WARNINGS =====')
console.log(JSON.stringify(pj.warnings, null, 2))
console.log('[e2e] ===== FIGURES =====')
for (const f of pj.figures || []) {
  console.log(JSON.stringify({
    id: f.id, source: f.source, note: f.note,
    engine: f.redraw?.engine, shape: f.redraw?.shape, qa: f.redraw?.qa,
    footnote: f.footnote || null, taskId: f.redraw?.taskId,
  }))
}
fs.writeFileSync(path.join(OUT, `B2_${CASE}_parse.json`), JSON.stringify({
  http: pr.status, ms: Date.now() - t0, stats: pj.stats, warnings: pj.warnings,
  figures: (pj.figures || []).map((f) => ({
    id: f.id, source: f.source, note: f.note, redraw: f.redraw, footnote: f.footnote || null,
  })),
  markdown: pj.markdown,
}, null, 2), 'utf8')

// ── 出 PDF：验脚注 ──
const lr = await fetch(`http://127.0.0.1:${PORT}/api/paper-tools/exam-layout-pdf`, {
  method: 'POST', headers: H,
  body: JSON.stringify({
    markdown: pj.markdown, figures: pj.figures || [], title: pj.title,
    layout: { paperSize: 'A4', pageNumbers: true }, autoFigure: false,
  }),
})
const ct = lr.headers.get('content-type') || ''
console.log(`[e2e] PDF http=${lr.status} type=${ct}`)
const buf = Buffer.from(await lr.arrayBuffer())
if (ct.includes('json')) {
  console.log('[e2e] PDF FAILED', buf.toString('utf8').slice(0, 600))
} else {
  fs.writeFileSync(path.join(OUT, `B2_${CASE}_E2E.pdf`), buf)
  console.log(`[e2e] pdf bytes=${buf.length}`)
}
srv.close()
process.exit(0)
