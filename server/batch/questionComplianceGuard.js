/**
 * 题库入库合规守卫（2026-11-30 合规闭环）
 *
 * 铁律：
 *  1. content / options / analysis 三个字段中，只要出现任何 `supabase` 字眼，
 *     该题一律不准入库，并打 COMPLIANCE_ALERT 日志报警。
 *  2. 图片 URL 必须是本站 https://huqiyunshiai.online/storage/... ，
 *     或内嵌 data:image/... base64；其它 http(s) 外链一律拒绝入库。
 *  3. 历史半成品（[图片:N]、[图片占位符]、【公式待补】）同样拒绝入库。
 *  4. 裸 HTML 标签（<p>/<div>/<span> 等）、截断/未闭合/无 src 的 <img> 零容忍。
 *
 * 所有题库入库闸门必须调用本模块；本模块零外部依赖，便于线上热部署。
 */

const IMG_SRC_RE = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi
const LOCAL_IMG_RE = /^https:\/\/huqiyunshiai\.online\/storage\//i
const DATA_IMG_RE = /^data:image\//i

// 入库时内嵌图多为 data:image base64。10KB 图片对应约 13,600 字符，
// 低于此长度的基本都是图标/表情/损坏占位（线上曾出现 1.7KB 黑底小黄人）。
const BAD_INLINE_IMG_RE = /<img\b[^>]*\bsrc\s*=\s*["']data:image\/[^"']{0,13000}["'][^>]*>/gi

/**
 * 移除过小的内嵌图片标签（保留题干）。返回新行，不修改入参。
 * 注意：只清 data: 内嵌图；外链图由 complianceViolationReasons 的白名单规则处理。
 */
export function stripTinyInlineImages(row) {
  if (!row || typeof row.content !== 'string') return row
  const cleaned = row.content.replace(BAD_INLINE_IMG_RE, '')
  if (cleaned === row.content) return row
  return { ...row, content: cleaned }
}

function fieldToString(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * 裸 HTML 铁律（2026-12-01 地狱级题库升级）：
 * 题库字段是「纯文本 + LaTeX + 合法 <img>」，绝不允许 <p>/<div>/<span> 等
 * 裸标签，也绝不允许截断/未闭合/无 src 的 <img>。命中即拒绝入库。
 */
export function htmlGuardViolations(text) {
  const s = String(text ?? '')
  if (!s) return []
  const reasons = []
  if (/<\/?p(?:\s|>)/i.test(s)) reasons.push('裸p标签')
  if (/<\/?(?:div|span|section|article|ul|ol|li|h[1-6]|strong|em|b|i|u|a)(?:\s|>)/i.test(s)) {
    reasons.push('裸HTML标签')
  }
  if (/<[a-zA-Z][^>]*$/.test(s)) reasons.push('截断HTML标签')
  const imgOpens = (s.match(/<img\b/gi) || []).length
  const imgComplete = (s.match(/<img\b[^>]*>/gi) || []).length
  if (imgOpens > imgComplete) reasons.push('未闭合img标签')
  for (const tag of s.match(/<img\b[^>]*>/gi) || []) {
    if (!/\bsrc\s*=\s*["'][^"']+["']/i.test(tag)) reasons.push('img缺少src')
  }
  return [...new Set(reasons)]
}

/**
 * 返回违规原因数组（空数组 = 合规）。
 * @param {object} row 待入库题目行
 * @returns {string[]}
 */
export function complianceViolationReasons(row) {
  const reasons = []
  const allParts = []

  for (const key of ['content', 'options', 'analysis']) {
    const s = fieldToString(row?.[key])
    allParts.push(s)
    if (/supabase/i.test(s)) reasons.push(`${key}:supabase`)
    if (/\[图片[:：]?\d+\]/.test(s)) reasons.push(`${key}:图片占位符`)
    if (/\[图片占位符\]/.test(s)) reasons.push(`${key}:图片占位符`)
    if (/【公式待补】/.test(s)) reasons.push(`${key}:公式待补`)
    // 【公式】= OCR 未替换的公式占位符，印到卷子上就是满屏垃圾，绝不入库
    if (/【公式】/.test(s)) reasons.push(`${key}:公式占位符`)
    // 裸 HTML / 截断 img 零容忍
    for (const violation of htmlGuardViolations(s)) reasons.push(`${key}:${violation}`)
  }

  const all = allParts.join('\n')
  const srcs = []
  for (const m of all.matchAll(IMG_SRC_RE)) srcs.push(m[1])
  for (const src of srcs) {
    if (!/^https?:\/\//i.test(src)) continue // data:image 等内嵌图直接放行
    if (LOCAL_IMG_RE.test(src) || DATA_IMG_RE.test(src)) continue
    reasons.push(`外链图片:${String(src).slice(0, 90)}`)
  }

  return [...new Set(reasons)]
}

/** 单行是否违规 */
export function isComplianceViolation(row) {
  return complianceViolationReasons(row).length > 0
}

/**
 * 批量过滤，命中即丢弃并打报警日志。
 * @param {Array<object>} rows
 * @param {object} ctx 上下文（batchId / teacherId / entry）
 * @returns {{rows: Array<object>, rejected: number, samples: Array<object>}}
 */
export function filterCompliantRows(rows, ctx = {}) {
  const list = Array.isArray(rows) ? rows : []
  const kept = []
  const rejectedSamples = []
  let rejected = 0

  for (const raw of list) {
    // 先剥掉过小的内嵌图（不弃题），再做合规判定
    const row = stripTinyInlineImages(raw)
    const reasons = complianceViolationReasons(row)
    if (reasons.length === 0) {
      kept.push(row)
      continue
    }
    rejected += 1
    if (rejectedSamples.length < 5) {
      rejectedSamples.push({
        id: row?.id || '',
        reasons,
        preview: String(row?.content || '').slice(0, 120),
      })
    }
  }

  if (rejected > 0) {
    console.error('[COMPLIANCE_ALERT][题库入库前置拦截] 违规题已丢弃，禁止入库', {
      ...ctx,
      rejected,
      samples: rejectedSamples,
    })
  }

  return { rows: kept, rejected, samples: rejectedSamples }
}

export default {
  complianceViolationReasons,
  isComplianceViolation,
  filterCompliantRows,
}
