/**
 * 终极验收：从未处理过的复杂几何真题，全流程（思考→检索→重试→QA）→ PDF
 * 题目：2dbada11-1d87-4048-90bb-fe5fa5b6da34（四棱锥 P-ABCD，底面等腰梯形，不在黄金集）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = fs.existsSync('/var/teacher-api') ? '/var/teacher-api' : path.resolve(HERE, '..', 'teacher-api')
const QID = '2dbada11-1d87-4048-90bb-fe5fa5b6da34'
const OUT = '/home/ubuntu/final'
fs.mkdirSync(OUT, { recursive: true })

for (const f of ['/var/teacher-api/.env', '/var/teacher-api/.env.local', path.join(APP, '.env.local')]) {
  try { for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) { const m = l.match(/^([A-Za-z0-9_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim() } } catch { /* ignore */ }
}

const { createSession } = await import(`file://${APP}/server/authLocal.js`)
const TOKEN = await createSession('a0000000-0000-4000-8000-000000009999')
const BASE = 'https://huqiyunshiai.online'

// 1) 取题
const pool = new pg.Pool({ host: '127.0.0.1', port: 5432, database: 'teacherapi', user: 'teacherapi', password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 2 })
const qr = await pool.query('SELECT id, content, answer, analysis, question_type FROM teacher_question_bank WHERE id=$1', [QID])
const q = qr.rows[0]
if (!q) { console.log('NO_QUESTION'); process.exit(1) }
const stemText = String(q.content).replace(/<img[^>]*>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim()
const imgUrl = (String(q.content).match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i) || [])[1] || ''
console.log('QUESTION', QID, 'type=', q.question_type, 'img=', imgUrl ? 'YES' : 'NO')
console.log('STEM', stemText.slice(0, 160))

// 2) 下载原图
let dataUrl = '', tmpIn = ''
if (imgUrl) {
  const u = imgUrl.startsWith('http') ? imgUrl : BASE + imgUrl
  const r = await fetch(u, { signal: AbortSignal.timeout(20000) })
  const buf = Buffer.from(await r.arrayBuffer())
  const mime = r.headers.get('content-type') || 'image/png'
  dataUrl = `data:${mime};base64,${buf.toString('base64')}`
  tmpIn = path.join(OUT, 'input.png'); fs.writeFileSync(tmpIn, buf)
  console.log('IMG_BYTES', buf.length, mime)
}

// 3) 跑跨部门流水线（HTTP，走 server 进程，看板可见）
const stages = [
  { agentType: 'parse', payload: { ocrText: stemText, problemText: stemText, answer: '' }, expected: { required_options: [], require_summary: true } },
  imgUrl
    ? { agentType: 'draw', payload: { mode: 'cv', subjectImage: dataUrl, inputPath: tmpIn, stem: stemText, problemText: stemText }, expected: {} }
    : { agentType: 'draw', payload: { mode: 'ggb', stem: stemText, problemText: stemText }, expected: {} },
  { agentType: 'layout', payload: { layout: { columns: 1, paperSize: 'A4', titleColor: '#0f7b4f', answerSpace: 'medium' } }, expected: { require_answer_space: true } },
]
console.log('\n[PIPELINE] 开始（思考→检索→重试→QA）…')
const t0 = Date.now()
const resp = await fetch(BASE + '/api/agent/commander/pipeline', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify({ stages, caseId: 'FINAL-' + QID.slice(0, 8) }),
  signal: AbortSignal.timeout(900000),
})
const out = await resp.json()
console.log('PIPELINE_STATUS', out.status, 'elapsed', Math.round((Date.now() - t0) / 1000) + 's')
for (const r of out.results || []) {
  console.log('  -', r.agentType || '-', r.status, 'fix=', r.taskId || '', 'qa=', r.qa?.verdict || '-')
}
if (out.status !== 'success') {
  console.log('FAILED_AT', out.failedAt, JSON.stringify(out.results?.map((r) => ({ a: r.agentType, s: r.status, e: r.error }))))
}

// 4) 生成最终 PDF（parse 的 markdown + CV 清洗图）
const md0 = out.sharedContext?.markdown || ''
const drawPath = out.results?.find((r) => r.agentType === 'draw')?.product?.outputPath
let md = md0
if (md && drawPath) {
  // 把题图占位统一成 [[FIG:auto]]，供排版引擎插图
  md = md.replace(/\[\[FIG:[^\]]+\]\]/g, '[[FIG:auto]]')
  if (!md.includes('[[FIG:auto]]')) {
    // 题干提到"如图"却没有占位 → 在首题题干后补一个
    md = md.replace(/(\n\s*1\s*[.．、][^\n]*)/, '$1\n[[FIG:auto]]')
  }
}
const figures = []
if (drawPath) {
  const b64 = fs.readFileSync(drawPath).toString('base64')
  figures.push({ id: 'auto', dataUrl: `data:image/png;base64,${b64}`, caption: '原图无损清洗' })
}
fs.writeFileSync(path.join(OUT, 'final_markdown.md'), md || '(空)', 'utf8')

if (md) {
  const { generateExamPdf } = await import(`file://${APP}/server/paperTools/examLayoutEngine.js`)
  const pdf = await generateExamPdf({
    markdown: md, figures, title: '高考数学 · 立体几何压轴真题（零妥协交付）',
    layout: { columns: 1, paperSize: 'A4', titleColor: '#0f7b4f', accentColor: '#0f7b4f', answerSpace: 'medium' },
  })
  fs.writeFileSync(path.join(OUT, 'final_exam.pdf'), pdf)
  console.log('PDF_BYTES', pdf.length)
}
console.log('DONE')
await pool.end()
