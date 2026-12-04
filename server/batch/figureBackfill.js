/**
 * figureBackfill.js —— 为「依赖图形但源图丢失」的题目确定性生成函数图 PNG
 *
 * 输入：TSV（id \t source_type \t content），来自 no_figure_questions.tsv
 * 能力：仅对题干里能提取到函数解析式（f(x)= / y=）的题，
 *       用 pickFunctionCandidate + buildFunctionPlotSvg 确定性采样绘图，
 *       绝不调用视觉模型、绝不编造几何图（几何题源图已丢，靠前端红色警告兜底）。
 * 输出：outputDir 下 <id>.png + manifest.json（含 uploadPath / sql update 语句）
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

async function importGeometry() {
  const primary = pathToFileURL(path.join(ROOT, 'teacher-api/server/paperTools/geometryRedraw.js')).href
  const fallback = pathToFileURL(path.join(ROOT, 'server/paperTools/geometryRedraw.js')).href
  return import(primary).catch(() => import(fallback))
}

function parseTsv(text) {
  return text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('Output') && !l.startsWith('Field'))
    .map((l) => {
      const [id = '', source = '', ...rest] = l.split('\t')
      return { id, source, content: rest.join('\t') }
    }).filter((x) => /^[0-9a-f-]{20,}$/i.test(x.id))
}

async function main() {
  const tsvPath = process.argv[2] || path.join(ROOT, '_reports/figure_fix/no_figure_questions.tsv')
  const outDir = process.argv[3] || path.join(ROOT, '_reports/figure_fix/generated')
  await mkdir(outDir, { recursive: true })

  const { pickFunctionCandidate, buildFunctionPlotSvg, renderGeometryPng } = await importGeometry()
  const rows = parseTsv(await readFile(tsvPath, 'utf8'))
  console.log('INPUT_ROWS', rows.length)

  const manifest = []
  let ok = 0, noFn = 0, failed = 0
  for (const row of rows) {
    // 只处理"依赖图形"的题（与题干 SQL 同口径）
    const hasRef = /如图|下图所示|图中所示|如图所示/.test(row.content)
    const textOnly = /函数图象|图象关于|的图象|图象是|图像关于|的图像|函数图像|图像是/.test(row.content)
    if (!hasRef || textOnly) continue
    const cand = pickFunctionCandidate(row.content, row.content)
    if (!cand) { noFn += 1; continue }
    // 过滤常量表达式（f(1)=4 这类被误当 f(x)）：必须是真正含变量 x 的函数
    if (!cand.js || !/(^|[^A-Za-z])x([^A-Za-z]|$)/.test(cand.js)) { noFn += 1; continue }
    try {
      const { svg, width, height, spec } = buildFunctionPlotSvg(cand, 1.55)
      const png = await renderGeometryPng(svg, Math.round(width / 2), Math.round(height / 2))
      const fileName = `${row.id}.png`
      await writeFile(path.join(outDir, fileName), png)
      manifest.push({
        id: row.id, source: row.source, fileName,
        bytes: png.length,
        formula: spec.formula, expression: spec.expression,
        imgTag: `<img src="https://huqiyunshiai.online/storage/exam-papers/figures/${fileName}" alt="函数图象" class="question-figure" style="display:block;max-width:100%;height:auto;margin:8px 0" />`,
      })
      ok += 1
    } catch (e) {
      failed += 1
    }
  }
  await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  console.log('RESULT', JSON.stringify({ generated: ok, noFunctionExpr: noFn, failed, total: rows.length }))
}

main().catch((e) => { console.error('FATAL', e); process.exit(1) })
