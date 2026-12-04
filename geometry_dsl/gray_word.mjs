/**
 * 把 20 题灰度结果（含 DSL 代码渲染图）交给生产链路 buildStructuredDocx 生成 Word。
 * 验证：解析中的 [[FIG:dsl_N]] 会被 wp:inline 嵌入型图片原位替换，图文穿插。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const items = JSON.parse(await fs.readFile(path.join(HERE, 'gray_out/gray_result.json'), 'utf8'))
const ROOT = path.resolve(HERE, '..')

const { buildStructuredDocx } = await import(
  pathToFileURL(path.join(ROOT, 'teacher-api/server/paperTools/imageToWord.js')).href
)

const sections = []
const figures = []
for (const it of items) {
  // ★ [[FIG:id]] 必须独占一段（生产链路 structuredPaper.js 同样规则），
  //   否则 pandoc 会把它和文字塞进同一个 <w:p>，injectFiguresIntoDocx 无法原位替换。
  const analysis = it.analysis
    .replace(/\[\[FIG:([^\]]+)\]\]/g, '\n\n[[FIG:$1]]\n\n')
    .replace(/\n{3,}/g, '\n\n')
  sections.push(`## 第 ${it.no} 题\n\n**题干**：${it.content.slice(0, 300)}\n\n**答案**：${it.answer.slice(0, 300)}\n\n**解析（图文穿插）**：\n${analysis}`)
  figures.push(...it.figures)
}
const markdown = `# 几何 DSL 代码成图 · 20 题灰度验收卷\n\n${sections.join('\n\n')}\n`

console.log('[WORD] markdown chars', markdown.length, 'figures', figures.length)
const result = await buildStructuredDocx(
  { markdown, figures, warnings: [] },
  { title: '几何 DSL 代码成图 · 20 题灰度验收卷', subject: '数学' },
)
const out = path.join(HERE, 'gray_out/gray_20_questions.docx')
await fs.writeFile(out, result.buffer)
console.log('[WORD] saved', out, result.buffer.length, 'bytes')
console.log('[WORD] warnings', result.warnings)
console.log('[WORD] math', result.math)
