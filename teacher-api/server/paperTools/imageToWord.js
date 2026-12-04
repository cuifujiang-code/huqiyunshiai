/**
 * server/paperTools/imageToWord.js —— 图片试卷 → Word（.docx）
 *
 * 商业化要求（2026-11-27 重构）：
 *  1. 不再把裸 LaTeX（`\frac{\sin C}{2}`）当正文塞进 Word —— 老师看到的是乱码。
 *  2. 文本区调用 report_docx_service.py（pandoc）生成 **Word 原生 OMML 公式**，
 *     公式可双击编辑，和教辅书工坊完全一致。
 *  3. 版面区嵌入 **经过图像处理的高清原图**（去红笔手写 / 去灰底 / 增强对比），
 *     保留原卷版式；同时可附原始图片作为校对参考。
 *  4. pandoc 服务不可用时降级为本地 JSZip 生成器，但仍会把 LaTeX 转成可读文本，
 *     绝不再暴露 `$...$` 源码。
 */
import JSZip from 'jszip'
import http from 'node:http'
import { normalizeExamMarkdown } from './markdownCleaner.js'

const EMU_PER_INCH = 914400
const MAX_W_EMU = Math.round(6.2 * EMU_PER_INCH)   // A4 去掉 2*1134 twip 页边距后的可用宽度
const MAX_H_EMU = Math.round(9.4 * EMU_PER_INCH)
// 试卷配图统一约束（对应前端 CSS max-width:80% / max-height:200px）：
// 80% 版心宽 ≈ 5.23in；200px @96dpi ≈ 2.083in
const MAX_FIG_W_EMU = Math.round(5.23 * EMU_PER_INCH)
const MAX_FIG_H_EMU = Math.round((200 / 96) * EMU_PER_INCH)

/** XML 转义 */
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', lambda: 'λ',
  mu: 'μ', pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω', Alpha: 'Α', Beta: 'Β',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Omega: 'Ω',
}

/** 降级路径：把 LaTeX 转成可读近似文本，保证不出现裸命令 */
function latexToReadable(text) {
  return String(text ?? '')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\\(?:dfrac|tfrac|frac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
    .replace(/\\(?:mathrm|mathbf|mathbb|text|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\left|\\right/g, '')
    .replace(/\\(?:sin|cos|tan|log|ln|lim)/g, (m) => m.slice(1))
    .replace(/\\([A-Za-z]+)/g, (m, name) => GREEK[name] ?? '')
    .replace(/[{}]/g, '')
    .replace(/\^\s*([A-Za-z0-9])/g, '^$1')
    .replace(/\\\s/g, ' ')
}

/** 构造纯文本段落（仅降级路径使用） */
function paragraph(text, opts = {}) {
  const { bold = false, size = 24, align = 'left', color = '000000', spacingAfter = 120 } = opts
  const rPr = `<w:rPr>${bold ? '<w:b/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>`
  const safe = esc(latexToReadable(text)).replace(/\n/g, '</w:t><w:br/><w:t xml:space="preserve">')
  return `<w:p><w:pPr><w:jc w:val="${align}"/><w:spacing w:after="${spacingAfter}" w:line="320" w:lineRule="auto"/></w:pPr><w:r>${rPr}<w:t xml:space="preserve">${safe}</w:t></w:r></w:p>`
}

// ---------------------------------------------------------------------------
// pandoc(OMML) 文档：调用本机 report_docx_service.py，公式生成 Word 原生格式
// ---------------------------------------------------------------------------
function requestOmmlDocx(markdown, title, options = {}) {
  const payload = Buffer.from(
    JSON.stringify({
      markdown,
      filename: `${title || '试卷'}.docx`,
      layout: options.layout || {},
      ...(options.referenceDoc ? { referenceDoc: options.referenceDoc } : {}),
    }),
    'utf8',
  )
  const host = process.env.REPORT_DOCX_HOST || '127.0.0.1'
  const port = Number(process.env.REPORT_DOCX_PORT || 8803)
  const timeout = Number(process.env.REPORT_DOCX_TIMEOUT_MS || 60000)

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host, port, path: '/export/docx', method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(payload.length),
        },
        timeout,
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          if (res.statusCode && res.statusCode >= 300) {
            return reject(new Error(`OMML 服务返回 ${res.statusCode}: ${buf.toString('utf8').slice(0, 300)}`))
          }
          if (!buf.length || buf[0] !== 0x50) return reject(new Error('OMML 服务返回的不是 docx 文件'))
          // ★ 公式保真检测：pandoc 对复杂 LaTeX 会静默降级为普通文本，
          //   靠响应头比对「输入公式段数」与「输出 OMML 公式数」识别。
          resolve({
            buf,
            mathInput: Number(res.headers['x-omml-math-input'] || 0),
            mathOutput: Number(res.headers['x-omml-math-output'] || 0),
          })
        })
      },
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('OMML 服务超时')))
    req.end(payload)
  })
}

