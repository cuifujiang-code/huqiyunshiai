/**
 * customPaperExport.js
 * ------------------------------------------------------------------
 * 「试题试卷」详情页 · 按老师勾选的参数真实重生成 PDF / Word。
 *
 * 输入：拆题 questions JSON + 参数（答案位置 / 纸张 / 解析 / 二维码）
 * 输出：Buffer（PDF 或 DOCX），直接流式返回给前端。
 *
 * 复用资产：
 *   - questionsToStructuredMarkdown.js：题干/选项/答案/解析 → 结构化 Markdown
 *   - structuredPdf.js：Markdown → 高考版式 PDF（密封线、矢量公式、Grid 选项）
 *   - imageToWord.js：Markdown → Word（pandoc OMML 原生公式）
 *   - qrCode.js：视频讲题二维码（纯 JS，OpenCV 实扫通过）
 */
import { generateStructuredPaperPdf } from './structuredPdf.js'
import { buildStructuredDocx } from './imageToWord.js'
import { generateQrDataUrl, videoLinkForQuestion } from './qrCode.js'

/** 双目录可移植：teacher-api/server/paperTools 与 server/paperTools 两种布局 */
async function importFirst(urls) {
  let last
  for (const u of urls) {
    try { return await import(u.href) } catch (e) { last = e }
  }
  throw last
}

function qNum(q, i) {
  const raw = q?.question_number ?? q?.number ?? q?.sort_order ?? (i + 1)
  const m = String(raw).match(/\d+/)
  return m ? Number(m[0]) : i + 1
}

/**
 * @param {object} opts
 * @param {Array} opts.questions
 * @param {string} opts.title
 * @param {'after'|'end'|'none'} [opts.answerPosition]
 * @param {boolean} [opts.includeAnalysis]
 * @param {boolean} [opts.includeQrcode]
 * @param {'A4'|'A3'} [opts.paperSize]
 * @param {'pdf'|'docx'} [opts.format]
 * @returns {Promise<{buffer:Buffer, stats:object}>}
 */
export async function buildCustomPaperExport(opts = {}) {
  const questions = Array.isArray(opts.questions) ? opts.questions : []
  if (!questions.length) throw new Error('该试卷没有可用的结构化题目，无法定制生成')

  const title = String(opts.title || '试卷').slice(0, 80)
  const answerPosition = ['after', 'end', 'none'].includes(opts.answerPosition) ? opts.answerPosition : 'after'
  const paperSize = String(opts.paperSize).toUpperCase() === 'A3' ? 'A3' : 'A4'
  const format = String(opts.format || 'pdf').toLowerCase() === 'docx' ? 'docx' : 'pdf'
  const includeAnalysis = !!opts.includeAnalysis
  const includeQrcode = !!opts.includeQrcode

  const { questionsToStructuredMarkdown } = await importFirst([
    new URL('../../server/batch/questionsToStructuredMarkdown.js', import.meta.url),
    new URL('../../../server/batch/questionsToStructuredMarkdown.js', import.meta.url),
  ])

  // 二维码先按题号预生成（generateQrDataUrl 是异步的，Markdown 生成器回调是同步的）
  const figures = []
  const qrMap = new Map()
  if (includeQrcode) {
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i]
      const num = qNum(q, i)
      const figId = `qr_${num}_${i}`
      const ident = q?.id || q?.content_md5 || `${num}:${String(q?.content || '').slice(0, 40)}`
      try {
        const dataUrl = await generateQrDataUrl(videoLinkForQuestion(ident), { pixels: 300 })
        figures.push({ id: figId, dataUrl, caption: `第 ${num} 题解析视频`, source: 'qr' })
        qrMap.set(String(num), figId)
        qrMap.set(String(i + 1), figId)
      } catch (e) {
        console.warn('[customPaperExport] 二维码生成失败，跳过该题:', e?.message || e)
      }
    }
  }

  const built = questionsToStructuredMarkdown(questions, {
    title,
    answerPosition,
    includeAnalysis,
    qrFigureFor: (q, i) => qrMap.get(String(qNum(q, i))) || '',
  })
  if (!built.markdown) throw new Error('结构化内容为空，无法定制生成')

  let buffer
  if (format === 'docx') {
    const docx = await buildStructuredDocx({ markdown: built.markdown, figures }, { title })
    buffer = docx.buffer
  } else {
    buffer = await generateStructuredPaperPdf({
      markdown: built.markdown,
      figures,
      title,
      paperSize,
      pageNumbers: true,
      sealLine: true,
    })
  }
  if (!buffer || !buffer.length) throw new Error('文件生成结果为空')

  return {
    buffer,
    stats: {
      questionCount: built.stats.output,
      qrCount: figures.length,
      answerPosition,
      paperSize,
      format,
      bytes: buffer.length,
    },
  }
}

export default buildCustomPaperExport
