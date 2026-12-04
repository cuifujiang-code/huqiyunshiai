/**
 * api/paper/render.js —— POST /api/paper/render
 *
 * 「重建模式（重手写卷）」统一出口：IR → 成品文件（docx 或 PDF），下载二进制。
 * 请求体（JSON）：
 *   {
 *     "ir": [ ... ] | { "questions": [...] } | { "markdown": "..." },
 *     "format": "pdf" | "docx",     // 默认 docx；pdf = 重建卷
 *     "filename": "重建卷.pdf",
 *     "layout": { "paperSize": "A4", "pageNumbers": true, ... },
 *     "figures": [ { "id", "dataUrl" } ]   // pdf 模式下随 IR 携带的图形资产
 *   }
 * 响应：
 *   - docx：application/vnd.openxmlformats-officedocument.wordprocessingml.document（W 的 pandoc 管线 @8803）
 *   - pdf ：application/pdf（examLayoutEngine 排版引擎；KaTeX 矢量公式）
 *
 * 两条分支吃同一份 IR（irToMarkdown），不存在「docx 再转 pdf」的本地依赖，
 * 因此本机无 LibreOffice / report-docx 服务时 PDF 仍可真实产出。
 */
import { renderIrDocx, irToMarkdown } from '../../server/office/renderIrDocx.js'
import { generateExamPdf } from '../../server/paperTools/examLayoutEngine.js'

export default async function paperRenderHandler(req, res) {
  try {
    const method = (req.method || 'GET').toUpperCase()
    if (method === 'GET') {
      // 渲染器健康检查（含 report-docx 服务状态）
      const url = process.env.REPORT_DOCX_URL || 'http://127.0.0.1:8803'
      let health = null
      try {
        const r = await fetch(`${url.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(8000) })
        health = await r.json()
      } catch (e) {
        health = { ok: false, error: String(e?.message || e).slice(0, 200) }
      }
      const ok = !!(health && health.ok)
      return res.status(ok ? 200 : 503).json({
        ok, service: 'paper-render', upstream: url, pandoc: health?.pandoc || null,
        upstream_health: health, nodeUptimeSec: Math.round(process.uptime()), generatedAt: new Date().toISOString(),
      })
    }
    if (method !== 'POST') {
      return res.status(405).json({ success: false, message: 'Method not allowed' })
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const input = body.ir || body.structured || (body.markdown ? { markdown: body.markdown } : null)
    if (!input) return res.status(400).json({ success: false, message: '缺少 ir 或 markdown' })
    const format = String(body.format || 'docx').toLowerCase() === 'pdf' ? 'pdf' : 'docx'
    let filename = String(body.filename || (format === 'pdf' ? '重建卷.pdf' : '试卷.docx'))
      .replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
    if (!filename) filename = format === 'pdf' ? '重建卷.pdf' : '试卷.docx'
    // 名字后缀与实际格式对齐，避免「叫 .pdf 其实是 docx」
    filename = format === 'pdf'
      ? (/\.pdf$/i.test(filename) ? filename : `${filename}.pdf`)
      : (/\.docx$/i.test(filename) ? filename : `${filename}.docx`)

    let buffer
    if (format === 'pdf') {
      // 与校对台重出 PDF 同源：IR → Markdown → 试卷排版引擎（KaTeX 矢量公式）
      const markdown = irToMarkdown(input)
      const figures = Array.isArray(body.figures) ? body.figures : []
      buffer = await generateExamPdf({
        markdown,
        figures,
        title: (input && (input.title || input.paper_title)) || '重建卷',
        layout: body.layout && typeof body.layout === 'object' ? body.layout : {},
      })
    } else {
      // W 的 pandoc OMML 管线（保留原生可编辑公式）
      const r = await renderIrDocx(input, filename)
      buffer = r.buffer
    }
    res.setHeader(
      'Content-Type',
      format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
    res.setHeader('Content-Length', String(buffer.length))
    return res.status(200).send(buffer)
  } catch (e) {
    console.error('[paper/render]', e)
    return res.status(500).json({ success: false, message: String(e?.message || e).slice(0, 300) })
  }
}
