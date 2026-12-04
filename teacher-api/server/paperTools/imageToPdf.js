/**
 * server/paperTools/imageToPdf.js —— 图片试卷 → PDF
 *
 * 纯 JS 实现（pdf-lib + sharp），不依赖 Chromium / ffmpeg / LibreOffice。
 * 每张图片占一页 A4，自动按比例缩放并居中，留出页边距。
 *
 * 中文字体：pdf-lib 的标准字体（Helvetica）只支持 WinAnsi，编码不了中文，
 * 所以嵌入 assets/simhei.ttf（黑体）并注册 fontkit。
 * 字体做 subset 处理，只有用到的字形会写进 PDF，体积可控。
 *
 * 额外能力：
 *  - 页面方向自动判断（横图→横向 A4，纵图→纵向 A4）
 *  - 可选页码、首页标题
 *  - 指定纸张尺寸（A4 / A3 / A5 / Letter）
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import sharp from 'sharp'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require_ = createRequire(import.meta.url)
const FONT_PATH = process.env.PDF_CJK_FONT || path.join(__dirname, '../../assets/simhei.ttf')

/**
 * 加载 fontkit。
 * pdf-lib 1.17 依赖 fontkit ^1.1.0（fontkit 2.x 移除了 subset.encodeStream，API 不兼容），
 * 而 fontkit 1.x 是 CommonJS，ESM 下要用 createRequire 加载。
 */
function loadFontkit() {
  for (const id of ['@pdf-lib/fontkit', 'fontkit']) {
    try {
      const mod = require_(id)
      const fk = mod?.default && typeof mod.create === 'function' ? mod.default : mod
      if (typeof fk?.create === 'function') return fk
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error('fontkit 不可用，无法嵌入中文字体（请安装 fontkit@1.9.0）')
}

const PAPER_SIZES = {
  A4: { width: 595.28, height: 841.89 },
  A3: { width: 841.89, height: 1190.55 },
  A5: { width: 419.53, height: 595.28 },
  Letter: { width: 612, height: 792 },
}

const DEFAULT_MARGIN = 28 // pt

/** 字体加载结果缓存（进程内复用，避免重复读 9.7MB 文件） */
let _fontCache = null
let _fontLoadError = null

async function loadCjkFont(pdfDoc) {
  if (_fontCache) return _fontCache
  if (_fontLoadError) throw new Error(_fontLoadError)
  try {
    if (!fs.existsSync(FONT_PATH)) {
      throw new Error(`中文字体缺失：${FONT_PATH}`)
    }
    const bytes = fs.readFileSync(FONT_PATH)
    pdfDoc.registerFontkit(loadFontkit())
    _fontCache = await pdfDoc.embedFont(bytes, { subset: true })
    return _fontCache
  } catch (e) {
    _fontLoadError = '中文字体加载失败：' + (e?.message || '未知错误')
    throw new Error(_fontLoadError)
  }
}

/** 判断图片类型 */
function detectMime(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length > 4 && buf.slice(0, 4).toString('ascii') === 'RIFF') return 'image/webp'
  return 'image/png'
}

/** 去掉不能被字体编码的字符（避免整份 PDF 生成失败） */
function safeText(s) {
  return String(s ?? '')
    .replace(/[^\u0020-\u007E\u4E00-\u9FFF\u3000-\u303F\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B0-\u00FF]/g, '')
    .trim()
}

/**
 * 把若干张图片合成一个 PDF。
 * @param {Array<{base64:string, name?:string}>} images
 * @param {{paperSize?:string, margin?:number, pageNumbers?:boolean, title?:string}} options
 * @returns {Promise<{buffer: Buffer, pages: number, width: number, height: number}>}
 */
export async function imagesToPdf(images, options = {}) {
  const list = (images || []).filter((im) => im && im.base64)
  if (!list.length) throw new Error('请至少上传一张图片')

  const paperSize = PAPER_SIZES[options.paperSize] || PAPER_SIZES.A4
  const margin = Number.isFinite(options.margin) ? options.margin : DEFAULT_MARGIN

  const pdfDoc = await PDFDocument.create()
  // 字体必须在 addPage 之前准备好（字体对象与文档绑定）
  const cjkFont = await loadCjkFont(pdfDoc)
  const asciiFont = await pdfDoc.embedFont(StandardFonts.Helvetica)

  let added = 0
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    let raw
    try {
      raw = Buffer.from(String(item.base64), 'base64')
    } catch {
      throw new Error(`第 ${i + 1} 张图片数据无效`)
    }
    if (!raw.length) continue

    // 统一转成 PNG，拿到真实像素尺寸
    let imgBuf
    let meta
    try {
      const img = sharp(raw, { failOn: 'none' })
      meta = await img.metadata()
      imgBuf = await img.png({ quality: 90 }).toBuffer()
    } catch (e) {
      throw new Error(`第 ${i + 1} 张图片无法解析：${e?.message || '格式不支持'}`)
    }
    if (!meta?.width || !meta?.height) continue

    // 横图用横向页面，纵图用纵向页面
    const landscape = meta.width > meta.height
    const pageW = landscape ? paperSize.height : paperSize.width
    const pageH = landscape ? paperSize.width : paperSize.height

    const embedded = await pdfDoc.embedPng(imgBuf)
    const page = pdfDoc.addPage([pageW, pageH])

    // 按比例缩放并居中
    const availW = pageW - margin * 2
    const availH = pageH - margin * 2
    const scale = Math.min(availW / meta.width, availH / meta.height)
    const drawW = meta.width * scale
    const drawH = meta.height * scale
    const x = (pageW - drawW) / 2
    const y = (pageH - drawH) / 2

    page.drawImage(embedded, { x, y, width: drawW, height: drawH })

    // 页码
    if (options.pageNumbers) {
      const label = `${i + 1} / ${list.length}`
      const size = 9
      const textWidth = asciiFont.widthOfTextAtSize(label, size)
      page.drawText(label, {
        x: (pageW - textWidth) / 2,
        y: margin / 2,
        size,
        font: asciiFont,
        color: rgb(0.45, 0.45, 0.5),
      })
    }

    // 标题（首页页眉）
    if (i === 0 && options.title) {
      const title = safeText(options.title).slice(0, 40)
      if (title) {
        const size = 11
        let textWidth = 0
        try {
          textWidth = cjkFont.widthOfTextAtSize(title, size)
        } catch {
          textWidth = title.length * size * 0.6
        }
        page.drawText(title, {
          x: Math.max(margin, (pageW - textWidth) / 2),
          y: pageH - margin - size,
          size,
          font: cjkFont,
          color: rgb(0.2, 0.2, 0.25),
        })
      }
    }

    added++
  }

  if (!added) throw new Error('没有可用图片')

  const bytes = await pdfDoc.save()
  return {
    buffer: Buffer.from(bytes),
    pages: added,
    width: PAPER_SIZES[options.paperSize] ? PAPER_SIZES[options.paperSize].width : PAPER_SIZES.A4.width,
    height: PAPER_SIZES[options.paperSize] ? PAPER_SIZES[options.paperSize].height : PAPER_SIZES.A4.height,
  }
}

export { PAPER_SIZES, detectMime, loadCjkFont }
