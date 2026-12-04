/**
 * api/paper/render.js —— POST /api/paper/render
 *
 * 请求体（JSON）：
 *   { "ir": [ ... ] | { "questions": [...] } | { "markdown": "..." }, "filename": "试卷.docx" }
 * 响应：application/vnd.openxmlformats-officedocument.wordprocessingml.document（二进制）
 *
 * 复用 W 的 pandoc 渲染器（server/office/report_docx_service.py @127.0.0.1:8803），
 * 无本地路径依赖：全部内容经 HTTP JSON 传递。
 */
import { renderIrDocx } from '../../server/office/renderIrDocx.js'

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
    const filename = String(body.filename || '试卷.docx').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || '试卷.docx'
    const { buffer } = await renderIrDocx(input, filename)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
    res.setHeader('Content-Length', String(buffer.length))
    return res.status(200).send(buffer)
  } catch (e) {
    console.error('[paper/render]', e)
    return res.status(500).json({ success: false, message: String(e?.message || e).slice(0, 300) })
  }
}