function detectExt(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpeg'
  if (buf.slice(0, 4).toString('ascii') === 'RIFF') return 'jpeg'
  return 'png'
}

/**
 * 图片预处理：去红笔手写、去灰底、增强对比。
 * 黑色手写笔迹无法与印刷体可靠区分，因此只做保守的亮度/对比归一化；
 * 红色批改笔迹（最常见）按像素判据直接洗白。
 */
async function prepareImage(base64, { clean = true } = {}) {
  const sharp = (await import('sharp')).default
  const raw = Buffer.from(String(base64), 'base64')
  if (!raw.length) return null
  const img = sharp(raw, { failOn: 'none' }).rotate()

  if (!clean) {
    const m = await img.metadata()
    return { buf: raw, ext: detectExt(raw), width: m.width || 1600, height: m.height || 2200 }
  }

  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2]
    // 红笔：红色通道显著高于绿/蓝，且不是纯灰阶
    if (r > 120 && r - g > 28 && r - b > 28 && r > g * 1.18 && r > b * 1.18) {
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255
    }
  }
  const buf = await sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .linear(1.06, -6)      // 轻微提对比、压灰底
    .png({ compressionLevel: 6 })
    .toBuffer()
  return { buf, ext: 'png', width: info.width, height: info.height }
}

/** 生成一张内嵌图片的 Word 段落（EMU 尺寸已修正） */
function imageParagraph(rid, id, widthPx, heightPx, label, maxWidthEmu = MAX_W_EMU, maxHeightEmu = MAX_H_EMU) {
  // px → EMU（96dpi），再等比缩放到上限；只缩小不放大，小图保持原始尺寸
  const pxToEmu = EMU_PER_INCH / 96
  const naturalW = Math.max(1, (widthPx || 1600) * pxToEmu)
  const naturalH = Math.max(1, (heightPx || 2200) * pxToEmu)
  const scale = Math.min(1, maxWidthEmu / naturalW, maxHeightEmu / naturalH)
  const cx = Math.max(1, Math.round(naturalW * scale))
  const cy = Math.max(1, Math.round(naturalH * scale))
  return `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="120"/></w:pPr><w:r><w:drawing>
<wp:inline distT="0" distB="0" distL="0" distR="0">
<wp:extent cx="${cx}" cy="${cy}"/>
<wp:docPr id="${id}" name="${esc(label || '试卷原图')}"/>
<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(label || '试卷原图')}"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="${rid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

/** 往 pandoc 生成的 docx 中追加图片段落与关系 */
async function appendImagesToOmmlDocx(docxBuffer, images, { clean = true, includeOriginal = false } = {}) {
  const zip = await JSZip.loadAsync(docxBuffer)
  const relsPath = 'word/_rels/document.xml.rels'
  const docPath = 'word/document.xml'
  const typesPath = '[Content_Types].xml'
  if (!zip.file(docPath)) throw new Error('OMML 文档缺少 word/document.xml')

  let relsXml = zip.file(relsPath) ? await zip.file(relsPath).async('string') : ''
  if (!relsXml) {
    relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'
  }
  let docXml = await zip.file(docPath).async('string')
  let typesXml = zip.file(typesPath) ? await zip.file(typesPath).async('string') : ''

  // 避免与 pandoc 自带的 rId 冲突
  const usedIds = new Set([...relsXml.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]))
  let seq = 1
  const nextRid = () => {
    let rid
    do { rid = `rIdPaperImg${seq++}` } while (usedIds.has(rid))
    usedIds.add(rid)
    return rid
  }

  const additions = []
  const relations = []

  const addOne = async (im, label, doClean) => {
    const prep = await prepareImage(im.base64, { clean: doClean })
    if (!prep) return
    const rid = nextRid()
    const mediaName = `word/media/paper_${seq}_${Date.now()}.${prep.ext}`
    zip.file(mediaName, prep.buf)
    relations.push(
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${mediaName.replace('word/', '')}"/>`,
    )
    additions.push(imageParagraph(rid, seq, prep.width, prep.height, label))
  }

  for (let i = 0; i < images.length; i++) {
    await addOne(images[i], `第${i + 1}页 · 去手写增强图`, clean)
  }
  if (includeOriginal) {
    for (let i = 0; i < images.length; i++) {
      await addOne(images[i], `第${i + 1}页 · 原图`, false)
    }
  }

  for (const ext of ['png', 'jpeg']) {
    if (typesXml && !typesXml.includes(`Extension="${ext}"`)) {
      typesXml = typesXml.replace(
        /<\/Types>/,
        `<Default Extension="${ext}" ContentType="image/${ext === 'jpeg' ? 'jpeg' : 'png'}"/></Types>`,
      )
    }
  }
  if (typesXml) zip.file(typesPath, typesXml)

  // 插到 sectPr 之前，保证页眉页脚/分节设置仍在最后
  const idx = docXml.lastIndexOf('<w:sectPr')
  if (idx >= 0) docXml = docXml.slice(0, idx) + additions.join('') + docXml.slice(idx)
  else docXml = docXml.replace(/<\/w:body>/, additions.join('') + '</w:body>')
  zip.file(docPath, docXml)

  if (relations.length) {
    const close = '</Relationships>'
    const at = relsXml.lastIndexOf(close)
    relsXml = at >= 0
      ? relsXml.slice(0, at) + relations.join('') + relsXml.slice(at)
      : relsXml + relations.join('')
    zip.file(relsPath, relsXml)
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

// ---------------------------------------------------------------------------
// 降级路径：pandoc 不可用时，至少不暴露裸 LaTeX
// ---------------------------------------------------------------------------
async function buildFallbackDocx(content, meta) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  )
  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="SimSun"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
  )

  const body = []
  if (meta.title) body.push(paragraph(meta.title, { bold: true, size: 32, align: 'center' }))
  body.push(paragraph('—— 题目文字（可编辑，公式已转为可读文本）——', { bold: true, color: '1f4fd0' }))
  for (const line of String(content.ocrText || '').split(/\r?\n/)) {
    if (line.trim()) body.push(paragraph(line, { size: 23 }))
  }

  const rels = ['<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>']
  let seq = 1
  for (const im of (meta.images || [])) {
    const prep = await prepareImage(im.base64, { clean: meta.clean !== false })
    if (!prep) continue
    const rid = `rIdFallback${seq}`
    const mediaName = `word/media/fallback_${seq}.${prep.ext}`
    zip.file(mediaName, prep.buf)
    rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fallback_${seq}.${prep.ext}"/>`)
    body.push(imageParagraph(rid, seq, prep.width, prep.height, `第${seq}页`))
    seq++
  }
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`)
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`,
  )
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/**
 * 生成 docx
 * @param {{ocrText?:string, markdown?:string, sections?:[]}} content
 * @param {{images?:[], title?:string, subject?:string, clean?:boolean, includeOriginal?:boolean}} meta
 */
