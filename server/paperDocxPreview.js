/**
 * DOCX 在线预览 API（挂在 paperRoute 上）
 *
 * GET /api/papers/:id/docx-preview?userId=xxx
 *   → 服务端把 docx 转成 HTML
 *     公式优先走 LaTeX（MathType OLE 的 MTEF → LaTeX → KaTeX 重新排版）
 *     拿不到 LaTeX 的降级成矢量 SVG
 */
import fs from 'fs/promises'
import path from 'path'
import { docxToPreviewHtml } from './teacher/docxPreviewServer.js'
import { getPaperById } from './teacher/paperStore.js'
import { readLocalFile } from './storageLocal.js'

/** file_url → 本地磁盘路径 */
function localPathFromUrl(fileUrl) {
  if (!fileUrl) return null
  const marker = '/storage/'
  const idx = String(fileUrl).indexOf(marker)
  if (idx < 0) return null
  const rel = String(fileUrl).slice(idx + marker.length).split('?')[0]
  return path.join('/var/teacher-api/storage', rel)
}

/** 简单内存缓存（同一份试卷反复打开不重复解析） */
const CACHE = new Map()
const CACHE_TTL = 10 * 60 * 1000

function cacheGet(key) {
  const hit = CACHE.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > CACHE_TTL) {
    CACHE.delete(key)
    return null
  }
  return hit.value
}

function cacheSet(key, value) {
  if (CACHE.size > 200) CACHE.delete(CACHE.keys().next().value)
  CACHE.set(key, { at: Date.now(), value })
}

/** LaTeX 提取服务（Python，解析 MathType MTEF） */
const LATEX_SERVICE = process.env.FORMULA_LATEX_URL || 'http://127.0.0.1:8801'
const LATEX_TIMEOUT_MS = Number(process.env.FORMULA_LATEX_TIMEOUT_MS || 60000)

/**
 * 调 Python 服务，把 docx 里的 MathType 公式解析成 LaTeX。
 * 返回 Map<mediaPath, latex>；服务不可用时返回空 Map（降级到 SVG）。
 */
async function fetchLatexMap(buffer) {
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), LATEX_TIMEOUT_MS)
    const res = await fetch(`${LATEX_SERVICE}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buffer,
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    if (!res.ok) {
      console.warn('[docx-preview] LaTeX 服务返回', res.status)
      return new Map()
    }
    const data = await res.json()
    if (!data?.map) return new Map()
    const map = new Map()
    for (const [k, v] of Object.entries(data.map)) {
      if (v) map.set(k, v)
    }
    return map
  } catch (e) {
    // 服务未启动/超时 → 降级到 SVG，不影响预览
    console.warn('[docx-preview] LaTeX 服务不可用，改用 SVG:', e.message)
    return new Map()
  }
}

export function registerDocxPreviewRoutes(app) {
  // DOCX → HTML 预览
  app.get('/api/papers/:id/docx-preview', async (req, res) => {
    try {
      const userId = req.query.userId || req.query.teacherId || ''
      const paper = await getPaperById(req.params.id, userId)
      if (!paper) return res.status(404).json({ success: false, message: '试卷不存在' })

      const ext = String(paper.file_type || '').toLowerCase()
      if (!['docx', 'doc', 'wps'].includes(ext)) {
        return res.status(400).json({ success: false, message: '仅支持 Word 文档预览' })
      }

      const cacheKey = `docx:${paper.id}:${paper.file_size || ''}`
      const cached = cacheGet(cacheKey)
      if (cached) return res.json({ success: true, ...cached, cached: true })

      const localPath = localPathFromUrl(paper.file_url)
      if (!localPath) {
        return res.status(400).json({ success: false, message: '试卷文件地址无法解析' })
      }
      const buffer = await fs.readFile(localPath)

      // 公式 LaTeX（MathType MTEF → LaTeX），拿不到就降级 SVG
      const latexMap = await fetchLatexMap(buffer)

      // 公式 SVG 写成独立文件，HTML 用 <img src> 引用
      // （内联会让 HTML 膨胀到 2MB，写文件后只有几十 KB）
      const stamp = Date.now().toString(36)
      const dir = `/var/teacher-api/storage/preview-assets/${paper.id}`
      const assetBase = `https://huqiyunshiai.online/storage/preview-assets/${paper.id}`

      // 第一遍：解析出公式 SVG（此时还不知道文件名，先用 base64 占位）
      const first = await docxToPreviewHtml(buffer, { assetBase: '', latexMap })
      const count = first.formulaSvgs?.length || 0
      const names = Array.from({ length: count }, (_, i) => `f${i}-${stamp}.svg`)

      await fs.mkdir(dir, { recursive: true })
      for (let i = 0; i < count; i++) {
        await fs.writeFile(path.join(dir, names[i]), first.formulaSvgs[i], 'utf8')
      }
      // 清理本卷的历史版本公式图（只留最新一批）
      const keep = new Set(names)
      for (const old of await fs.readdir(dir)) {
        if (!keep.has(old)) await fs.rm(path.join(dir, old), { force: true })
      }

      // 第二遍：复用已转好的 SVG（跳过重复转换），只重拼 HTML
      const second = await docxToPreviewHtml(buffer, {
        assetBase,
        formulaFileNames: names,
        skipFormulaConvert: true,
        prebuiltSvgs: first.formulaSvgs,
        latexMap,
      })
      const payload = {
        html: second.html,
        formulaCount: second.formulaCount,
        latexCount: second.latexCount,
        svgCount: second.svgCount,
        title: paper.title,
        assetBase,
        formulaFiles: count,
      }
      cacheSet(cacheKey, payload)
      return res.json({ success: true, ...payload })
    } catch (e) {
      console.error('[docx-preview] 失败:', e.message)
      return res.status(500).json({ success: false, message: e.message })
    }
  })
}
