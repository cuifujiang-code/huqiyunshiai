/**
 * src/lib/paperTools.ts —— 试卷工具箱前端 API
 *
 * 三个能力：
 *  1. imagesToPdf   图片试卷 → PDF（服务端生成，二进制下载）
 *  2. imagesToWord  图片试卷 → Word（服务端生成，二进制下载）
 *  3. explainScript 生成讲解脚本与动画分镜（JSON，供动画预览 / 视频录制）
 */
import { getTeacherApiBase } from './apiBase'
import { fileToBase64 } from './fileBase64'

export interface PaperToolImage {
  base64: string
  name: string
  previewUrl?: string
}

/** 视觉大模型结构化的干净原卷（文本 + LaTeX + 几何图裁切结果） */
export interface StructuredPaper {
  title: string
  markdown: string
  figures: { id: string; dataUrl: string; caption?: string; page?: number }[]
  warnings: string[]
  stats?: {
    mathCount?: number
    questionCount?: number
    figureCount?: number
    failedFigures?: number
    redrawnFigures?: number
    redrawFallbacks?: number
    skippedFigures?: number
  }
}

export interface ExplainAnimation {
  type: 'none' | 'formula' | 'function-plot' | 'geometry' | 'number-line' | 'table' | 'steps'
  latex: string
  params: Record<string, unknown>
  caption: string
}

export interface ExplainScene {
  index: number
  title: string
  narration: string
  duration: number
  animation: ExplainAnimation
  boardText: string[]
}

export interface ExplainScript {
  topic: string
  summary: string
  difficulty: string
  knowledgePoints: { name: string; brief: string }[]
  scenes: ExplainScene[]
  boardSummary: string[]
  pitfalls: string[]
}

export interface VideoPlan {
  width: number
  height: number
  fps: number
  totalDuration: number
  renderer: string
  recorder: string
  mimeCandidates: string[]
}

/**
 * 图片转 Word 的前端预处理：在浏览器内按 OCR 可读上限缩放 + JPEG 压缩，
 * 避免把 20MB 原图以 base64 塞进 JSON（内存 3 份 + 后端 120s 超时）。
 * 最长边 2400px 是数学公式 OCR 的推荐分辨率，再高对识别率没有增益。
 */
async function preprocessForOcr(file: File): Promise<{ base64: string; previewUrl: string }> {
  const MAX_SIDE = 2400
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    let blob: Blob
    if (scale < 1 || file.size > 2 * 1024 * 1024) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('canvas 不可用')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('压缩失败'))), 'image/jpeg', 0.88)
      })
    } else {
      blob = file
    }
    bitmap.close?.()
    const base64 = await fileToBase64(blob as File)
    return { base64, previewUrl: URL.createObjectURL(blob) }
  } catch {
    // 浏览器不支持 createImageBitmap / canvas 时退回原始文件，保证功能可用
    return { base64: await fileToBase64(file), previewUrl: URL.createObjectURL(file) }
  }
}

/** 上传图片文件 → 预处理后的 base64 列表 */
/** PDF 文字层缓存：数字版 PDF 优先用精确文本，避免逐页 OCR 丢选项 */
let pdfTextPagesCache: string[] = []
export function clearPdfTextCache() { pdfTextPagesCache = [] }

/** 把 PDF 逐页渲染成图片（服务端 PyMuPDF），返回可直接送 OCR 的图片数组 */
export async function pdfToImages(file: File): Promise<PaperToolImage[]> {
  const b64 = await fileToBase64(file)
  const url = `${getTeacherApiBase().replace(/\/$/, '')}/api/paper-tools/pdf-to-images`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 300000)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pdfBase64: b64, dpi: 160, maxPages: 20 }),
      signal: controller.signal,
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || !j?.success) throw new Error(j?.message || `PDF 转图失败（HTTP ${res.status}）`)
    const pages = Array.isArray(j.pages) ? j.pages : []
    if (!pages.length) throw new Error('PDF 没有可用的页面')
    pdfTextPagesCache = pages.map((p: any) => String(p?.text || ''))
    return pages.map((p: any, i: number) => ({
      base64: p.base64,
      name: `${file.name.replace(/\.pdf$/i, '')}_p${p.index ?? i + 1}.png`,
      previewUrl: `data:image/png;base64,${p.base64}`,
    }))
  } finally {
    clearTimeout(timer)
  }
}

