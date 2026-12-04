/**
 * server/office/renderIrDocx.js —— IR → DOCX 渲染桥
 *
 * 复用 W 的 pandoc 渲染器（server/office/report_docx_service.py，pm2 进程 report-docx，127.0.0.1:8803）。
 * 输入：IR 数组 / {questions:[...]} / 直接 markdown；输出：docx Buffer。
 * 无本地路径依赖：所有内容通过 HTTP JSON 传入 Python 服务，渲染结果以二进制返回。
 */
const RENDER_URL = process.env.REPORT_DOCX_URL || 'http://127.0.0.1:8803/export/docx'
const TIMEOUT_MS = Number(process.env.REPORT_DOCX_TIMEOUT_MS) || 120000
const SOFFICE_BIN = process.env.SOFFICE_BIN || 'soffice'

function stripNo(text) {
  return String(text || '').replace(/^\s*\d{1,2}\s*[.．、]\s*/, '').trim()
}

/** IR → Markdown（标题/信息栏/逐题题干+选项+答案+解析；图以文字占位，避免本地路径依赖） */
export function irToMarkdown(input) {
  let title = '数学试卷'
  let questions = []
  let info = '学校：________　科目：数学　姓名：________　班级：________　学号：________'
  if (Array.isArray(input)) questions = input
  else if (input && Array.isArray(input.questions)) {
    questions = input.questions
    title = input.title || input.paper_title || title
    info = input.info || info
  } else if (input && input.markdown) {
    return String(input.markdown)
  }
  const lines = [`# ${title}`, '', info, '']
  let section = '解答题'
  for (const q of questions) {
    const no = Number(q.no || q.question_no || 0)
    if (q.section && q.section !== section) section = q.section
    const stem = stripNo((q.stem && (q.stem.text_md || q.stem)) || q.content || '')
    lines.push(`${no}. ${stem}`)
    for (const opt of q.options || []) {
      const key = typeof opt === 'string' ? '' : (opt.key || opt.label || '')
      const text = typeof opt === 'string' ? opt : (opt.text_md || opt.text || opt.value || '')
      lines.push(`${key}${key ? '. ' : ''}${text}`)
    }
    const figCount = (q.figures || []).length
    if (figCount) lines.push(`（本题含 ${figCount} 张图，图资产见 IR assets）`)
    const ans = q.answer && (q.answer.text_md || q.answer)
    if (ans) lines.push('', `【答案】${ans}`)
    const ana = (q.analysis && (q.analysis.text_md || q.analysis)) || (q.explanation && (q.explanation.text_md || q.explanation))
    if (ana) lines.push('', `【解析】${ana}`)
    lines.push('')
  }
  return lines.join('\n')
}

export async function renderIrDocx(input, filename = '试卷.docx') {  const markdown = irToMarkdown(input)
  if (!markdown || markdown.length < 10) throw new Error('IR 内容为空，无法渲染')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let resp
  try {
    resp = await fetch(RENDER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown, filename }),
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  if (!resp.ok) {
    const t = await resp.text().catch(() => '')
    throw new Error(`report-docx 服务返回 ${resp.status}: ${t.slice(0, 200)}`)
  }
  const ab = await resp.arrayBuffer()
  if (!ab || ab.byteLength < 500) throw new Error('report-docx 返回内容为空')
  return { buffer: Buffer.from(ab), filename, markdown }
}

/**
 * IR → PDF：先由 report-docx 生成 docx，再用 LibreOffice 无头转 PDF。
 * 与 docx 同源；返回值以 %PDF 开头。
 */
export async function renderIrPdf(input, filename = '重建卷.pdf') {
  const { buffer: docxBuf, markdown } = await renderIrDocx(input, filename.replace(/\.pdf$/i, '.docx'))
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const execFileAsync = promisify(execFile)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-pdf-'))
  const docxPath = path.join(dir, 'in.docx')
  fs.writeFileSync(docxPath, docxBuf)
  try {
    await execFileAsync(SOFFICE_BIN, ['--headless', '--convert-to', 'pdf', '--outdir', dir, docxPath],
      { timeout: 120000, maxBuffer: 10 * 1024 * 1024 })
    const pdfPath = path.join(dir, 'in.pdf')
    if (!fs.existsSync(pdfPath)) throw new Error('LibreOffice 未生成 PDF')
    const pdf = fs.readFileSync(pdfPath)
    if (pdf.slice(0, 4).toString() !== '%PDF') throw new Error('转换结果不是 PDF')
    return { buffer: pdf, filename, markdown }
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
