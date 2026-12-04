/**
 * 试卷分析报告导出路由
 *
 * POST /api/student/paper-analysis/export
 *   body: { userId?, result: {...}, filename? }
 *   → 用已生成的分析结果（前端回传）拼 Markdown
 *   → 转发到本机 Python 导出服务（127.0.0.1:8803）
 *   → 返回 .docx（Word 原生公式 + 官方表格样式）
 *
 * 为什么前端回传 result 而不是后端重算：
 *   分析已经跑完（AI 成本已付），重算会重复消耗额度。
 *   报告生成是「纯格式化」，不涉及 AI。
 *
 * 为什么走 Python 导出服务：
 *   Pandoc 才能把 LaTeX 转成 **Word 原生 OMML 公式**（可双击编辑），
 *   纯 Node 侧做不了这件事。Python 服务只监听 127.0.0.1，由 Node 中转最稳。
 */
import http from 'node:http'
import { buildAnalysisReportMarkdown } from './paperAnalysisReport.js'

const PY_HOST = process.env.REPORT_DOCX_HOST || '127.0.0.1'
const PY_PORT = Number(process.env.REPORT_DOCX_PORT || 8803)
const TIMEOUT_MS = Number(process.env.REPORT_DOCX_TIMEOUT_MS || 180000)

function readBody(req, limit = 60 * 1024 * 1024) {
  /**
   * ⚠️ 关键：全局挂了 `express.json({ limit: '100mb' })`，body 已被解析并消费，
   *    此时再 `req.on('data')` **永远等不到 'end'** → 请求挂死。
   *    （旧的 examExportRoute.js 就是这么写的，那个接口一直是不通的）
   *
   * 所以：优先用 req.body；只有在没挂 json 解析器的场景才退回手动读流。
   */
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
    return Promise.resolve(req.body)
  }
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object') {
    return Promise.resolve(req.body)
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch (e) {
        reject(new Error('请求体解析失败：' + e.message))
      }
    })
    req.on('error', reject)
  })
}

export function registerPaperAnalysisExportRoutes(app) {
  app.post('/api/student/paper-analysis/export', async (req, res) => {
    let payload
    try {
      payload = await readBody(req)
    } catch (e) {
      return res.status(400).json({ success: false, message: `请求体解析失败：${e.message}` })
    }
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        return res.status(400).json({ success: false, message: '请求体不是合法 JSON' })
      }
    }

    const result = payload?.result
    if (!result || !Array.isArray(result.papers) || !result.papers.length) {
      return res.status(400).json({ success: false, message: '缺少分析结果，请先完成试卷分析' })
    }

    let markdown
    let layout
    try {
      const built = buildAnalysisReportMarkdown(result, {
        studentName: payload?.studentName,
        teacherName: payload?.teacherName,
      })
      markdown = built.markdown
      layout = built.layout
    } catch (e) {
      return res.status(500).json({ success: false, message: `报告内容生成失败：${e.message}` })
    }

    const filename = payload?.filename || '学习诊断报告.docx'
    const body = JSON.stringify({ markdown, filename, layout })

    // 转发给 Python 导出服务
    const pyReq = http.request(
      {
        host: PY_HOST,
        port: PY_PORT,
        path: '/export/docx',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: TIMEOUT_MS,
      },
      (pyRes) => {
        const chunks = []
        pyRes.on('data', (c) => chunks.push(c))
        pyRes.on('end', () => {
          const buf = Buffer.concat(chunks)
          if (pyRes.statusCode !== 200) {
            let msg = `导出服务返回 ${pyRes.statusCode}`
            try {
              const j = JSON.parse(buf.toString('utf8'))
              msg = j.message || msg
            } catch { /* 非 JSON */ }
            return res.status(502).json({ success: false, message: msg })
          }
          res.status(200)
          res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
          res.setHeader('Content-Length', String(buf.length))
          res.setHeader(
            'Content-Disposition',
            'attachment; filename="report.docx"; filename*=UTF-8\'\'' + encodeURIComponent(filename),
          )
          res.end(buf)
        })
      },
    )

    pyReq.on('timeout', () => {
      pyReq.destroy(new Error('导出服务超时'))
    })
    pyReq.on('error', (e) => {
      const msg = e.code === 'ECONNREFUSED'
        ? '报告导出服务未启动（请检查 8803 端口的 report_docx_service）'
        : `导出服务连接失败：${e.message}`
      if (!res.headersSent) res.status(502).json({ success: false, message: msg })
    })

    pyReq.write(body)
    pyReq.end()
  })

  /** 导出服务探活（前端可用来提示"导出能力不可用"） */
  app.get('/api/student/paper-analysis/export/health', async (_req, res) => {
    http.get(
      { host: PY_HOST, port: PY_PORT, path: '/health', timeout: 5000 },
      (r) => {
        const chunks = []
        r.on('data', (c) => chunks.push(c))
        r.on('end', () => {
          const buf = Buffer.concat(chunks)
          try {
            res.status(r.statusCode === 200 ? 200 : 502).json(JSON.parse(buf.toString('utf8')))
          } catch {
            res.status(502).json({ ok: false, message: '导出服务无响应' })
          }
        })
      },
    ).on('error', (e) => {
      res.status(502).json({
        ok: false,
        message: e.code === 'ECONNREFUSED'
          ? '报告导出服务未启动（report_docx_service 未运行）'
          : e.message,
      })
    })
  })
}