export async function pickImages(files: FileList | File[]): Promise<PaperToolImage[]> {
  const arr = Array.from(files).slice(0, 20)
  const out: PaperToolImage[] = []
  for (const f of arr) {
    // PDF：先服务端逐页渲染成 PNG，再走同一套 OCR/结构化管线
    if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
      const pages = await pdfToImages(f)
      out.push(...pages)
      continue
    }
    if (!f.type.startsWith('image/')) continue
    const { base64, previewUrl } = await preprocessForOcr(f)
    out.push({ base64, name: f.name, previewUrl })
  }
  return out.slice(0, 20)
}

/** 调用二进制下载接口 */
async function postBinary(
  path: string,
  body: unknown,
  label: string,
  timeoutMs = 120000,
): Promise<{ blob: Blob; filename: string; reused: boolean }> {
  const url = `${getTeacherApiBase().replace(/\/$/, '')}${path}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      let msg = `请求失败（${res.status}）`
      try {
        const j = await res.json()
        if (j?.message) msg = j.message
      } catch {
        /* 非 JSON 响应 */
      }
      throw new Error(msg)
    }
    // 从 Content-Disposition 取文件名
    const cd = res.headers.get('content-disposition') || ''
    let filename = label
    const m = cd.match(/filename\*=UTF-8''([^;]+)/i)
    if (m) {
      try {
        filename = decodeURIComponent(m[1])
      } catch {
        filename = m[1]
      }
    } else {
      const m2 = cd.match(/filename="?([^";]+)"?/i)
      if (m2) filename = m2[1]
    }
    // 1 = 本次会话已付过费，服务端复用缓存结果，没有再次扣分
    const reused = res.headers.get('x-paper-charge-reused') === '1'
    return { blob: await res.blob(), filename, reused }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('请求超时，请检查图片大小后重试')
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** 触发浏览器下载 */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

/** 视觉 OCR → 结构化干净原卷（Markdown + LaTeX + 图形坐标/裁切结果） */
export async function parsePaperImages(
  images: PaperToolImage[],
  options: { title?: string; figureMode?: 'crop' | 'redraw'; cropOnly?: boolean } = {},
): Promise<StructuredPaper> {
  if (!images.length) throw new Error('请先上传试卷图片')
  const url = `${getTeacherApiBase().replace(/\/$/, '')}/api/paper-tools/parse`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 300000)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        images: images.map((i) => ({ base64: i.base64, name: i.name })),
        title: options.title,
        figureMode: options.figureMode || 'crop',
        cropOnly: options.cropOnly === true,
        textPages: pdfTextPagesCache,
      }),
      signal: controller.signal,
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok || !json.success) throw new Error(json?.message || `结构识别失败（${res.status}）`)
    return json as StructuredPaper
  } finally {
    clearTimeout(timer)
  }
}

/** 结构化原卷 → 高清排版 PDF（KaTeX 矢量公式，非原图拼贴） */
export async function imagesToPdf(
  images: PaperToolImage[],
  options: {
    title?: string
    paperSize?: string
    pageNumbers?: boolean
    structured?: StructuredPaper | null
    includeAnalysis?: boolean
    taskId?: string
    /** 版式：A4/A3、单双栏、字号、标题色、解答题作答区高度（mm）等 */
    layout?: Record<string, unknown>
  } = {},
): Promise<{ blob: Blob; filename: string; reused: boolean }> {
  if (!images.length && !options.structured) throw new Error('请先上传试卷图片')
  return postBinary(
    '/api/paper-tools/images-to-pdf',
    {
      images: images.map((i) => ({ base64: i.base64, name: i.name })),
      title: options.title,
      paperSize: options.paperSize || 'A4',
      pageNumbers: options.pageNumbers !== false,
      structured: options.structured || undefined,
      includeAnalysis: options.includeAnalysis === true,
      taskId: options.taskId,
      layout: options.layout || undefined,
    },
    '试卷.pdf',
    300000,
  )
}

/** 结构化原卷 → Word（pandoc OMML 原生公式 + 精准几何图） */
export async function imagesToWord(
  images: PaperToolImage[],
  options: {
    title?: string
    subject?: string
    structured?: StructuredPaper | null
    includeAnalysis?: boolean
    taskId?: string
  } = {},
): Promise<{ blob: Blob; filename: string; reused: boolean }> {
  if (!images.length && !options.structured) throw new Error('请先上传试卷图片')
  return postBinary(
    '/api/paper-tools/images-to-word',
    {
      images: images.map((i) => ({ base64: i.base64, name: i.name })),
      title: options.title,
      subject: options.subject,
      structured: options.structured || undefined,
      includeAnalysis: options.includeAnalysis === true,
      taskId: options.taskId,
    },
    '试卷.docx',
    300000,
  )
}

/**
 * 重建模式（重手写卷）：把结构化 IR 送 POST /api/paper/render → 服务端 IR→docx→PDF → 下载。
 * 与 imagesToPdf 不同：这条走 render 统一出口，是「重手写卷」能力的可见入口。
 */
export async function renderRebuiltPdf(
  ir: StructuredPaper | { markdown: string } | unknown[],
  options: {
    filename?: string
    title?: string
    figures?: StructuredPaper['figures']
    layout?: Record<string, unknown>
  } = {},
): Promise<{ blob: Blob; filename: string; reused: boolean }> {
  return postBinary(
    '/api/paper/render',
    { ir, format: 'pdf', filename: options.filename, figures: options.figures, layout: options.layout, requireComplete: true },
    '重建卷.pdf',
    300000,
  )
}

/** 增值服务：整卷 AI 动画讲解包（服务端扣 15 积分，失败自动退还） */
export async function buildExplainPackage(
  structured: StructuredPaper,
  options: { title?: string; subject?: string; grade?: string; maxQuestions?: number; taskId?: string } = {},
): Promise<{ blob: Blob; filename: string; reused: boolean }> {
  return postBinary(
    '/api/paper-tools/explain-package',
    {
      structured,
      title: options.title,
      subject: options.subject || '数学',
      grade: options.grade || '高一',
      maxQuestions: options.maxQuestions || 3,
      taskId: options.taskId,
    },
    '动画讲解.zip',
    600000,
  )
}

/** 生成讲解脚本 */
export async function generateExplainScript(input: {
  question: string
  answer?: string
  analysis?: string
  subject?: string
  grade?: string
  style?: string
}): Promise<ExplainScript> {
  const url = `${getTeacherApiBase().replace(/\/$/, '')}/api/paper-tools/explain-script`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    throw new Error('服务端返回格式异常')
  }
  if (!res.ok || !json?.success) {
    throw new Error(json?.message || `讲解脚本生成失败（${res.status}）`)
  }
  return json.script as ExplainScript
}

/** 生成讲解视频方案（脚本 + 配音稿 + 录制参数） */
export async function generateExplainVideo(input: {
  question: string
  answer?: string
  analysis?: string
  subject?: string
  grade?: string
  style?: string
}): Promise<{ script: ExplainScript; narration: string; videoPlan: VideoPlan }> {
  const url = `${getTeacherApiBase().replace(/\/$/, '')}/api/paper-tools/explain-video`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    throw new Error('服务端返回格式异常')
  }
  if (!res.ok || !json?.success) {
    throw new Error(json?.message || `讲解视频生成失败（${res.status}）`)
  }
  return { script: json.script, narration: json.narration, videoPlan: json.videoPlan }
}
