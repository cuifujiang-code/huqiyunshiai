/** 辅导书 OCR 图形区域 — 从原图页直接裁剪嵌入 */

import type { BookChapter } from '../types/teacher'

export interface SourcePageImage {
  name: string
  base64: string
  mimeType?: string
}

export interface FigureBox {
  pageIndex: number
  x: number
  y: number
  w: number
  h: number
}

const FIGURE_MARKER_RE =
  /\[FIGURE(?::(\d+))?(?::([\d.]+),([\d.]+),([\d.]+),([\d.]+))?(?:\s+page=(\d+)\s+x=([\d.]+)\s+y=([\d.]+)\s+w=([\d.]+)\s+h=([\d.]+))?(?:\|题[:：]([^\]]+))?\]/gi

const FIGURE_TEXT_RE = /\[图形[^\]]*\]/g

function pageSrc(page: SourcePageImage): string {
  const mime = page.mimeType || 'image/png'
  const raw = page.base64.replace(/^data:[^;]+;base64,/, '')
  return `data:${mime};base64,${raw}`
}

/** 从原图页按归一化坐标 (0~1) 裁剪区域，返回 data URL */
export function cropImageRegion(page: SourcePageImage, box: FigureBox): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const sx = Math.max(0, Math.min(1, box.x)) * img.naturalWidth
      const sy = Math.max(0, Math.min(1, box.y)) * img.naturalHeight
      const sw = Math.max(8, Math.min(img.naturalWidth - sx, box.w * img.naturalWidth))
      const sh = Math.max(8, Math.min(img.naturalHeight - sy, box.h * img.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(sw)
      canvas.height = Math.round(sh)
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('无法创建画布'))
        return
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => reject(new Error('原图加载失败'))
    img.src = pageSrc(page)
  })
}

function parseMarkerMatch(m: RegExpExecArray): FigureBox | null {
  const pageIndex = Number(m[1] ?? m[6] ?? 1) - 1
  const x = Number(m[2] ?? m[7])
  const y = Number(m[3] ?? m[8])
  const w = Number(m[4] ?? m[9])
  const h = Number(m[5] ?? m[10])
  if (![x, y, w, h].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) return null
  if (x + w > 1.001 || y + h > 1.001) return null   // 越界标记一律判为不可靠
  if (w < 0.02 || h < 0.02) return null
  return { pageIndex, x, y, w, h }
}

/** 题干指纹：去掉公式/标签/标点，只留可比对的中英文数字 */
function stemKey(text: string): string {
  return String(text || '')
    .replace(/\$+[^$]*\$+/g, ' ')
    .replace(/【[^】]*】|\[[^\]]*\]/g, ' ')
    .replace(/[^0-9A-Za-z\u4e00-\u9fa5]/g, '')
    .toLowerCase()
}

/** OCR 标记里的「|题:xxx」与该 block 的题干是否同一道题 */
function ownerMatches(owner: string, blockText: string): boolean {
  const a = stemKey(owner)
  const b = stemKey(blockText)
  if (a.length < 4 || b.length < 4) return false  // 任一方文字太短，不可采信
  return b.includes(a) || a.includes(b.slice(0, Math.min(b.length, Math.max(8, a.length))))
}

/**
 * 文本反查坐标：用题干文本在指定页 OCR 文本中定位，确认这题确实在该页。
 * 无分页文本时不额外否决（仍由 |题: 归属校验把关）。
 */
function pageContainsStem(pageText: string | undefined, blockText: string): boolean {
  if (!pageText) return true
  const key = stemKey(blockText)
  if (key.length < 6) return true
  const hay = stemKey(pageText)
  // 题干前常有「例1」「题目：」等前缀，用滑动窗口比对正文片段
  for (let i = 0; i < Math.min(10, key.length - 5); i++) {
    if (hay.includes(key.slice(i, i + 6))) return true
  }
  return false
}

export interface FigureResolveOptions {
  /** 当前块的题干文本（用于 |题: 归属校验） */
  ownerStem?: string
  /** 按页拆分的 OCR 文本（用于题干→页码反查） */
  pageTexts?: string[]
}

const FIGURE_MISSING = '\n请上传原图\n'