export async function buildDocx(content = {}, meta = {}) {
  const images = (meta.images || []).filter((im) => im?.base64)
  const clean = meta.clean !== false
  const includeOriginal = !!meta.includeOriginal
  const markdown = String(content.markdown || '').trim()

  if (markdown) {
    try {
      const omml = await requestOmmlDocx(markdown, meta.title)
      const lost = omml.mathInput > 0 && omml.mathOutput < omml.mathInput
      if (lost) {
        // ★ 商业承诺：公式转换不完整时，宁可交付高保真原图，也不能把
        //   \begin{cases} / \frac{...} 这类裸 LaTeX 残骸塞进 Word 给用户。
        console.warn('[imageToWord] 检测到公式降级，切换为高保真原图交付', {
          mathInput: omml.mathInput, mathOutput: omml.mathOutput,
        })
        if (images.length) return buildImageOnlyDocx(images, meta, clean)
      }
      const merged = await appendImagesToOmmlDocx(omml.buf, images, { clean, includeOriginal })
      console.log('[imageToWord] OMML 文档生成成功', {
        bytes: merged.length, images: images.length,
        mathInput: omml.mathInput, mathOutput: omml.mathOutput,
      })
      return merged
    } catch (e) {
      console.warn('[imageToWord] pandoc OMML 不可用，降级处理：', e?.message)
      if (images.length) return buildImageOnlyDocx(images, meta, clean)
    }
  }
  return images.length
    ? buildImageOnlyDocx(images, meta, clean)
    : buildFallbackDocx(content, meta)
}

