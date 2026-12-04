/**
 * 立体几何 GGB 复刻 —— HTTP 入口（节点 6 的对外形态）
 *
 *   POST /api/teacher/geometry/repro
 *        body: { imageBase64, text?, maxIter? }
 *        → { ok, passed, iterations, best:{ssim,chamfer,score,verdict}, preview(dataURL),
 *            pngUrl, ggbUrl, scriptUrl, script, schema, report[], trace[], note }
 *   GET  /api/teacher/geometry/repro/file/:run/:name   产物下载（仅本 run 目录内文件）
 *   GET  /api/teacher/geometry/repro/health            自检
 *
 * 鉴权：由全局 globalIdentityGuard 保证 req.identity.id 存在。
 */
import fs from 'node:fs'
import path from 'node:path'
import { runGgbRepro, ARTIFACT_DIR } from '../paperTools/ggbReproPipeline.js'

const SAFE = /^[A-Za-z0-9._-]+$/

function send(res, code, obj) {
  res.status(code).setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(obj))
}

export default async function geometryReproHandler(req, res) {
  const pathname = String(req.url || '').split('?')[0].replace(/\/$/, '')

  // ── 产物下载
  const fileMatch = pathname.match(/^\/api\/teacher\/geometry\/repro\/file\/([^/]+)\/([^/]+)$/)
  if (fileMatch) {
    const run = fileMatch[1]
    const name = fileMatch[2]
    if (!SAFE.test(run) || !SAFE.test(name)) return send(res, 400, { success: false, message: '非法文件名' })
    const p = path.join(ARTIFACT_DIR, run, name)
    if (!p.startsWith(ARTIFACT_DIR) || !fs.existsSync(p)) return send(res, 404, { success: false, message: '文件不存在' })
    const ext = path.extname(name).toLowerCase()
    const type = ext === '.png' ? 'image/png'
      : ext === '.ggb' ? 'application/vnd.geogebra.file'
        : ext === '.js' ? 'text/plain; charset=utf-8'
          : 'application/octet-stream'
    res.status(200).setHeader('Content-Type', type)
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}"`)
    fs.createReadStream(p).pipe(res)
    return
  }

  if (pathname.endsWith('/health')) {
    return send(res, 200, { success: true, service: 'geometry-repro', artifactDir: ARTIFACT_DIR })
  }

  if (req.method !== 'POST') return send(res, 405, { success: false, message: '仅支持 POST' })

  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const imageBase64 = body.imageBase64 || body.image || ''
  if (!imageBase64) return send(res, 400, { success: false, message: '缺少 imageBase64' })

  try {
    const result = await runGgbRepro({
      imageBase64,
      text: body.text || '',
      maxIter: body.maxIter,
    })
    return send(res, result.ok ? 200 : 200, { success: result.ok, ...result })
  } catch (e) {
    return send(res, 500, { success: false, message: `复刻失败：${e.message}` })
  }
}