/** 将文本中的 [FIGURE:...] 标记替换为 <img> 裁剪图（题干归属 + 页码反查双重校验） */
export async function replaceFigureMarkersInText(
  text: string,
  pages: SourcePageImage[],
  options: FigureResolveOptions = {},
): Promise<string> {
  if (!text?.trim() || !pages.length) return text

  const parts: string[] = []
  let last = 0
  let m: RegExpExecArray | null
  FIGURE_MARKER_RE.lastIndex = 0

  while ((m = FIGURE_MARKER_RE.exec(text)) !== null) {
    parts.push(text.slice(last, m.index))
    const box = parseMarkerMatch(m)
    const owner = String(m[11] || '').trim()
    const ownerStem = String(options.ownerStem || '')
    const pageText = box ? options.pageTexts?.[box.pageIndex] : undefined

    // 反查：题干必须在标记所指页面的 OCR 文本中出现；且 |题: 归属必须与本题一致
    const pageHit = box && pageText !== undefined && pageContainsStem(pageText, ownerStem || text)
    const ownerHit = !owner || owner === '未知'
      ? Boolean(pageHit)                         // 无归属标记：只有文本反查命中才敢贴
      : Boolean(ownerStem && ownerMatches(owner, ownerStem)) && Boolean(pageHit)

    const page = box ? pages[box.pageIndex] : null
    if (box && page && ownerHit) {
      try {
        const dataUrl = await cropImageRegion(page, box)
        parts.push(`\n<img src="${dataUrl}" alt="本题图形" class="book-figure max-w-full h-auto my-2" />\n`)
      } catch {
        parts.push(FIGURE_MISSING)                // 裁切失败宁可留白
      }
    } else {
      parts.push(FIGURE_MISSING)                  // 归属/页码/坐标不可靠 → 留白，绝不贴错图
    }
    last = m.index + m[0].length
  }
  parts.push(text.slice(last))
  // [图形N] 无坐标无归属，无法精确定位 → 留白
  return parts.join('').replace(FIGURE_TEXT_RE, FIGURE_MISSING)
}

/** 批量处理所有章节块中的图形标记（题干反查，错配留白） */
export async function embedFiguresInChapters(
  chapters: BookChapter[],
  pages: SourcePageImage[],
  pageTexts: string[] = [],
): Promise<BookChapter[]> {
  if (!pages.length) return chapters
  const next = structuredClone(chapters) as BookChapter[]
  for (const ch of next) {
    for (const sec of ch.sections) {
      for (const block of sec.blocks) {
        const text = String(block.content || '')
        if (text.includes('[FIGURE') || text.includes('[图形')) {
          const ownerStem = text.replace(FIGURE_MARKER_RE, ' ').replace(FIGURE_TEXT_RE, ' ').slice(0, 200)
          block.content = await replaceFigureMarkersInText(text, pages, { ownerStem, pageTexts })
        }
      }
    }
  }
  return next
}

/**
 * 校验页归属：标记页码必须落在有效页面范围内，否则视为不可靠。
 * 供导入后自检使用——发现不可靠标记时前端显示"图片待手动上传"而非错图。
 */
export function auditFigureMarkers(chapters: BookChapter[], pageCount: number): { reliable: number; unreliable: number; details: string[] } {
  let reliable = 0, unreliable = 0
  const details: string[] = []
  FIGURE_MARKER_RE.lastIndex = 0
  const scan = (text: string, where: string) => {
    let m: RegExpExecArray | null
    FIGURE_MARKER_RE.lastIndex = 0
    while ((m = FIGURE_MARKER_RE.exec(text)) !== null) {
      const box = parseMarkerMatch(m)
      if (box && box.pageIndex >= 0 && box.pageIndex < pageCount) reliable++
      else { unreliable++; details.push(`${where}: ${m[0].slice(0, 60)}`) }
    }
  }
  for (const ch of chapters) for (const sec of ch.sections) for (const b of sec.blocks) scan(String(b.content || ''), `${ch.title}/${sec.title}`)
  return { reliable, unreliable, details }
}

export function imgTagFromDataUrl(dataUrl: string, alt = '图形'): string {
  return `\n<img src="${dataUrl}" alt="${alt}" class="book-figure max-w-full h-auto my-2" />\n`
}