/**
 * 高保真原图交付：当公式无法可靠转成 OMML 时，只嵌入经过预处理的高清原图，
 * 不输出任何 OCR 文本 —— 避免乱码污染交付物。原图仍可作为校对参考附上。
 */
async function buildImageOnlyDocx(images, meta = {}, clean = true) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  )
  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="SimSun"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
  )

  const body = []
  if (meta.title) body.push(paragraph(meta.title, { bold: true, size: 32, align: 'center' }))
  body.push(paragraph('—— 复杂公式已按高保真原图嵌入，可直接打印或手工编辑 ——', {
    bold: true, color: '1f4fd0', size: 21,
  }))

  const rels = ['<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>']
  let seq = 1
  const addOne = async (im, label, doClean) => {
    const prep = await prepareImage(im.base64, { clean: doClean })
    if (!prep) return
    const rid = `rIdHiFi${seq}`
    const mediaName = `word/media/hifi_${seq}_${Date.now()}.${prep.ext}`
    zip.file(mediaName, prep.buf)
    rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaName.replace('word/', '')}"/>`)
    body.push(imageParagraph(rid, seq, prep.width, prep.height, label))
    seq++
  }
  for (let i = 0; i < images.length; i++) {
    await addOne(images[i], `第${i + 1}页 · 高保真原图`, clean)
  }
  if (meta.includeOriginal) {
    for (let i = 0; i < images.length; i++) {
      await addOne(images[i], `第${i + 1}页 · 未处理原图`, false)
    }
  }

  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`,
  )
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`,
  )
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

// ---------------------------------------------------------------------------
// 结构化原卷（2026-11-27 换芯）：Markdown → OMML + 精准图形占位替换
// ---------------------------------------------------------------------------

