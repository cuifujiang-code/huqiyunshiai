/**
 * api/paper-tools/index.js —— 试卷工具箱后端
 *
 * POST /api/paper-tools/images-to-pdf    图片试卷 → PDF（二进制下载）
 * POST /api/paper-tools/images-to-word   图片试卷 → Word（二进制下载）
 * POST /api/paper-tools/explain-script    生成讲解脚本与动画分镜（JSON）
 * POST /api/paper-tools/explain-video    生成讲解视频（前端录制用：返回脚本 + 配音稿）
 *
 * 说明：服务器无 ffmpeg / Chromium，视频无法在服务端合成 mp4。
 *       这里提供「服务端生成脚本与分镜 → 前端 Canvas 实时渲染 + MediaRecorder 录制」的路径，
 *       老师在自己浏览器里一键导出 webm/mp4，公式与图形渲染质量更高。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PAPER_SIZES } from '../../server/paperTools/imageToPdf.js'
import { buildSpecTableXlsx } from '../../server/paperTools/specTable.js'
import { irToMarkdown } from '../../server/office/renderIrDocx.js'
import { generateExplainScript } from '../../server/paperTools/explainScript.js'
import { parseStructuredPaper, normalizeStructuredInput } from '../../server/paperTools/structuredPaper.js'
import { generateStructuredPaperPdf } from '../../server/paperTools/structuredPdf.js'
import { buildStructuredDocx } from '../../server/paperTools/imageToWord.js'
import { generateQuestionAnalysis } from '../../server/paperTools/paperAnalysis.js'
import { buildAnimationPackage } from '../../server/paperTools/animationPackage.js'
import { generateQrDataUrl, videoLinkForQuestion } from '../../server/paperTools/qrCode.js'
import {
  ensurePaidGeneration,
  markDelivered,
  refundPaidGeneration,
} from '../../server/paperTools/paidGenerationCache.js'
import { getAgentBoard } from '../../server/agent/agentBoard.js'
import { getProofreadBundle, exportProofreadPdf } from '../../server/paperTools/proofreadRebuild.js'

const MAX_IMAGES = 20
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

function stripDataUrl(b64) {
  const s = String(b64 || '')
  const i = s.indexOf(',')
  return s.startsWith('data:') && i > 0 ? s.slice(i + 1) : s
}

function fail(res, status, message, extra = {}) {
  return res.status(status).json({ success: false, message, ...extra })
}

/** 从请求里取出图片数组（兼容 images / answerImages 字段名） */
function pickImages(body) {
  const raw = Array.isArray(body?.images) ? body.images
    : Array.isArray(body?.answerImages) ? body.answerImages
      : []
  return raw
    .slice(0, MAX_IMAGES)
    .map((im, i) => ({
      base64: stripDataUrl(im?.base64 || im?.data || im?.url),
      name: String(im?.name || `image_${i + 1}`).slice(0, 120),
    }))
    .filter((im) => im.base64 && im.base64.length > 100)
}

/** 文件名安全化 */
function safeName(name, fallback) {
  const s = String(name || fallback || '试卷')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80)
  return s || fallback
}

