/**
 * regenerateCleanPaper.js —— 纯净版原卷重构 worker
 * ------------------------------------------------------------------
 * 原卷文件 →（裁页眉页脚）→ OCR/结构化提取 → 题目 JSON
 *          → 结构化 Markdown → 干净 PDF（无第三方 Logo / 高考密封线）
 *
 * 合规原则：不对原图做像素级去水印；仅裁掉页眉页脚区域（Logo 聚集区），
 *          正文内容由视觉模型重新转录，再由排版引擎重生为新文件。
 *
 * 用法：
 *   node --env-file=.env.local regenerateCleanPaper.js <inputFile> <outDir> [grade] [subject]
 * 输出：
 *   <outDir>/<stem>.pdf          干净原卷 PDF
 *   <outDir>/<stem>.questions.json  题目 JSON（供题库入库）
 *   stdout: REGEN_RESULT {json}
 */
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const mod = (r) => import(pathToFileURL('E:/华祺云师AI/' + r).href)
const { parseExamFile } = await mod('server/examParser.js')
const { tryExtractStructuredQuestions } = await mod('server/teacher/structuredExamExtractor.js')
const { decomposeTextToQuestions } = await mod('server/batch/robustDecomposer.js')
const { pdfToTextViaVision } = await mod('server/batch/pdfVisionFallback.js')
const { questionsToStructuredMarkdown } = await mod('server/batch/questionsToStructuredMarkdown.js')
const { generateStructuredPaperPdf } = await import(
  pathToFileURL('E:/华祺云师AI/teacher-api/server/paperTools/structuredPdf.js').href
)
const { cropHeaderFooter } = await mod('server/batch/cropHeaderFooter.js')

const inputFile = process.argv[2]
const outDir = process.argv[3]
const grade = process.argv[4] || '高一'
const subject = process.argv[5] || '数学'
if (!inputFile || !outDir) {
  console.error('用法: node regenerateCleanPaper.js <inputFile> <outDir> [grade] [subject]')
  process.exit(2)
}

await mkdir(outDir, { recursive: true })

// ── 提速护栏：单卷硬超时 + 超大扫描件直接跳过（对正在运行的跑批下一份文件即生效）──
const HARD_TIMEOUT_MS = Number(process.env.REGEN_WORKER_HARD_TIMEOUT_MS || 300000)
const MAX_FILE_BYTES = Number(process.env.REGEN_MAX_FILE_MB || 10) * 1024 * 1024
const watchdog = setTimeout(() => {
  console.error('[regen] HARD_TIMEOUT ' + HARD_TIMEOUT_MS + 'ms, abort this paper')
  process.exit(4)
}, HARD_TIMEOUT_MS)
watchdog.unref?.()

const fileStat = await stat(inputFile)
if (fileStat.size > MAX_FILE_BYTES) {
  console.log('REGEN_RESULT', JSON.stringify({
    pdfPath: null, qPath: null, questionCount: 0,
    skippedReason: 'large_file_skip', sizeBytes: fileStat.size,
  }))
  clearTimeout(watchdog)
  process.exit(0)
}

const stem = basename(inputFile).replace(/\.(pdf|docx?|png|jpe?g)$/i, '').slice(0, 80)
let buf = await readFile(inputFile)

// ── 任务二：OCR 前裁掉页眉页脚（仅对位图；PDF/DOCX 的文字层天然不含 Logo） ──
let cropped = false
if (/\.(png|jpe?g)$/i.test(inputFile)) {
  try {
    buf = await cropHeaderFooter(buf)
    cropped = true
  } catch (e) {
    console.warn('[regen] 裁切页眉页脚失败，使用原图:', e.message)
  }
}

// ── 提取正文（原卷 → 文本/结构化）──
let doc, visionUsed = false
try {
  doc = await parseExamFile(buf, inputFile, { subject, grade })
} catch (e) {
  if (/扫描版|无文字层/.test(String(e && e.message))) {
    doc = await pdfToTextViaVision(buf, { subject, grade })
    visionUsed = true
  } else throw e
}

let questions = []
let pathUsed = 'none'
const direct = tryExtractStructuredQuestions(doc.text || '', { subject, grade })
if (Array.isArray(direct) && direct.length >= 3) {
  questions = direct
  pathUsed = visionUsed ? 'vision+structured' : 'structured-direct'
} else {
  questions = await decomposeTextToQuestions(doc.text || '', { subject, grade })
  pathUsed = visionUsed ? 'vision+ai' : 'ai-with-coverage'
}
if (!Array.isArray(questions) || questions.length === 0) {
  throw new Error('未拆出任何题目')
}

// ── 题目 JSON → 结构化 Markdown（题干+选项+公式，绝不带入解析污染） ──
const title = stem.replace(/^(20\d{2})_([^_]+)_([^_]+)_/, (m, y, r) => `${y}年${r}试卷 `).trim() || '试卷'
const { markdown, stats } = questionsToStructuredMarkdown(questions, {
  title,
  includeAnswer: false,
  includeAnalysis: false,
})

// ── Markdown → 干净 PDF（密封线 + 高考排版，无任何第三方 Logo） ──
const pdfBuffer = await generateStructuredPaperPdf({
  markdown,
  title,
  paperSize: 'A4',
  fontSize: '小四',
  sealLine: true,
  pageNumbers: true,
})

const pdfPath = join(outDir, stem + '.pdf')
const qPath = join(outDir, stem + '.questions.json')
await writeFile(pdfPath, pdfBuffer)
await writeFile(qPath, JSON.stringify({
  sourceFile: basename(inputFile),
  title,
  grade, subject,
  parsedBy: pathUsed,
  visionUsed,
  croppedHeaderFooter: cropped,
  markdown,
  questions,
  stats,
  generatedAt: new Date().toISOString(),
}, null, 1), 'utf8')

clearTimeout(watchdog)
console.log('REGEN_RESULT', JSON.stringify({
  pdfPath, qPath, questionCount: questions.length,
  pathUsed, visionUsed, cropped, removedNoise: stats.removedNoise,
  pdfBytes: pdfBuffer.length,
}))
