/**
 * PDF → PNG（Node 服务端）
 *
 * 为什么需要：
 *   扫描版 PDF 答题卷如果直接把 PDF 字节 base64 后塞进
 *   `data:application/pdf;base64,...` 发给豆包 Ark，会被拒：
 *     InvalidParameter / Invalid base64 image_url
 *   （实测 Request id 02179... —— PDF 头是 "JVBERi0"，不是图片魔数）
 *   所以必须先把 PDF 每页渲染成真正的 PNG，再送视觉模型。
 *
 * 两套部署环境的差异（都已实测通过）：
 *   · 服务器 /var/teacher-api : pdfjs-dist 4.0.379 + canvas 2.11.2
 *   · 本地 E:\华祺云师AI        : pdfjs-dist 6.0.227 + @napi-rs/canvas
 *
 * 关键兼容点：
 *   1) pdfjs-dist v5+ 的 pdfjsLib 对象不可扩展 → CanvasFactory 必须在 import 之前
 *      通过 globalThis.DOMCanvasFactory 注入；
 *   2) workerSrc 必须是 file:// URL（Windows 绝对路径会报 "Unsupported ESM URL scheme"）；
 *   3) canvas 实现要按 canvas → @napi-rs/canvas 顺序探测。
 */
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { pathToFileURL, fileURLToPath } from 'url'

const require = createRequire(import.meta.url)

/** 候选 canvas 实现（按优先级） */
const CANVAS_PKGS = ['canvas', '@napi-rs/canvas']

/**
 * 根目录：本文件在 server/student/ 下 → 上溯两级到仓库根。
 * 必须用 fileURLToPath（URL.pathname 在中文路径下会乱码）。
 */
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

let cached = null

/** 探测可用的 canvas 实现 */
function resolveCanvas() {
  for (const pkg of CANVAS_PKGS) {
    try {
      const m = require(pkg)
      const createCanvas = m.createCanvas || m.default?.createCanvas
      if (typeof createCanvas === 'function') return { pkg, createCanvas }
    } catch {
      /* next */
    }
  }
  return null
}

/**
 * 构造 Node 端 CanvasFactory（pdfjs 在 Node 下渲染必需）
 */
function makeFactory(createCanvas) {
  return class NodeCanvasFactory {
    create(w, h) {
      const canvas = createCanvas(Math.ceil(w), Math.ceil(h))
      return { canvas, context: canvas.getContext('2d') }
    }
    reset(cc, w, h) {
      cc.canvas.width = w
      cc.canvas.height = h
    }
    destroy(cc) {
      cc.canvas.width = 0
      cc.canvas.height = 0
      cc.canvas = null
      cc.context = null
    }
  }
}

/**
 * 加载 pdfjs-dist legacy build（自动找到项目里的那份）
 */
async function loadPdfjs() {
  const candidates = [
    path.join(PROJECT_ROOT, 'node_modules/pdfjs-dist'),
    path.join(PROJECT_ROOT, '..', 'node_modules/pdfjs-dist'),
    path.join(PROJECT_ROOT, 'teacher-api', 'node_modules/pdfjs-dist'),
  ]
  for (const dir of candidates) {
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue
    const version = require(path.join(dir, 'package.json')).version
    const buildDir = path.join(dir, 'legacy/build')
    if (!fs.existsSync(path.join(buildDir, 'pdf.mjs'))) continue

    const canvasImpl = resolveCanvas()
    if (!canvasImpl) {
      throw new Error(
        'PDF 转图需要 canvas 依赖，但 canvas 与 @napi-rs/canvas 都没装。请执行 npm i canvas 或 npm i @napi-rs/canvas',
      )
    }

    // v5+ 必须在 import 之前注入，否则 pdfjsLib 对象不可扩展
    globalThis.DOMCanvasFactory = makeFactory(canvasImpl.createCanvas)

    const pdfjsLib = await import(pathToFileURL(path.join(buildDir, 'pdf.mjs')).href)
    const workerFile = path.join(buildDir, 'pdf.worker.mjs')
    if (fs.existsSync(workerFile)) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerFile).href
    }
    return { pdfjsLib, version, canvasPkg: canvasImpl.pkg }
  }
  throw new Error('未找到 pdfjs-dist，无法把 PDF 转成图片')
}

/**
 * 把 PDF buffer 渲染成逐页 PNG
 *
 * @param {Buffer} buffer PDF 字节
 * @param {object} opts
 * @param {number} opts.scale      缩放（2.0 ≈ 144DPI），默认 2
 * @param {number} opts.maxPages   最多渲染页数，默认 20
 * @param {string} opts.mimeType   输出 MIME，默认 image/png
 * @returns {Promise<Array<{base64:string, mimeType:string, name:string, width:number, height:number}>>}
 */
export async function pdfBufferToImages(buffer, opts = {}) {
  const { scale = 2, maxPages = 20, mimeType = 'image/png' } = opts

  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error('PDF 内容为空')
  }
  // PDF 魔数校验（%PDF-）
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('不是有效的 PDF 文件')
  }

  const { pdfjsLib, version, canvasPkg } = cached || (cached = await loadPdfjs())
  console.log(`[pdfToImages] pdfjs=${version} canvas=${canvasPkg}`)

  const data = new Uint8Array(buffer)
  const doc = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const totalPages = doc.numPages
  const pageCount = Math.min(totalPages, maxPages)

  const Factory = globalThis.DOMCanvasFactory
  const images = []

  try {
    for (let n = 1; n <= pageCount; n++) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale })
      const { canvas, context } = new Factory().create(viewport.width, viewport.height)

      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)

      try {
        await page.render({ canvasContext: context, viewport, canvas, intent: 'print' }).promise
      } catch (renderErr) {
        // 部分 PDF 色彩空间在 print intent 下报错，退回 display
        console.warn(`[pdfToImages] 第 ${n} 页 print 渲染失败，改用 display:`, renderErr?.message || renderErr)
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvasContext: context, viewport, canvas, intent: 'display' }).promise
      }

      const png = canvas.toBuffer('image/png')
      images.push({
        base64: png.toString('base64'),
        mimeType,
        name: `pdf-page-${n}.png`,
        width: canvas.width,
        height: canvas.height,
      })

      page.cleanup()
    }
  } finally {
    try {
      await doc.cleanup?.()
      await doc.destroy?.()
    } catch {
      /* ignore */
    }
  }

  console.log(`[pdfToImages] 渲染完成 ${images.length}/${totalPages} 页`)
  return images
}

/**
 * 判断 buffer 是否为 PDF
 */
export function isPdfBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 4 && buffer.subarray(0, 5).toString('latin1') === '%PDF-'
}

/**
 * 判断 buffer 是否为图片（按魔数，不看 mime 声明）
 */
export function isImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false
  const b = buffer
  // PNG: 89 50 4E 47
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true
  // JPEG: FF D8 FF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true
  // GIF: GIF8
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return true
  // WEBP: RIFF....WEBP
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return true
  // BMP: BM
  if (b[0] === 0x42 && b[1] === 0x4d) return true
  return false
}
