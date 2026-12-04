/**
 * 浙江考情库 · 单份试卷拆题（供 Python worker 调用）
 * 产出完整题目 JSON 到 outFile，包含 coverage / parse_path / 元数据
 * 多级降级：结构化直提 -> AI 拆题（含题号覆盖护栏）-> 扫描版豆包视觉 OCR
 */
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const mod = (r) => import(pathToFileURL('E:/华祺云师AI/' + r).href)
const { parseExamFile } = await mod('server/examParser.js')
const { tryExtractStructuredQuestions } = await mod('server/teacher/structuredExamExtractor.js')
const { decomposeTextToQuestions } = await mod('server/batch/robustDecomposer.js')
const { pdfToTextViaVision } = await mod('server/batch/pdfVisionFallback.js')

const f = process.argv[2]
const outFile = process.argv[3]
const grade = process.argv[4] || '高一'
const subject = process.argv[5] || '数学'

const buf = await readFile(f)
let doc
let visionUsed = false
try {
  doc = await parseExamFile(buf, f, { subject, grade })
} catch (e) {
  if (/扫描版|无文字层/.test(String(e && e.message))) {
    console.log('[zjDecomposeOne] 扫描版 PDF → 豆包视觉 OCR')
    doc = await pdfToTextViaVision(buf, { subject, grade })
    visionUsed = true
  } else throw e
}

let questions = []
let pathUsed = 'none'
const direct = tryExtractStructuredQuestions(doc.text || '', { subject, grade })
if (Array.isArray(direct) && direct.length >= 3) {
  questions = direct
  pathUsed = visionUsed ? 'vision-ocr+structured' : 'structured-direct'
} else {
  questions = await decomposeTextToQuestions(doc.text || '', { subject, grade })
  pathUsed = visionUsed ? 'vision-ocr+ai' : 'ai-with-coverage'
}

const coverage = questions.coverage || null
const result = {
  ok: Array.isArray(questions) && questions.length > 0,
  textLength: (doc.text || '').length,
  count: Array.isArray(questions) ? questions.length : 0,
  path_used: pathUsed,
  docType: doc.type,
  visionUsed,
  coverage,
  questions: Array.isArray(questions) ? questions : [],
}
await writeFile(outFile, JSON.stringify(result), 'utf8')
console.log('ZJ_RESULT', JSON.stringify({
  count: result.count, path_used: pathUsed, coverage, visionUsed, textLength: result.textLength,
}))
