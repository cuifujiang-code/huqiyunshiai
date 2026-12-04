/**
 * DOCX → HTML 在线预览（服务端）
 *
 * 解决浏览器端预览的两个问题：
 *   1) MathType 公式是 WMF/EMF 光栅图，浏览器无法显示 → 渲染成一片「【公式】」占位
 *   2) 浏览器端 emf-converter 对 MathType 生成的 WMF 记录支持有限
 *
 * 服务端方案：
 *   docx → mammoth → HTML（公式位置替换为 token）
 *   公式优先走 LaTeX：MathType OLE 里的 MTEF 数据 → 结构化 LaTeX → KaTeX 渲染
 *     （与学科网阅读器一致：公式可重新排版、清晰、可复制）
 *   LaTeX 拿不到时降级：WMF/EMF → libwmf 转 SVG（矢量，清晰可缩放）
 */
import fs from 'fs/promises'
import path from 'path'
import os from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import AdmZip from 'adm-zip'

const execFileAsync = promisify(execFile)

/** MathType/Word 的公式图扩展名 */
const META_EXT = /\.(wmf|emf)$/i


/**
 * Symbol 字体 → Unicode 映射
 * MathType 的 WMF 大量使用 Symbol 字体表示希腊字母与数学符号，
 * 浏览器没有该字体，必须转成 Unicode 字符，否则显示为乱码/方块。
 */
const SYMBOL_MAP = {
  alpha: '\u03b1', beta: '\u03b2', gamma: '\u03b3', delta: '\u03b4', epsilon: '\u03b5',
  zeta: '\u03b6', eta: '\u03b7', theta: '\u03b8', iota: '\u03b9', kappa: '\u03ba',
  lambda: '\u03bb', mu: '\u03bc', nu: '\u03bd', xi: '\u03be', pi: '\u03c0',
  rho: '\u03c1', sigma: '\u03c3', tau: '\u03c4', upsilon: '\u03c5', phi: '\u03c6',
  chi: '\u03c7', psi: '\u03c8', omega: '\u03c9',
  Sigma: '\u03a3', Delta: '\u0394', Theta: '\u0398', Lambda: '\u039b', Xi: '\u039e',
  Pi: '\u03a0', Upsilon: '\u03a5', Phi: '\u03a6', Psi: '\u03a8', Omega: '\u03a9',
  leq: '\u2264', geq: '\u2265', neq: '\u2260', approx: '\u2248', equiv: '\u2261',
  propto: '\u221d', times: '\u00d7', div: '\u00f7', pm: '\u00b1', mp: '\u2213',
  minus: '\u2212', dot: '\u22c5', degree: '\u00b0', angle: '\u2220', perp: '\u22a5',
  parallel: '\u2225', infinity: '\u221e', partial: '\u2202', nabla: '\u2207',
  sum: '\u2211', prod: '\u220f', int: '\u222b', radical: '\u221a', bullet: '\u2022',
  clubsuit: '\u2663', diamondsuit: '\u2666', heartsuit: '\u2665', spadesuit: '\u2660',
  therefore: '\u2234', because: '\u2235', congruent: '\u2245', similar: '\u223c',
  simeq: '\u2243', arrowright: '\u2192', arrowleft: '\u2190', arrowdblright: '\u21d2',
  arrowdblleft: '\u21d0', arrowboth: '\u2194', arrowdblboth: '\u21d4', element: '\u2208',
  notelement: '\u2209', emptyset: '\u2205', intersection: '\u2229', union: '\u222a',
  logicaland: '\u2227', logicalor: '\u2228', logicalnot: '\u00ac', universal: '\u2200',
  existential: '\u2203', aleph: '\u2135', ell: '\u2026', emdash: '\u2014', endash: '\u2013',
}

/** 把 SVG 中 font-family:Symbol 的文本替换为 Unicode 字符 */
function mapSymbolFont(svg) {
  return svg.replace(/<text\b([^>]*)>([\s\S]*?)<\/text>/g, (full, attrs, text) => {
    if (!/font-family:\s*Symbol/i.test(attrs)) return full
    const mapped = text.replace(/[A-Za-z]+/g, (word) => {
      if (SYMBOL_MAP[word]) return SYMBOL_MAP[word]
      const lower = word[0]?.toLowerCase()
      const upper = word[0]?.toUpperCase()
      if (lower && SYMBOL_MAP[lower]) return SYMBOL_MAP[lower]
      if (upper && SYMBOL_MAP[upper]) return SYMBOL_MAP[upper]
      return word
    })
    const newAttrs = attrs.replace(/font-family:\s*Symbol\s*;?/i, 'font-family:serif;')
    return `<text${newAttrs}>${mapped}</text>`
  })
}

/**
 * WMF/EMF → SVG（libwmf 的 wmf2svg）
 * 输出是矢量文本，放进 HTML 后可无限缩放且不糊。
 */
