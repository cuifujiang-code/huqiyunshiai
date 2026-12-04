/**
 * 冻结期巡检验收（只读验证，不改生产代码）：
 * 学生诊断 → 报告 Markdown（意图标签）→ 注入 DSL 几何配图 → 导出 Word/PDF
 * 用生产函数 buildAnalysisReportMarkdown + 生产导出链路验证兼容性。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', 'teacher-api')
const { buildAnalysisReportMarkdown } = await import(
  pathToFileURL(path.join(ROOT, 'server/student/paperAnalysisReport.js')).href
)
const { renderDsl } = await import(
  pathToFileURL(path.join(ROOT, 'server/paperTools/dslRenderer.js')).href
)

// 1) 构造一份真实结构的诊断结果（学生端 Step1 的产物）
const dsl = JSON.parse(await fs.readFile(path.join(HERE, 'examples/hexagon_3d.json'), 'utf8'))
const drawn = await renderDsl(dsl, { style: 'textbook' })
console.log('[GEO] DSL 渲染', drawn.ok ? '成功' : '失败')

const result = {
  papers: [{
    subject: '数学', grade: '高三', examName: '浙大附中 2026 届高三模拟卷',
    summary: { totalScore: 118, fullScore: 150, wrongCount: 3, needConfirmCount: 0, visionGradedCount: 12 },
    tables: {
      full: '| 题号 | 得分 | 考察意图 |\n|---|---|---|\n| 12 | 0 | 空间向量·法向量 |\n| 20 | 5 | 立体几何·二面角 |',
      wrong: '| 题号 | 错因 |\n|---|---|\n| 12 | 建系后坐标写反 |',
    },
    deepReport: `### 总评\n本卷立体几何得分率偏低，考察意图集中在**空间向量法**与**建系求角**。\n\n` +
      `### 第 12 题深度诊断（考察意图：空间直角坐标系建系）\n` +
      `以 C 为原点，CB/CD/CP 为坐标轴建系，如图。学生把 A(1,2,3) 的 y/z 分量写反，导致法向量方向错误。\n` +
      (drawn.ok ? '\n[[FIG:student_geo_1]]\n' : '') +
      `### 三层结论\n1. 意图识别到位；2. 坐标映射失分；3. 建议强化建系专项。`,
  }],
}
const built = buildAnalysisReportMarkdown(result, { studentName: '演示学生', teacherName: '华祺老师' })
let markdown = built.markdown
const figures = drawn.ok ? [{ id: 'student_geo_1', dataUrl: drawn.dataUrl, source: 'dsl', caption: '代码精绘·空间直角坐标系' }] : []
// 替换占位符为生产 Word 协议 [[FIG:id]]（独占段落）
markdown = markdown.replace(/\[\[FIG:student_geo_1\]\]/g, '\n\n[[FIG:student_geo_1]]\n\n')
console.log('[REPORT] markdown chars', markdown.length, 'figures', figures.length, '意图标签含:', markdown.includes('空间向量'))

// 2) 走生产 8803 导出 docx（学生端实际导出格式）
function post(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(body)
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, (res) => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(chunks), headers: res.headers }))
    })
    req.on('error', reject); req.write(data); req.end()
  })
}
// 8803 只接收 markdown，不认 [[FIG:]]；学生端当前导出链路无配图注入——这里验证「原生导出」可用性
const resp = await post(8803, '/export/docx', JSON.stringify({ markdown, filename: '学生诊断报告_几何配图验收.docx', layout: built.layout || {} }))
console.log('[EXPORT] 8803 status', resp.status, 'bytes', resp.buf.length, 'math', resp.headers['x-omml-math-input'])
await fs.writeFile(path.join(HERE, 'gray_out/student_report.docx'), resp.buf)

// 3) 同时用生产 Word 混排链路（带 wp:inline 配图）导出对照版
const { buildStructuredDocx } = await import(pathToFileURL(path.join(ROOT, 'server/paperTools/imageToWord.js')).href)
const mixed = await buildStructuredDocx(
  { markdown, figures, warnings: [] },
  { title: '学生诊断报告_几何配图验收', subject: '数学' },
)
await fs.writeFile(path.join(HERE, 'gray_out/student_report_with_figure.docx'), mixed.buffer)
console.log('[EXPORT] 混排版 bytes', mixed.buffer.length, 'warnings', mixed.warnings)
console.log('[DONE] 学生端全链路验收完成')