/** 去掉 pandoc 可能残留的裸 LaTeX —— 宁可留白提示，也不让源码出现在 Word 里 */
function sanitizeMathResidue(docXml) {
  let removed = 0
  const warning = '（公式识别失败，请核对原图）'
  const out = docXml.replace(
    /(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g,
    (_all, open, rawText) => {
      const t = String(rawText || '')
      const looksLikeLatex = /\\(?:frac|dfrac|tfrac|sqrt|begin|end|left|right|mathrm|mathbf|mathbb|text|overset|sum|int|lim|sin|cos|tan|alpha|beta|pi)/.test(t)
        || /\$\$/.test(t) || (/\$[^$]+\$/.test(t) && /[\\{}_^]/.test(t))
      if (!looksLikeLatex) return _all
      removed++
      return `${open}${esc(warning)}</w:t>`
    },
  )
  return { docXml: out, removed }
}

async function readTextFromZip(zipBuffer, path) {
  const zip = await JSZip.loadAsync(zipBuffer)
  return zip.file(path).async('string')
}

async function writeTextToZip(zipBuffer, path, text) {
  const zip = await JSZip.loadAsync(zipBuffer)
  zip.file(path, text)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/**
 * 把 Markdown 里的 [[FIG:id]] 段落替换为从原图精确裁切出的几何图形。
 */
async function injectFiguresIntoDocx(docxBuffer, figures = []) {
  const zip = await JSZip.loadAsync(docxBuffer)
  const docPath = 'word/document.xml'
  const relsPath = 'word/_rels/document.xml.rels'
  const typesPath = '[Content_Types].xml'
  if (!zip.file(docPath)) throw new Error('OMML 文档缺少 word/document.xml')

  let docXml = await zip.file(docPath).async('string')
  let relsXml = zip.file(relsPath) ? await zip.file(relsPath).async('string') : ''
  let typesXml = zip.file(typesPath) ? await zip.file(typesPath).async('string') : ''
  const usedIds = new Set([...relsXml.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]))
  let seq = 1
  const nextRid = () => {
    let rid
    do { rid = `rIdPaperFig${seq++}` } while (usedIds.has(rid))
    usedIds.add(rid)
    return rid
  }
  const relations = []
  const missing = []

  for (const fig of figures) {
    if (!fig?.id) continue
    // ★ 必须按 id 精确匹配：早期用 \[\[FIG:[^\]]+\]\] 会命中“第一个占位段落”，
    //   导致多图试卷里第 N 题的图被塞到第 1 题下面（图与题目错位的根因）。
    const escFigId = String(fig.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const paragraphRx = new RegExp(
      `<w:p(?:\\s[^>]*)?>(?:(?!</w:p>)[\\s\\S])*?\\[\\[FIG:${escFigId}\\]\\](?:(?!</w:p>)[\\s\\S])*?</w:p>`,
    )
    const target = docXml.match(paragraphRx)
    const dataUrl = String(fig.dataUrl || '')
    let buf = null
    if (dataUrl.startsWith('data:image/')) {
      buf = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
    } else if (/^https?:\/\//i.test(dataUrl)) {
      // ★ DSL 渲染图 / 回填图可能以 URL 形式交付，下载后同样做 wp:inline 嵌入
      try {
        const resp = await fetch(dataUrl, { signal: AbortSignal.timeout(15000) })
        if (resp.ok) buf = Buffer.from(await resp.arrayBuffer())
      } catch { /* 下载失败走留白警告 */ }
    }
    if (!buf) {
      missing.push(fig.id)
      if (target) {
        docXml = docXml.replace(paragraphRx, `<w:p><w:r><w:rPr><w:color w:val="999999"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">（图形 ${esc(fig.id)} 提取失败，已留白，请核对原图）</w:t></w:r></w:p>`)
      }
      continue
    }
    let width = 1200
    let height = 800
    try {
      const sharp = (await import('sharp')).default
      const meta = await sharp(buf, { failOn: 'none' }).metadata()
      width = meta.width || width
      height = meta.height || height
    } catch { /* 元数据失败时使用默认比例 */ }

    // ★ 黑底图拒收：表情包/图标常为黑底反色，试卷配图必须是白底
    try {
      const sharp = (await import('sharp')).default
      const { data, info } = await sharp(buf, { failOn: 'none' })
        .resize(64, 64, { fit: 'inside' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const total = info.width * info.height
      let dark = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 40 && data[i + 1] < 40 && data[i + 2] < 40 && data[i + 3] > 200) dark += 1
      }
      if (total > 0 && dark / total > 0.5) {
        missing.push(`${fig.id}（黑底图，疑似表情/图标）`)
        if (target) {
          docXml = docXml.replace(
            paragraphRx,
            '<w:p><w:r><w:rPr><w:color w:val="999999"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">（原图为黑底图标/表情，已省略）</w:t></w:r></w:p>',
          )
        }
        continue
      }
    } catch { /* 像素检测失败时不阻断出卷 */ }

    // ★ 表情包/图标拒收：过小的图基本是水印、小黄人表情或图标，不属于题目配图
    if (width < 100 && height < 100 && fig.source !== 'qr') {
      missing.push(`${fig.id}（尺寸过小，疑似表情/图标）`)
      if (target) {
        docXml = docXml.replace(
          paragraphRx,
          '<w:p><w:r><w:rPr><w:color w:val="999999"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">（原图尺寸过小，疑似表情或图标，已省略）</w:t></w:r></w:p>',
        )
      }
      continue
    }

    // ★ 整页截图拒收：极高且窄长的图基本是整页扫描/截图，插入后必然撑破版面
    if (height >= 2400 && height / Math.max(1, width) >= 1.35) {
      missing.push(`${fig.id}（疑似整页截图）`)
      if (target) {
        docXml = docXml.replace(
          paragraphRx,
          '<w:p><w:r><w:rPr><w:color w:val="999999"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">（原图疑似整页截图，已按版面规范省略，请核对原卷）</w:t></w:r></w:p>',
        )
      }
      continue
    }

    const rid = nextRid()
    const ext = detectExt(buf)
    const mediaName = `word/media/fig_${seq}_${Date.now()}.${ext}`
    zip.file(mediaName, buf)
    relations.push(
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${mediaName.replace('word/', '')}"/>`,
    )
    // 二维码 1.25in 固定；几何图统一 80% 版心宽 + 200px 高上限
    const maxWidth = fig.source === 'qr' ? Math.round(1.25 * EMU_PER_INCH) : MAX_FIG_W_EMU
    const xml = imageParagraph(rid, seq, width, height, fig.caption || '几何图形', maxWidth, MAX_FIG_H_EMU)
    // AI 矢量重绘图附一行极淡灰字：展示技术肌肉的同时，明确提示人工核对
    const noteXml = fig.source === 'redrawn'
      ? `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="120"/></w:pPr><w:r><w:rPr><w:color w:val="B0B0B0"/><w:sz w:val="15"/></w:rPr><w:t xml:space="preserve">* AI 重绘，请核对${String(fig.note || '').includes('虚实线') ? '虚实线' : ''}</w:t></w:r></w:p>`
      : ''
    const block = xml + noteXml
    if (target) docXml = docXml.replace(paragraphRx, block)
    else {
      const idx = docXml.lastIndexOf('<w:sectPr')
      if (idx >= 0) docXml = docXml.slice(0, idx) + block + docXml.slice(idx)
      else docXml = docXml.replace(/<\/w:body>/, block + '</w:body>')
      missing.push(`${fig.id}（占位未找到，已追加到文末）`)
    }
  }

  for (const ext of ['png', 'jpeg']) {
    if (typesXml && !typesXml.includes(`Extension="${ext}"`)) {
      typesXml = typesXml.replace(/<\/Types>/, `<Default Extension="${ext}" ContentType="image/${ext === 'jpeg' ? 'jpeg' : 'png'}"/></Types>`)
    }
  }
  if (typesXml) zip.file(typesPath, typesXml)
  zip.file(docPath, docXml)
  if (relations.length) {
    const close = '</Relationships>'
    const at = relsXml.lastIndexOf(close)
    relsXml = at >= 0 ? relsXml.slice(0, at) + relations.join('') + relsXml.slice(at) : relsXml + relations.join('')
    zip.file(relsPath, relsXml)
  }
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), missing }
}

