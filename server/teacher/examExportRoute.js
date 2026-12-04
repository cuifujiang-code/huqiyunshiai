/**
 * 试卷导出代理路由
 * POST /api/teacher/exam-export/docx
 *   → 转发到本机 Python 导出服务（127.0.0.1:8802）
 *   → 返回真 .docx（公式为 Word 原生 OMML，可双击编辑）
 *
 * 为什么需要代理：Python 导出服务只监听 127.0.0.1，不对外暴露；
 * 前端也不能直连（跨域 + 端口不一致）。由 Node 中转最稳。
 */
import http from 'node:http'

const PY_HOST = process.env.EXAM_EXPORT_HOST || '127.0.0.1'
const PY_PORT = Number(process.env.EXAM_EXPORT_PORT || 8802)
const TIMEOUT_MS = Number(process.env.EXAM_EXPORT_TIMEOUT_MS || 120000)

export function registerExamExportRoutes(app) {
  app.all('/api/teacher/exam-export/docx', async (req, res) => {
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, message: '仅支持 POST' })
    }

    // 收集请求体
    // ⚠️ 全局挂了 express.json({ limit: '100mb' })，body 已被解析消费，
    //    再 for await 读流会永远等不到结束 → 请求挂死。优先用 req.body。
    let payload
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
      payload = req.body
    } else {
      const chunks = []
      let size = 0
      for await (const c of req) {
        size += c.length
        if (size > 40 * 1024 * 1024) {
          return res.status(413).json({ success: false, message: '请求体过大' })
        }
        chunks.push(c)
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      try {
        payload = raw ? JSON.parse(raw) : {}
      } catch (e) {
        return res.status(400).json({ success: false, message: '请求体不是合法 JSON' })
      }
    }

    // 转发给 Python 服务
    const payloadText = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const pyReq = http.request(
      {
        host: PY_HOST,
        port: PY_PORT,
        path: '/export/docx',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payloadText),
        },
        timeout: TIMEOUT_MS,
      },
      (pyRes) => {
        const out = []
        pyRes.on('data', (d) => out.push(d))
        pyRes.on('end', () => {
          const buf = Buffer.concat(out)
          const ct = pyRes.headers['content-type'] || ''
          if (!ct.includes('wordprocessingml')) {
            // Python 侧返回了 JSON 错误
            let msg = '导出服务返回异常'
            try {
              const j = JSON.parse(buf.toString('utf8'))
              msg = j.error || j.message || msg
            } catch {
              msg = buf.toString('utf8').slice(0, 300)
            }
            console.error('[examExport] 导出失败:', msg)
            return res.status(pyRes.statusCode || 500).json({ success: false, message: msg })
          }
          res.setHeader('Content-Type', ct)
          res.setHeader(
            'Content-Disposition',
            pyRes.headers['content-disposition'] || 'attachment; filename="export.docx"',
          )
          if (pyRes.headers['x-formula-count']) {
            res.setHeader('X-Formula-Count', pyRes.headers['x-formula-count'])
          }
          res.status(200).send(buf)
        })
      },
    )

    pyReq.on('timeout', () => {
      pyReq.destroy(new Error('导出超时'))
    })
    pyReq.on('error', (err) => {
      console.error('[examExport] 无法连接导出服务:', err.message)
      res.status(503).json({
        success: false,
        message: `导出服务不可用（${PY_HOST}:${PY_PORT}）：${err.message}`,
      })
    })

    pyReq.write(payload)
    pyReq.end()
  })

  // 健康检查
  app.all('/api/teacher/exam-export/health', async (req, res) => {
    const pyReq = http.request(
      { host: PY_HOST, port: PY_PORT, path: '/health', method: 'GET', timeout: 5000 },
      (pyRes) => {
        const out = []
        pyRes.on('data', (d) => out.push(d))
        pyRes.on('end', () => {
          try {
            res.status(200).json(JSON.parse(Buffer.concat(out).toString('utf8')))
          } catch {
            res.status(200).json({ ok: true })
          }
        })
      },
    )
    pyReq.on('timeout', () => pyReq.destroy(new Error('timeout')))
    pyReq.on('error', (e) => res.status(503).json({ ok: false, error: e.message }))
    pyReq.end()
  })
}
