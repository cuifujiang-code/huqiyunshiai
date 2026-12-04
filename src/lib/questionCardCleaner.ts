/**
 * 组卷页题库卡片清洗内核（2026-11-28）
 *
 * 修复三个硬伤：
 * 1. 早期批量拆题 OCR 丢包，题干塞满【公式】占位符 → 后端深筛已过滤占比 >10% 的废题，
 *    这里仍暴露占比计算，供 UI 提示使用。
 * 2. 解析段（【分析】【详解】【小问N详解】【点睛】）被塞进 content 字段 → 卡片只展示纯题干，
 *    解析收进「查看详情」。
 * 3. A/B/C/D 被挤进一条字符串 → 按选项边界拆分，保证两列 Grid 不错位。
 *
 * 与后端 teacher-api/server/teacher/questionFilterStore.js 的 CLEAN_CONTENT_SQL 口径一致。
 */

const ANALYSIS_MARKER_RE =
  /【(?:分析|详解|解析|点睛|小问\s*\d+\s*详解|小问\s*\d+\s*答案|思路点拨|易错点)】/
const SCORE_RESIDUE_RE = /…\s*\d+\s*分/g
const OPTION_BOUNDARY_RE = /(?=(?:^|\s)[A-D][\.．、]\s)/g
/** img 标签整体视为一个原子，禁止在限长截断时被切半截（切坏会退化成裸文本） */
const IMG_TAG_RE = /<img\b[^>]*>/gi
const IMG_ATOM = '\u0001'

/** 题干中【公式】占位符的字数占比（每个占位符按 4 字计） */
export function formulaPlaceholderRatio(text: string): number {
  const s = String(text || '')
  if (!s.length) return 0
  return ((s.match(/【公式】/g) || []).length * 4) / s.length
}

/** 是否含需要折叠的解析段 */
export function hasAnalysisSection(text: string): boolean {
  return ANALYSIS_MARKER_RE.test(String(text || ''))
}

/**
 * 卡片展示用纯题干：截断解析段、清除分值残留、限长 200 字。
 * 残留的少量【公式】占位符保留黄底提示（后端已剔除占比 >10% 的废题）。
 */
export function cleanQuestionContent(raw: string, maxLen = 200): string {
  // 合规底线：先整张删除 supabase 旧云端图片，再清除任何 supabase 字眼。
  // 绝不允许失效旧链接出现在卡片摘要里（避免留下 src 为空的破图）。
  let s = String(raw || '')
    .replace(/<img\b[^>]*\bsrc\s*=\s*["'][^"']*supabase[^"']*["'][^>]*>/gi, '')
    .replace(/supabase/gi, '')

  // 先把 <img> 换成单字符原子：限长截断不会切坏标签，也不会把图片丢掉
  const imgs: string[] = []
  s = s.replace(IMG_TAG_RE, (tag) => {
    imgs.push(tag)
    return IMG_ATOM
  })

  const m = s.match(ANALYSIS_MARKER_RE)
  if (m && typeof m.index === 'number' && m.index > 0) s = s.slice(0, m.index)
  s = s.replace(SCORE_RESIDUE_RE, '').trim()
  if (s.length > maxLen) s = `${s.slice(0, maxLen).trimEnd()}…`

  // 按原顺序还原图片标签；并统计截断后保留的图片原子数
  let i = 0
  let kept = 0
  const restored = s.replace(new RegExp(IMG_ATOM, 'g'), () => {
    kept += 1
    return imgs[i++] || ''
  })
  // 斩草除根：题干往往很长，图片排在 200 字之后会被整体截掉。
  // 凡原 content 有图但截断结果没保留全，把丢失的图补到末尾——
  // 宁可卡片尾部多一张图，也绝不让老师看到"有图题却没图"的半成品。
  if (kept < imgs.length) {
    const missing = imgs.slice(kept).join('')
    return `${restored}\n${missing}`
  }
  return restored
}

/** 拆分挤在单条字符串里的 A./B./C./D. 选项，保证前端 Grid 两列均分 */
export function normalizeCardOptions(options: unknown): string[] {
  let arr: string[] = []
  if (Array.isArray(options)) arr = options.map((x) => String(x ?? ''))
  else if (options && typeof options === 'object') arr = Object.values(options).map((x) => String(x ?? ''))
  else if (typeof options === 'string' && options.trim()) arr = [options]

  // 早期导入会把小题号（"6." / "7."）当成选项存进来，剔除这类碎片
  const isQuestionNumber = (x: string) => /^\d{1,3}[\.．、]?$/.test(x)
  const out: string[] = []
  for (const raw of arr) {
    const s = String(raw || '').trim()
    if (!s) continue
    const parts = s.split(OPTION_BOUNDARY_RE).map((x) => x.trim()).filter(Boolean)
    if (parts.length > 1) out.push(...parts.filter((x) => !isQuestionNumber(x)))
    else if (!isQuestionNumber(s)) out.push(s)
  }
  return out.slice(0, 4)
}
