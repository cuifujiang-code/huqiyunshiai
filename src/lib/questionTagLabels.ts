/**
 * 题库标签中文化（学科网标准）
 *
 * 数据库里保留机器可读的原始值（year:2024 / region:浙江 / zj_final_exam），
 * 供 SQL 深筛使用；所有面向用户的卡片、筛选项、详情一律经过本模块映射，
 * 绝不允许英文技术标识直接暴露给老师/学生/家长。
 */

const EXACT_LABELS: Record<string, string> = {
  zj_final_exam: '真题卷',
  zj_paper: '真题卷',
  zj_exam: '真题卷',
  zj_clean_regen: '真题卷',
  '真题卷': '真题卷',
  综合题型: '综合题',
  结构化提取: '结构化提取',
  含公式占位符: '公式待补',
  含图片占位符: '图片待补',
  coverage_warning: '覆盖预警',
  has_analysis: '含解析',
  'has_analysis=true': '含解析',
  'has_analysis=false': '无解析',
  personal: '我的题',
  public: '公开题',
}

const REGION_PREFIXES = ['region:', 'region_']
const YEAR_RE = /^year[:_-]?(\d{4})$/i
const EXAM_RE = /^exam[:_-](.+)$/i
const SOURCE_RE = /^source_type[:_-](.+)$/i

/** 单个标签 → 中文业务标签 */
export function formatQuestionTag(raw: string): string {
  const tag = String(raw ?? '').trim()
  if (!tag) return ''

  if (EXACT_LABELS[tag]) return EXACT_LABELS[tag]

  const year = YEAR_RE.exec(tag)
  if (year) return `${year[1]}年`

  for (const prefix of REGION_PREFIXES) {
    if (tag.startsWith(prefix)) {
      const region = tag.slice(prefix.length).trim()
      return region || '全国'
    }
  }

  const exam = EXAM_RE.exec(tag)
  if (exam) return exam[1].trim()

  const source = SOURCE_RE.exec(tag)
  if (source) return EXACT_LABELS[source[1]] || source[1]

  return tag
}

/** 标签数组 → 去重后的中文业务标签 */
export function formatQuestionTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of tags) {
    const label = formatQuestionTag(String(raw ?? ''))
    if (!label || seen.has(label)) continue
    seen.add(label)
    out.push(label)
  }
  return out
}