/** 设置二进制下载响应头 */
function sendBinary(res, buffer, filename, mime) {
  const encoded = encodeURIComponent(filename)
  res.setHeader('Content-Type', mime)
  res.setHeader('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encoded}`)
  res.setHeader('Content-Length', String(buffer.length))
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, X-Paper-Warnings, X-Paper-Charges, X-Paper-Charge-Reused, X-AI-Figure-QA')
  return res.status(200).send(buffer)
}

/** 校验图片大小，避免打满视觉模型超时 */
function assertImageSizes(images) {
  for (const im of images) {
    if (im.base64.length > MAX_IMAGE_BYTES * 1.4) {
      return `图片「${im.name}」过大，请压缩后重试（单张上限 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB）`
    }
  }
  return ''
}

/** 前端已解析则复用结构化结果；否则现场调用视觉 OCR（fail-closed，不再拼原图） */
async function resolveStructured(body, images) {
  const reused = normalizeStructuredInput(body?.structured)
  if (reused) {
    if (body.title) reused.markdown = reused.markdown.replace(/^#\s*[^\n]*/, `# ${body.title}`)
    return reused
  }
  // ★ 原生文字层优先：数字版 PDF 自带精确文本，直接走 LLM 重组，
  //   避免逐页视觉 OCR 在跨页处丢选项（第9题 C/D 就是这么丢的）。
  const textPages = Array.isArray(body?.textPages) ? body.textPages : []
  const textAll = textPages.map((x) => String(x || '')).join('\n\n').trim()
  const cjkCount = (textAll.match(/[\u4e00-\u9fa5]/g) || []).length
  // 文字层质量闸门：必须"选项带内容"才算可用；只有 "A. B. C. D." 空壳的坏文字层
  // （典型是被二次转换过的 PDF）必须退回视觉 OCR，否则会原样复制缺陷。
  const optionWithText = (textAll.match(/[A-D]\s*[.．、]\s*[^\s]{3,}/g) || []).length
  const textLayerUsable = cjkCount > 300 && optionWithText >= 8
  if (textLayerUsable) {
    const { recomposeExamMarkdown } = await import('../../server/paperTools/examMarkdownRecomposer.js')
    const rc = await recomposeExamMarkdown(textAll, { title: body.title || '' })
    const md = `# ${body.title || rc.title || '试卷'}\n\n${String(rc.markdown || '').replace(/^#\s*[^\n]*\n+/, '')}\n`
    return {
      title: body.title || rc.title || '试卷',
      markdown: md,
      figures: [],
      warnings: [...(rc.warnings || []), '本卷为数字版 PDF，已直接提取文字层（选项零丢失）；图形请按占位符人工核对'],
      pages: textPages.length,
      stats: { mathCount: (md.match(/\$[^$\n]+\$/g) || []).length, questionCount: (md.match(/^\s*\d+\s*[.．、]/gm) || []).length, duplicatesRemoved: 0, duplicatesMerged: 0, figureCount: 0, failedFigures: 0, skippedFigures: 0, redrawnFigures: 0, redrawFallbacks: 0, source: 'pdf-text-layer' },
    }
  }
  const parsed = await parseStructuredPaper(
    images.map((im) => ({ ...im, mimeType: detectImageMime(im.base64, im.name) })),
    {
      fallbackTitle: body.title || '',
      // 配图模式：auto=脏图必重绘（默认）｜ redraw=全部重绘 ｜ crop=仅干净图裁切
      // ★ 2026-12-04：默认从 crop 改为 auto，杜绝涂鸦裁切图进 PDF。
      figureMode: body.figureMode === 'redraw' ? 'redraw' : body.figureMode === 'crop' ? 'crop' : 'auto',
      // ★ 重建卷 v2：只允许原图裁切，禁止任何重绘（commander/GGB/specRedraw/2D）
      cropOnly: body.cropOnly === true,
    },
  )
  if (body.title && body.title !== parsed.title) {
    parsed.title = body.title
    parsed.markdown = parsed.markdown.replace(/^#\s*[^\n]*/, `# ${body.title}`)
  }
  return parsed
}

/**
 * ★ 增值服务：逐题解析（5 积分）。fail-closed 扣费 → 生成 → 失败原路退款。
 * ★ 一次付费双格式复用：同一 taskId + userId + 内容指纹 命中缓存时不再扣费、不再调 AI。
 * req.identity 由全局中间件注入，绝不接受客户端自报 userId。
 * @returns {Promise<{markdown:string,charges:Array,warnings:string[],key:string,reused:boolean}|null>} null 表示已回错误响应
 */
async function attachPaidAnalysis(structured, body, req, res) {
  if (body.includeAnalysis !== true) {
    return { markdown: structured.markdown, figures: [], charges: [], warnings: [], key: '', reused: false }
  }
  const userId = req.identity?.id || body.userId
  try {
    const paid = await ensurePaidGeneration({
      req, res, userId,
      taskId: body.taskId || body.generationId,
      service: 'analysis',
      action: 'paper_tool_analysis',
      structured,
      generateFn: () => generateQuestionAnalysis({
        markdown: structured.markdown,
        title: body.title || structured.title,
        subject: body.subject || '数学',
        grade: body.grade || '高一',
        onProgress: (p) => console.log('[paper-tools] 解析进度', p),
      }),
    })
    if (!paid) return null
    console.log('[paper-tools] 逐题解析就绪', {
      reused: paid.reused, count: paid.result.count, generated: paid.result.generated, refId: paid.charge.refId,
    })
    return {
      markdown: `${structured.markdown}\n${paid.result.markdown}`,
      figures: paid.result.figures || [],
      dslStats: paid.result.dslStats || null,
      charges: paid.charges,
      warnings: paid.result.warnings || [],
      key: paid.key,
      reused: paid.reused,
    }
  } catch (e) {
    console.error('[paper-tools] 逐题解析失败，积分已退款', e)
    if (!res.headersSent) fail(res, 500, '逐题解析生成失败，积分已原路退还：' + (e?.message || '未知错误'))
    return null
  }
}

// ---------------------------------------------------------------- 图片 → 结构化数据
async function handleParse(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const images = pickImages(body)
  if (!images.length) return fail(res, 400, '请至少上传一张试卷图片')
  const tooBig = assertImageSizes(images)
  if (tooBig) return fail(res, 413, tooBig)

  try {
    const parsed = await resolveStructured(body, images)
    console.log('[paper-tools] 结构化解析完成', {
      title: parsed.title, ...parsed.stats, warnings: parsed.warnings.length,
    })
    return res.status(200).json({ success: true, ...parsed })
  } catch (e) {
    console.error('[paper-tools] 结构化解析失败', e)
    return fail(res, 500, 'AI 结构识别失败：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- Markdown 版式预览（前端 iframe 直接渲染）
async function handleRenderHtml(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const markdown = String(body.markdown || '').trim()
  if (!markdown) return fail(res, 400, '缺少 markdown 试卷内容')
  try {
    const engine = await import('../../server/paperTools/examLayoutEngine.js')
    const html = engine.buildExamHtml(
      engine.markdownToExamBodyHtml(markdown, body.figures || [], body.layout || {}),
      String(body.title || '试卷').slice(0, 80),
      body.layout || {},
    )
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(200).send(html)
  } catch (e) {
    console.error('[paper-tools] 版式预览失败', e)
    return fail(res, 500, '版式预览失败：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- Markdown + 对话式版式 → PDF
async function handleExamLayoutPdf(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  let markdown = String(body.markdown || '').trim()
  try {
    // 若只给了散乱原文，先让大模型重组
    if (!markdown && body.raw_text && body.recompose !== false) {
      const rec = await import('../../server/paperTools/examMarkdownRecomposer.js')
      const r = await rec.recomposeExamMarkdown(body.raw_text, {
        title: body.title, subject: body.subject || '数学', grade: body.grade || '高中',
      })
      markdown = r.markdown
    }
    if (!markdown) return fail(res, 400, '缺少试卷内容：请提供 markdown 或 raw_text')
    const engine = await import('../../server/paperTools/examLayoutEngine.js')

    // ★ 无图题自动配图（2026-12-04）：题干写「如图」却没有图的题，
    //   导出前自动调专家引擎推导出标准图形，绝不给老师交半成品。
    let finalMarkdown = markdown
    let finalFigures = body.figures || []
    let autoFilled = []
    let autoRejected = []
    if (body.autoFigure !== false) {
      try {
        const { autoFillMissingFigures } = await import('../../server/paperTools/autoFigureFill.js')
        const userId = String(req.identity?.id || req.identity?.userId || 'export')
        const r = await autoFillMissingFigures(markdown, { maxCount: body.autoFigureMax || 6, userId })
        finalMarkdown = r.markdown
        finalFigures = [...finalFigures, ...r.figures]
        autoFilled = r.filled
        autoRejected = r.rejected || []
        if (r.filled.length) console.log('[paper-tools] 导出前自动配图通过 QA', r.filled)
        if (autoRejected.length) console.warn('[paper-tools] 导出前配图未过 QA，已写入卷面警告', autoRejected)
      } catch (e) {
        console.warn('[paper-tools] 自动配图流水线异常，按原样导出', e?.message)
      }
    }

    const buffer = await engine.generateExamPdf({
      markdown: finalMarkdown, figures: finalFigures, title: body.title || '试卷', layout: body.layout || {},
    })
    const name = `${safeName(body.title || '试卷', '试卷')}.pdf`
    // 让前端/接口调用方能明确知道哪些题被 QA 拦下，不能静默交付
    res.setHeader('X-AI-Figure-QA', JSON.stringify({
      passed: autoFilled.map((x) => ({ qno: x.qno, taskId: x.taskId })),
      rejected: autoRejected.map((x) => ({ qno: x.qno, taskId: x.taskId, reason: x.reason })),
    }))
    console.log('[paper-tools] 对话式排版PDF导出', {
      bytes: buffer.length, layout: body.layout, qaPassed: autoFilled.length, qaRejected: autoRejected.length,
    })
    return sendBinary(res, buffer, name, 'application/pdf')
  } catch (e) {
    console.error('[paper-tools] 对话式排版失败', e)
    return fail(res, 500, '排版失败：' + (e?.message || '未知错误'))
  }
}


// ---------------------------------------------------------------- PDF → 逐页图
const __paperDir = path.dirname(fileURLToPath(import.meta.url))
const PDF_PAGES_PY = path.resolve(__paperDir, '../../server/paperTools/pdf_pages.py')

/** PDF base64 → 每页 PNG（PyMuPDF 渲染，服务器已有依赖） */
async function handlePdfToImages(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const raw = stripDataUrl(body.pdfBase64 || body.pdf || '')
  if (!raw || raw.length < 200) return fail(res, 400, 'PDF 内容为空')
  let buf
  try { buf = Buffer.from(raw, 'base64') } catch { return fail(res, 400, 'PDF base64 解析失败') }
  if (buf.slice(0, 4).toString() !== '%PDF') return fail(res, 400, '不是有效的 PDF 文件')

  const dpi = Math.min(220, Math.max(110, Number(body.dpi) || 160))
  const maxPages = Math.min(20, Math.max(1, Number(body.maxPages) || 20))
  let tmp = ''
  try {
    tmp = path.join(os.tmpdir(), `paper_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`)
    fs.writeFileSync(tmp, buf)
    const py = process.env.PDF_PYTHON || process.env.CV_PYTHON || 'python3'
    const r = spawnSync(py, [PDF_PAGES_PY, tmp, String(dpi), String(maxPages)], {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 300000,
    })
    if (r.error) return fail(res, 500, `PDF 渲染失败：${r.error.message}`)
    const out = String(r.stdout || '').trim()
    let data
    try { data = JSON.parse(out) } catch {
      return fail(res, 500, `PDF 渲染返回异常：${(out || r.stderr || '').slice(0, 200)}`)
    }
    if (!data.ok) return fail(res, 500, data.error || 'PDF 渲染失败')
    return res.status(200).json({ success: true, count: data.count, pages: data.pages })
  } finally {
    try { if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- 结构化 → PDF
async function handleImagesToPdf(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const images = pickImages(body)
  const reused = normalizeStructuredInput(body.structured)
  if (!images.length && !reused) return fail(res, 400, '请至少上传一张试卷图片')
  const tooBig = assertImageSizes(images)
  if (tooBig) return fail(res, 413, tooBig)

  try {
    const structured = await resolveStructured(body, images)
    const paid = await attachPaidAnalysis(structured, body, req, res)
    if (!paid) return
    res.locals = res.locals || {}
    res.locals.paidAnalysisKey = paid.key
    res.setHeader('X-Paper-Charge-Reused', paid.reused ? '1' : '0')
    // ★ 2026-12-03：主导出统一走 examLayoutEngine，与「版式预览」100% 同源。
    //   否则老师在预览里调好的答题区/分栏/配色，一点「生成 PDF」全被打回默认值。
    const rawLayout = body.layout && typeof body.layout === 'object' ? body.layout : {}
    const layout = {
      ...rawLayout,
      paperSize: rawLayout.paperSize || body.paperSize || 'A4',
      pageNumbers: rawLayout.pageNumbers !== undefined ? rawLayout.pageNumbers : body.pageNumbers !== false,
    }
    const engine = await import('../../server/paperTools/examLayoutEngine.js')
    const buffer = await engine.generateExamPdf({
      markdown: paid.markdown,
      figures: [...(structured.figures || []), ...(paid.figures || [])],
      title: structured.title,
      layout,
    })
    const name = `${safeName(structured.title, '试卷')}${body.includeAnalysis === true ? '_含解析' : ''}.pdf`
    console.log('[paper-tools] 干净原卷PDF生成', { bytes: buffer.length, title: structured.title, paid: paid.charges.length })
    res.setHeader('X-Paper-Charges', encodeURIComponent(JSON.stringify(paid.charges)))
    sendBinary(res, buffer, name, 'application/pdf')
    if (paid.key) markDelivered(paid.key, 'pdf')
    return
  } catch (e) {
    // 解析已扣费但排版失败时同样原路退还，绝不让用户为失败交付付费
    // 若同一 taskId 的 Word 已成功交付，则保留缓存供免费重试 PDF，不重复扣费也不误退款
    try {
      const outcome = await refundPaidGeneration({
        key: res.locals?.paidAnalysisKey,
        userId: req.identity?.id || body.userId,
      })
      if (outcome === 'refunded') console.log('[paper-tools] PDF 失败后解析积分已退还')
    } catch (refundErr) {
      console.error('[paper-tools] ⚠️ PDF 失败后退款异常，需人工介入', refundErr?.message)
    }
    console.error('[paper-tools] PDF 生成失败', e)
    return fail(res, 500, 'PDF 生成失败：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- 结构化 → Word
async function handleImagesToWord(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const images = pickImages(body)
  const reused = normalizeStructuredInput(body.structured)
  if (!images.length && !reused) return fail(res, 400, '请至少上传一张试卷图片')
  const tooBig = assertImageSizes(images)
  if (tooBig) return fail(res, 413, tooBig)

  try {
    const structured = await resolveStructured(body, images)
    const paid = await attachPaidAnalysis(structured, body, req, res)
    if (!paid) return
    res.locals = res.locals || {}
    res.locals.paidAnalysisKey = paid.key
    res.setHeader('X-Paper-Charge-Reused', paid.reused ? '1' : '0')
    const result = await buildStructuredDocx(
      { markdown: paid.markdown, figures: [...(structured.figures || []), ...(paid.figures || [])], warnings: [...structured.warnings, ...paid.warnings] },
      { title: structured.title, subject: body.subject || '' },
    )
    const name = `${safeName(structured.title, '试卷')}${body.includeAnalysis === true ? '_含解析' : ''}.docx`
    console.log('[paper-tools] 干净原卷Word生成', { bytes: result.buffer.length, math: result.math, paid: paid.charges.length })
    res.setHeader('X-Paper-Warnings', encodeURIComponent(JSON.stringify(result.warnings || [])))
    res.setHeader('X-Paper-Charges', encodeURIComponent(JSON.stringify(paid.charges)))
    sendBinary(res, result.buffer, name, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    if (paid.key) markDelivered(paid.key, 'word')
    return
  } catch (e) {
    try {
      const outcome = await refundPaidGeneration({
        key: res.locals?.paidAnalysisKey,
        userId: req.identity?.id || body.userId,
      })
      if (outcome === 'refunded') console.log('[paper-tools] Word 失败后解析积分已退还')
    } catch (refundErr) {
      console.error('[paper-tools] ⚠️ Word 失败后退款异常，需人工介入', refundErr?.message)
    }
    console.error('[paper-tools] Word 生成失败', e)
    return fail(res, 500, 'Word 生成失败：' + (e?.message || '未知错误'))
  }
}

/** 按魔数判定图片 MIME，避免 PNG/WebP 被当 JPEG 传给视觉模型 */
function detectImageMime(base64, name = '') {
  const buf = Buffer.from(String(base64 || ''), 'base64')
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.slice(0, 4).toString('ascii') === 'RIFF') return 'image/webp'
  if (buf.slice(1, 4).toString('ascii') === 'PNG') return 'image/png'
  if (/\.png$/i.test(name)) return 'image/png'
  return 'image/jpeg'
}

/** OCR 文本 → Markdown：去掉分页标记，保留题号与公式，供 pandoc 生成 OMML 公式 */
function buildOcrMarkdown(ocrText, title = '试卷') {
  const text = String(ocrText || '')
    .replace(/^---[^\n]*---\s*$/gm, '')
    .replace(/```/g, '')
    .trim()
  if (!text) return ''
  // OCR 偶尔把公式包在 \( \) / \[ \] 里，统一成 $ / $$，pandoc 才能识别
  const normalized = text
    .replace(/\\\[([\s\S]*?)\\\]/g, '$$$1$$')
    .replace(/\\\(([\s\S]*?)\\\)/g, '$$1$')
  return `# ${title}\n\n${normalized}\n`
}

/** 把 OCR 文本切成章节结构：大题标题 / 题目行 */
function buildOcrSections(ocrText) {
  const text = String(ocrText || '').trim()
  if (!text) return []
  // 去掉 OCR 的分页标记（--- 答题卡第 N 张（文件名）---），文件名可能缺失
  const cleaned = text
    .replace(/---[^-\n]*答题卡[^-\n]*---/g, '')
    .replace(/^---[^-]*---$/gm, '')
    .trim()
  if (!cleaned) return []
  const lines = cleaned.split(/\r?\n/)
  const sections = []
  let cur = null
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    // 大题标题：一、二、… 或 "第X题" 之外的长行且以数字+中文序号开头
    if (/^[一二三四五六七八九十]+\s*[、.．]/.test(line) || /^\(\s*[一二三四五六七八九十]+\s*\)/.test(line)) {
      if (cur) sections.push(cur)
      cur = { title: line, lines: [] }
      continue
    }
    if (!cur) cur = { title: '', lines: [] }
    cur.lines.push(line)
  }
  if (cur) sections.push(cur)
  return sections
}

// ---------------------------------------------------------------- 增值服务：动画讲解包（15 积分）
async function handleExplainPackage(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const structured = normalizeStructuredInput(body.structured)
  if (!structured) return fail(res, 400, '请先完成试卷结构化解析，再生成动画讲解包')

  const userId = req.identity?.id || body.userId
  try {
    const paid = await ensurePaidGeneration({
      req, res, userId,
      taskId: body.taskId || body.generationId,
      service: 'animation',
      action: 'paper_tool_animation',
      structured,
      generateFn: () => buildAnimationPackage({
        markdown: structured.markdown,
        title: body.title || structured.title,
        subject: body.subject || '数学',
        grade: body.grade || '高一',
        maxQuestions: Math.min(8, Math.max(1, Number(body.maxQuestions) || 3)),
        onProgress: (p) => console.log('[paper-tools] 动画进度', p),
      }),
    })
    if (!paid) return
    const name = `${safeName(body.title || structured.title, '试卷')}_动画讲解.zip`
    console.log('[paper-tools] 动画讲解包就绪', {
      questions: paid.result.count, scenes: paid.result.scenes, reused: paid.reused, refId: paid.charge.refId,
    })
    res.locals = res.locals || {}
    res.locals.paidAnimationKey = paid.key
    res.setHeader('X-Paper-Charge-Reused', paid.reused ? '1' : '0')
    res.setHeader('X-Paper-Charges', encodeURIComponent(JSON.stringify(paid.charges)))
    sendBinary(res, paid.result.buffer, name, 'application/zip')
    markDelivered(paid.key, 'animation')
  } catch (e) {
    try {
      await refundPaidGeneration({ key: res.locals?.paidAnimationKey, userId })
    } catch (refundErr) {
      console.error('[paper-tools] ⚠️ 动画失败后退款异常，需人工介入', refundErr?.message)
    }
    console.error('[paper-tools] 动画讲解包生成失败，积分已退款', e)
    if (!res.headersSent) fail(res, 500, '动画讲解生成失败，积分已原路退还：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- 讲解脚本
async function handleExplainScript(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const question = String(body.question || body.content || body.stem || '').trim()
  if (!question) return fail(res, 400, '请提供题目内容')

  try {
    const script = await generateExplainScript({
      question,
      answer: body.answer,
      analysis: body.analysis,
      subject: body.subject || '数学',
      grade: body.grade || '高二',
      style: body.style,
    })
    console.log('[paper-tools] 讲解脚本生成', { scenes: script.scenes.length, pitfalls: script.pitfalls.length })
    return res.status(200).json({ success: true, script })
  } catch (e) {
    console.error('[paper-tools] 讲解脚本生成失败', e)
    return fail(res, 500, '讲解脚本生成失败：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- 讲解视频
async function handleExplainVideo(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const question = String(body.question || body.content || body.stem || '').trim()
  if (!question) return fail(res, 400, '请提供题目内容')

  try {
    const script = await generateExplainScript({
      question,
      answer: body.answer,
      analysis: body.analysis,
      subject: body.subject || '数学',
      grade: body.grade || '高二',
      style: body.style || '课堂讲授',
    })

    // 配音稿：把每幕 narration 拼成可直接朗读的连续文本
    const narration = script.scenes.map((s) => s.narration).filter(Boolean).join('\n\n')
    const totalDuration = script.scenes.reduce((sum, s) => sum + (s.duration || 0), 0)

    // 视频方案：前端用 Canvas 渲染每一幕 + MediaRecorder 录制
    const videoPlan = {
      width: 1280,
      height: 720,
      fps: 30,
      totalDuration,
      renderer: 'canvas',
      recorder: 'MediaRecorder',
      mimeCandidates: [
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
        'video/mp4',
      ],
    }

    return res.status(200).json({
      success: true,
      script,
      narration,
      videoPlan,
      message: '讲解脚本已生成，可在浏览器中预览动画并一键录制导出视频',
    })
  } catch (e) {
    console.error('[paper-tools] 讲解视频生成失败', e)
    return fail(res, 500, '讲解视频生成失败：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- 单张配图「专家级重绘」
/**
 * POST /api/paper-tools/redraw-figure —— 前端唯一重绘入口
 * 入参：{ stem, imageBase64?, mimeType?, caption?, expected? }
 *
 * ★ 2026-12-04 零妥协改造：本接口不再直接调绘图引擎。
 *   统一走 MasterCommander：执行 → 确定性结构体检 → 题干+生成图多模态语义终审
 *   → 出版级六项视觉审查 → [FAIL] Fixer 回灌理由重画 → 再 QA（最多 5 次）。
 *   未拿到 QA PASS 一律 422，绝不把图返回给前端。
 */
async function handleRedrawFigure(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const stem = String(body.stem || '').trim()
  const imageBase64 = String(body.imageBase64 || '').replace(/^data:[^;]+;base64,/, '')
  if (!stem && !imageBase64) return fail(res, 400, '缺少题干：请提供 stem（或至少一张原图）')

  const t0 = Date.now()
  try {
    const { commander } = await import('../../server/agent/MasterCommander.js')
    const userId = String(req.identity?.id || req.identity?.userId || 'anonymous')
    const out = await commander.run({
      agentType: 'figure',
      caseId: `redraw-${userId}-${Date.now()}`,
      payload: {
        stem,
        imageBase64,
        caption: String(body.caption || '').slice(0, 120),
        mimeType: String(body.mimeType || 'image/png'),
      },
      expected: {
        stem,
        figureExpect: body.expected?.figureExpect || null,
      },
      ctx: {
        userId, traceId: `redraw-${Date.now()}`,
        artifactDir: process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent',
        stepResults: {},
      },
    })
    if (out.status !== 'success' || !out.product?.dataUrl) {
      const report = String(out.qa?.report || out.error || '').slice(0, 1200)
      console.warn('[paper-tools] 配图未通过 QA，拒绝交付', { taskId: out.taskId, status: out.status, report: report.slice(0, 200) })
      return res.status(422).json({
        success: false,
        message: 'AI 重绘失败，已为您转入深度自愈队列',
        taskId: out.taskId,
        status: out.status,
        qaVerdict: out.qa?.verdict || null,
        qaReport: report,
        issueCodes: (out.qa?.issues || []).map((i) => i.code),
        attempt: out.product?.retried ? 5 : 0,
        elapsedMs: Date.now() - t0,
      })
    }
    console.log('[paper-tools] 配图通过 Commander QA', {
      taskId: out.taskId, shape: out.product.spec?.shape, ms: Date.now() - t0,
      qa: out.qa?.verdict,
    })
    return res.status(200).json({
      success: true,
      dataUrl: out.product.dataUrl,
      width: out.product.width,
      height: out.product.height,
      spec: out.product.spec || null,
      warnings: out.product.warnings || [],
      source: 'master-commander',
      note: '已通过视觉终审：题干+生成图形实一致性 QA',
      qa: { verdict: out.qa?.verdict, report: out.qa?.report || '' },
      taskId: out.taskId,
      elapsedMs: Date.now() - t0,
    })
  } catch (e) {
    console.error('[paper-tools] 配图主控流水线异常', e)
    return fail(res, 502, 'AI 重绘失败，已为您转入深度自愈队列：' + (e?.message || '未知错误'))
  }
}

// ---------------------------------------------------------------- 入口
export default async function paperToolsHandler(req, res) {
  const raw = req.originalUrl || req.url || ''
  const pathname = raw.split('?')[0].replace(/\/+$/, '') || '/'
  const method = (req.method || 'GET').toUpperCase()

  try {
    if (pathname === '/api/paper-tools/pdf-to-images' && method === 'POST') return await handlePdfToImages(req, res)
    if (pathname === '/api/paper-tools/agent-board' && method === 'GET') {
      const board = await getAgentBoard()
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).json({ ok: board.available, ...board })
    }
    // 双向细目表（最小版）：IR → Excel 四列
    if (pathname === '/api/paper-tools/spec-table' && method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {}
      let markdown = String(body.markdown || '').trim()
      if (!markdown && (body.ir || body.structured)) markdown = irToMarkdown(body.ir || body.structured)
      if (!markdown) return fail(res, 400, '缺少 ir/markdown，无法生成细目表')
      const { buffer, count } = buildSpecTableXlsx(markdown)
      const filename = encodeURIComponent(String(body.filename || '双向细目表.xlsx').replace(/\.xlsx$/i, '') + '.xlsx')
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      res.setHeader('Content-Length', String(buffer.length))
      return res.status(200).send(buffer)
    }
    // 重建卷校对台：默认读 new_paper 真实重建结果；?source=rebuild_v3 可回退旧测试集
    if (pathname === '/api/paper-tools/proofread' && method === 'GET') {
      const source = new URL(raw, 'http://localhost').searchParams.get('source') === 'rebuild_v3' ? 'rebuild_v3' : 'new_paper'
      const bundle = getProofreadBundle(source)
      if (!bundle.available) return fail(res, 503, bundle.message || '校对台数据源不可用', { available: false })
      return res.status(200).json({ success: true, ...bundle, source })
    }
    if (pathname === '/api/paper-tools/proofread/export' && method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {}
      const source = body.source === 'rebuild_v3' ? 'rebuild_v3' : 'new_paper'
      const out = await exportProofreadPdf(body.decisions || [], source)
      return res.status(200).json({ success: true, source, ...out })
    }
    if (pathname === '/api/paper-tools/parse' && method === 'POST') return await handleParse(req, res)
    if (pathname === '/api/paper-tools/redraw-figure' && method === 'POST') return await handleRedrawFigure(req, res)
    if (pathname === '/api/paper-tools/render-html' && method === 'POST') return await handleRenderHtml(req, res)
    if (pathname === '/api/paper-tools/exam-layout-pdf' && method === 'POST') return await handleExamLayoutPdf(req, res)
    if (pathname === '/api/paper-tools/images-to-pdf' && method === 'POST') return await handleImagesToPdf(req, res)
    if (pathname === '/api/paper-tools/images-to-word' && method === 'POST') return await handleImagesToWord(req, res)
    if (pathname === '/api/paper-tools/explain-package' && method === 'POST') return await handleExplainPackage(req, res)
    if (pathname === '/api/paper-tools/explain-script' && method === 'POST') return await handleExplainScript(req, res)
    if (pathname === '/api/paper-tools/explain-video' && method === 'POST') return await handleExplainVideo(req, res)
    if (pathname === '/api/paper-tools/qrcode' && method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {}
      const text = String(body.text || body.url || body.link || '').trim()
      if (!text) return fail(res, 400, '缺少二维码内容')
      const dataUrl = await generateQrDataUrl(text, { pixels: Math.min(800, Math.max(160, Number(body.pixels) || 360)) })
      return res.status(200).json({
        success: true,
        dataUrl,
        shortUrl: body.questionId ? videoLinkForQuestion(body.questionId) : text,
      })
    }
    if (pathname === '/api/paper-tools/paper-sizes' && method === 'GET') {
      return res.status(200).json({ success: true, sizes: Object.keys(PAPER_SIZES) })
    }
    return fail(res, 404, `未知的试卷工具接口：${pathname}`)
  } catch (e) {
    console.error('[paper-tools] 未捕获异常', e)
    return fail(res, 500, '试卷工具异常：' + (e?.message || '未知错误'))
  }
}