/**
 * ★ Word 精装修（不依赖 python-docx，直接改 OOXML，任何环境都可用）
 * - 全篇宋体 / SimSun、11pt、1.5 倍行距
 * - 题目段前段后加大，选项按 A/C 左列、B/D 右列用制表缩进对齐
 * - 保留 OMML 公式节点（只处理 w:r，不碰 m:r），公式仍可双击编辑
 */
const FONT_RUN = '<w:rFonts w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="宋体" w:cs="SimSun"/><w:sz w:val="22"/><w:szCs w:val="22"/>'
const FONT_RUN_SMALL = '<w:rFonts w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="宋体" w:cs="SimSun"/><w:sz w:val="15"/><w:szCs w:val="15"/>'

async function polishDocx(docxBuffer) {
  const zip = await JSZip.loadAsync(docxBuffer)
  const docPath = 'word/document.xml'
  const stylesPath = 'word/styles.xml'
  let docXml = await zip.file(docPath).async('string')

  // 0) 选项表格：去掉 Pandoc 默认蓝色底纹，换成无边框的干净两列表
  docXml = docXml.replace(
    /<w:tblStyle w:val="[^"]*"\/>/g,
    '<w:tblStyle w:val="TableNormal"/><w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>',
  )

  // 1) 段落：1.5 倍行距 + 段前段后；题目间距更大；选项两列对齐
  docXml = docXml.replace(/(<w:p(?:\s[^>]*)?>)([\s\S]*?)(<\/w:p>)/g, (_all, open, body, close) => {
    const text = [...body.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join('')
    const isQuestion = /<w:numPr>/.test(body) || /^\s*\d+\s*[.．、]/.test(text)
    const optKey = (text.match(/^\s*([A-Ha-h])\s*[.．、]/) || [])[1] || ''
    const spacing = isQuestion
      ? '<w:spacing w:before="180" w:after="150" w:line="360" w:lineRule="auto"/>'
      : optKey
        ? '<w:spacing w:before="30" w:after="60" w:line="360" w:lineRule="auto"/>'
        : '<w:spacing w:before="90" w:after="90" w:line="360" w:lineRule="auto"/>'
    const indent = optKey
      ? (/[ACEG]/i.test(optKey)
        ? '<w:ind w:left="0" w:firstLine="0"/>'
        : '<w:ind w:left="3120" w:firstLine="0" w:hanging="420"/>')
      : ''
    if (/<w:pPr>/.test(body)) body = body.replace('<w:pPr>', `<w:pPr>${spacing}${indent}`)
    else body = `<w:pPr>${spacing}${indent}</w:pPr>` + body

    // 2) 文字 run：宋体 11pt（灰字核对提示保持小号）
    const runStyle = body.includes('B0B0B0') ? FONT_RUN_SMALL : FONT_RUN
    body = body.replace(/(<w:r(?:\s[^>]*)?>)([\s\S]*?)(<\/w:r>)/g, (_r, ro, inner, rc) => {
      if (/<w:rPr>/.test(inner)) inner = inner.replace('<w:rPr>', `<w:rPr>${runStyle}`)
      else inner = `<w:rPr>${runStyle}</w:rPr>` + inner
      return ro + inner + rc
    })
    return open + body + close
  })

  // 3) 样式表：默认字体/字号/行距同步改成宋体 11pt / 1.5 倍
  const styles = zip.file(stylesPath) ? await zip.file(stylesPath).async('string') : ''
  if (styles) {
    const styled = styles
      .replace(/<w:rFonts[^>]*\/>/g, '<w:rFonts w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="宋体" w:cs="SimSun"/>')
      .replace(/<w:sz w:val="\d+"\/>/g, '<w:sz w:val="22"/>')
      .replace(/<w:szCs w:val="\d+"\/>/g, '<w:szCs w:val="22"/>')
      .replace(/<w:spacing[^>]*\/>/g, '<w:spacing w:before="90" w:after="90" w:line="360" w:lineRule="auto"/>')
      // 标题去掉 Pandoc 默认蓝色与蓝线，统一成黑色正文 + 淡灰分隔线
      .replace(/w:color="1F4E79"/g, 'w:color="BFBFBF"')
      .replace(/w:val="1F4E79"/g, 'w:val="000000"')
      .replace(/w:val="2E74B5"/g, 'w:val="000000"')
      .replace(/<w:color w:themeColor="accent1"[^>]*\/>/g, '<w:color w:val="000000"/>')
    zip.file(stylesPath, styled)
  }
  zip.file(docPath, docXml)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/**
 * 干净原卷 Word 主入口：
 * - 结构化 Markdown 走 pandoc → 原生 OMML 公式
 * - 图形占位符精准换成裁切出的几何图（居中）
 * - 公式残留改留白提示，不再退化成整页原图拼贴
 */
export async function buildStructuredDocx(content = {}, meta = {}) {
  const cleaned = normalizeExamMarkdown(String(content.markdown || '').trim())
  const markdown = cleaned.markdown
  if (!markdown) throw new Error('结构化内容为空，无法生成 Word')
  const removedIds = new Set(cleaned.removedFigureIds.map((id) => String(id).toLowerCase()))
  const figures = (content.figures || []).filter((f) => f?.id && f?.dataUrl && !removedIds.has(String(f.id).toLowerCase()))
  const omml = await requestOmmlDocx(markdown, meta.title || '试卷', {
    layout: meta.layout || {},
    referenceDoc: meta.referenceDoc || '',
  })
  const srcXml = await readTextFromZip(omml.buf, 'word/document.xml')
  const { docXml, removed } = sanitizeMathResidue(srcXml)
  const withSanitized = await writeTextToZip(omml.buf, 'word/document.xml', docXml)
  const injected = await injectFiguresIntoDocx(withSanitized, figures)
  const buffer = await polishDocx(injected.buffer)
  const missing = injected.missing

  const warnings = [...(content.warnings || [])]
  if (cleaned.stats.removed || cleaned.stats.merged) {
    warnings.push(`已自动合并 ${cleaned.stats.merged + cleaned.stats.removed} 处重复题干，请核对原卷。`)
  }
  if (removed) warnings.push(`${removed} 处公式未能转换，已留白提示，请核对原图。`)
  if (missing.length) warnings.push(`图形占位未匹配：${missing.join('、')}`)
  console.log('[imageToWord] 结构化原卷生成成功', {
    bytes: buffer.length, figures: figures.length,
    mathInput: omml.mathInput, mathOutput: omml.mathOutput, sanitized: removed,
  })
  return { buffer, warnings, math: { input: omml.mathInput, output: omml.mathOutput } }
}
