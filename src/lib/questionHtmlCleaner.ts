/**
 * 题库展示层 HTML 兜底清洗
 *
 * 数据库侧已由 clean_question_html.mjs 做一次性清洗，入库侧由
 * questionComplianceGuard.js 做硬拦截。这里再兜一层，确保即使有历史
 * 脏数据绕过了后端，用户看到的也绝不会是满屏 <p> 或截断的 <img>。
 */

const IMG_TAG_RE = /<img\b[^>]*\/?>/gi
const STRIPPED_TAG_RE = /<\/?(?:p|div|span|section|article|ul|ol|li|h[1-6]|strong|em|b|i|u)\b[^>]*>/gi
const BR_RE = /<br\s*\/?>/gi
const HR_RE = /<hr\s*\/?>/gi

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))
  return m?.[1] ?? ''
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 把任意形态的 <img> 收敛成唯一合法的富文本形态 */
export function canonicalizeImgTag(tag: string): string {
  const src = attr(tag, 'src').trim()
  if (!src) return ''
  const alt = attr(tag, 'alt').trim()
  return `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" class="question-figure" loading="lazy" />`
}

/** 题干/答案/解析展示前清洗：去裸标签、规范化图片 */
export function cleanQuestionRichText(raw: unknown): string {
  let s = String(raw ?? '')
  if (!s) return ''
  s = s.replace(IMG_TAG_RE, canonicalizeImgTag)
  s = s.replace(STRIPPED_TAG_RE, '')
  s = s.replace(BR_RE, '\n').replace(HR_RE, '\n')
  // 截断的 <img 残片直接移除，避免裸标签漏到屏幕上
  s = s.replace(/<img\b[^>]*$/gi, '')
  return s
}

/** 选项展示前清洗：去裸标签 + 去掉自带字母前缀（渲染层统一画字母） */
export function cleanDisplayOptions(options: unknown): string[] {
  let arr: string[] = []
  if (Array.isArray(options)) arr = options.map((x) => String(x ?? ''))
  else if (options && typeof options === 'object') arr = Object.values(options).map((x) => String(x ?? ''))
  else if (typeof options === 'string' && options.trim()) {
    arr = options.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  }

  return arr
    .map((x) => cleanQuestionRichText(x).replace(/^[A-Ha-h]\s*[.．、,，)）:：]\s*/, '').trim())
    .filter(Boolean)
}

/** 是否含用户不可见的裸 HTML 标签（用于断言/自检） */
export function hasBareHtmlTag(raw: unknown): boolean {
  const s = String(raw ?? '')
  return /<\/?(?:p|div|span|section|article|ul|ol|li|h[1-6])\b/i.test(s)
}
