/**
 * 日期安全工具
 *
 * 痛点：后端 pg 会把 date 序列化成 "2026-01-01T00:00:00.000Z"，
 * 直接拼 `T00:00:00` 会得到 Invalid Date → 页面显示 "NaN 天"。
 * 所有跨端日期计算统一走这里。
 */

/** 取日期部分（YYYY-MM-DD），兼容 Date 对象 / ISO 字符串 / 纯日期 */
export function toDay(input?: string | Date | null): string {
  if (!input) return ''
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? '' : input.toISOString().slice(0, 10)
  }
  return String(input).slice(0, 10)
}

export function parseDay(input?: string | Date | null): Date | null {
  const d = toDay(input)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null
  const dt = new Date(`${d}T00:00:00`)
  return Number.isNaN(dt.getTime()) ? null : dt
}

/** 两个日期相差天数（始终非负） */
export function daysBetween(a?: string | Date | null, b?: string | Date | null): number {
  const d1 = parseDay(a)
  const d2 = parseDay(b)
  if (!d1 || !d2) return 0
  return Math.max(0, Math.round((d2.getTime() - d1.getTime()) / 86400000))
}

/** 格式化为 2026.12.01 */
export function fmtDate(input?: string | Date | null): string {
  const d = parseDay(input)
  if (!d) return '—'
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

/** 今天（YYYY-MM-DD） */
export function todayStr(): string {
  return new Date().toISOString().slice(0, 10)
}