export async function metaToSvg(buffer, ext) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wmf-'))
  const src = path.join(tmpDir, `f.${ext}`)
  const out = path.join(tmpDir, 'f.svg')
  try {
    await fs.writeFile(src, buffer)
    await execFileAsync('wmf2svg', ['--maxwidth=1200', src, '-o', out], { timeout: 15000 })
    const raw = await fs.readFile(out, 'utf8')
    // 去掉 SVG 头部的 DOCTYPE（内联到 HTML 时可能引起解析问题）
    let svg = raw.replace(/<\?xml[^>]*\?>/g, '').replace(/<!DOCTYPE[^>]*>/gs, '').trim()

    // Symbol 字体 → Unicode（MathType 专用字体浏览器没有）
    svg = mapSymbolFont(svg)

    // 独立 .svg 文件必须声明 xmlns，否则浏览器不识别为 SVG（加载失败）

    // wmf2svg 输出的是绝对像素尺寸（font-size 常在 200+），
    // 直接内联到 HTML 会巨大无比或缩成一团。
    // 做法：补 viewBox（保留原始坐标系）+ 用 em 设定显示高度，
    // 让浏览器按行高等比缩放，公式大小与正文协调。
    const dim = svg.match(/<svg\s+width="([\d.]+)"\s+height="([\d.]+)"/)
    if (dim) {
      const w = parseFloat(dim[1])
      const h = parseFloat(dim[2])
      if (w > 0 && h > 0) {
        // 高度归一：正文 15px、行高 1.9 → 行内公式约 1.05em
        const emHeight = 1.05
        svg = svg.replace(
          /<svg\s+width="[\d.]+"\s+height="[\d.]+"/,
          `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ` +
            `style="height:${emHeight}em;width:auto;max-width:100%;vertical-align:middle"`,
        )
      }
    }

    // 独立 .svg 文件必须声明 xmlns，否则浏览器不识别为 SVG（加载失败）
    const SVG_NS = "http://www.w3.org/2000/svg"
    if (!svg.includes("xmlns=" + String.fromCharCode(34) + SVG_NS + String.fromCharCode(34))) {
      svg = svg.replace(
        new RegExp('<svg' + String.fromCharCode(92) + 'b'),
        `<svg xmlns="${SVG_NS}"`,
      )
    }

    return svg
  } catch {
    return null
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

/** WMF/EMF → PNG（Pillow + libwmf，用于喂给视觉模型识别 LaTeX） */
export async function metaToPng(buffer, ext, width = 900) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wmf-'))
  const src = path.join(tmpDir, `f.${ext}`)
  try {
    await fs.writeFile(src, buffer)
    const svg = path.join(tmpDir, 'f.svg')
    await execFileAsync('wmf2svg', ['--maxwidth=' + width, src, '-o', svg], { timeout: 15000 })
    const svgText = await fs.readFile(svg, 'utf8')
    // 交给浏览器侧渲染最稳，但服务端没有 rsvg；改用 Pillow 直接读 WMF（需 libwmf 支持）
    const py = `
import base64, json, sys
from PIL import Image
from io import BytesIO
raw = base64.b64decode(sys.argv[1])
img = Image.open(BytesIO(raw))
img = img.convert('RGBA')
buf = BytesIO()
img.save(buf, format='PNG')
sys.stdout.write(base64.b64encode(buf.getvalue()).decode())
`
    const { stdout } = await execFileAsync('python3', ['-c', py, buffer.toString('base64')], { timeout: 20000 })
    return stdout.trim() ? Buffer.from(stdout.trim(), 'base64') : null
  } catch {
    return null
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

/** 解析 docx 的 rels，得到 rId → 媒体文件路径 */
function parseRels(zip) {
  const map = new Map()
  const entry = zip.getEntry('word/_rels/document.xml.rels')
  if (!entry) return map
  const xml = entry.getData().toString('utf8')
  const re = /<Relationship\b[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"[^>]*?\/>/g
  let m
  while ((m = re.exec(xml))) {
    map.set(m[1], m[2])
  }
  return map
}

/**
 * 只做「提取公式图 + 生成 HTML 骨架」这一步。
 * 公式 SVG 单独返回，调用方写入文件后可用 assetBase + formulaFileNames 二次拼装，
 * 避免内联导致 HTML 膨胀到 MB 级，也避免重复做 WMF 转换。
 */
export async function docxToPreviewHtml(buffer, opts = {}) {
  const zip = new AdmZip(buffer)
  const docEntry = zip.getEntry('word/document.xml')
  if (!docEntry) throw new Error('DOCX 缺少 word/document.xml')
  let xml = docEntry.getData().toString('utf8')
  const rels = parseRels(zip)

  // ---- 1) 把公式图替换为 token，同时收集公式图 ----
  const formulaSvgs = []      // 序号 → SVG 文本
  const formulaMeta = []      // 序号 → { ext, base64, mediaPath }
  let idx = 0

  // <w:object ...>（MathType OLE，含 v:imagedata 指向 WMF）与 <w:pict>
  const objRe = /<w:object[\s\S]*?<\/w:object>|<w:pict[\s\S]*?<\/w:pict>/g
  xml = xml.replace(objRe, (block) => {
    const idMatch = block.match(/r:id="(rId\d+)"/)
    const imgMatch = block.match(/r:id="(rId\d+)"/g)
    let target = null
    if (idMatch && rels.has(idMatch[1])) target = rels.get(idMatch[1])
    if (!target && imgMatch) {
      for (const s of imgMatch) {
        const rid = s.match(/rId\d+/)[0]
        if (rels.has(rid)) { target = rels.get(rid); break }
      }
    }
    if (!target) return block

    const entryPath = 'word/' + target.replace(/^\.\//, '')
    const mediaEntry = zip.getEntry(entryPath) || zip.getEntry(target)
    if (!mediaEntry) return block

    const data = mediaEntry.getData()
    const ext = path.extname(entryPath).replace('.', '').toLowerCase()
    if (!META_EXT.test(`.${ext}`)) return block

    const myIdx = idx++
    formulaSvgs.push(null)          // 占位，稍后填充
    formulaMeta.push({ ext, base64: data.toString('base64'), mediaPath: entryPath })
    return `<w:r><w:t xml:space="preserve">⟦M${myIdx}⟧</w:t></w:r>`
  })

  // ---- 2) 转换公式图为 SVG（skipFormulaConvert 时跳过，调用方会传入已转好的结果）
  //
  // 只转换「没有 LaTeX 替代」的公式 —— 有 LaTeX 的走 KaTeX 重排版，
  // 既省掉 libwmf 转换开销（每份卷 200+ 公式，能省几秒），效果也更好。
  const latexMap = opts.latexMap || null   // Map<mediaPath, latex>
  const hasLatex = (i) => {
    if (!latexMap) return false
    const mp = formulaMeta[i]?.mediaPath
    return !!(mp && latexMap.get(mp))
  }

  if (!opts.skipFormulaConvert) {
    for (let i = 0; i < formulaMeta.length; i++) {
      if (hasLatex(i)) { formulaSvgs[i] = null; continue }
      const f = formulaMeta[i]
      const buf = Buffer.from(f.base64, 'base64')
      formulaSvgs[i] = await metaToSvg(buf, f.ext)
    }
  } else if (opts.prebuiltSvgs) {
    for (let i = 0; i < formulaMeta.length; i++) formulaSvgs[i] = opts.prebuiltSvgs[i] ?? null
  }

  // ---- 3) mammoth → HTML ----
  const mammoth = (await import('mammoth')).default
  const newZip = new AdmZip()
  for (const e of zip.getEntries()) {
    if (e.entryName === 'word/document.xml') {
      newZip.addFile(e.entryName, Buffer.from(xml, 'utf8'))
    } else {
      newZip.addFile(e.entryName, e.getData())
    }
  }
  const newBuffer = await newZip.toBuffer()

  const result = await mammoth.convertToHtml(
    { buffer: newBuffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        try {
          const buf = await image.read('base64')
          const contentType = image.contentType || 'image/png'
          if (/wmf|emf/i.test(contentType)) {
            // 理论上已被上面的 token 替换走到这里；兜底也渲染成 SVG
            const ext = /emf/i.test(contentType) ? 'emf' : 'wmf'
            const svg = await metaToSvg(Buffer.from(buf, 'base64'), ext)
            if (svg) return { src: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }
            return { src: '' }
          }
          return { src: `data:${contentType};base64,${buf}` }
        } catch {
          return { src: '' }
        }
      }),
    },
  )

  // ---- 4) token → 公式 ----
  // 优先用 LaTeX（KaTeX 渲染，可重新排版、与正文协调），拿不到才用 SVG
  let html = result.value || '<p>（空文档）</p>'
  let latexCount = 0
  let svgCount = 0
  html = html.replace(/⟦M(\d+)⟧/g, (_, n) => {
    const i = parseInt(n, 10)
    const latex = latexMap?.get(formulaMeta[i]?.mediaPath)
    if (latex) {
      latexCount++
      // LaTeX 里的 & （array 列分隔符）、< > 必须做 HTML 转义，
      // 否则 DOMParser 会把 & 当实体起始、把 < 当标签，KaTeX 就乱了。
      const safe = latex
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
      return `<span class="paper-formula-tex">$${safe}$</span>`
    }
    const svg = formulaSvgs[i]
    if (!svg) return '<span class="paper-formula-ph">【公式】</span>'
    svgCount++
    const fileName = opts.formulaFileNames?.[i]
    const url = fileName
      ? `${opts.assetBase}/${fileName}`
      : `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
    return `<img class="paper-docx-formula" src="${url}" alt="公式" loading="lazy" />`
  })

  // ---- 5) 公式 LaTeX（若已提供）→ KaTeX 可渲染的 $...$ ----
  if (opts.latexMap && opts.latexMap.size) {
    html = html.replace(/⟦L(\d+)⟧/g, (_, n) => {
      const latex = opts.latexMap.get(parseInt(n, 10))
      return latex ? `$${latex}$` : '<span class="paper-formula-ph">【公式】</span>'
    })
  }

  // 图片加 class，便于前端统一样式
  html = html.replace(/<img(?![^>]*class=)/gi, '<img class="paper-docx-img"')
  return {
    html,
    formulaCount: formulaMeta.length,
    formulaSvgs: formulaSvgs.filter(Boolean),
    latexCount,
    svgCount,
  }
}

