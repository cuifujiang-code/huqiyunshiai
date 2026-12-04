/**
 * 文件名解析单元测试用例（可在浏览器控制台或 vitest 中运行）
 */
import { parsePaperFilename } from './paperFilenameParser'
import type { PaperCategory } from '../types/paper'

const MOCK_CATEGORIES: PaperCategory[] = [
  { id: 'c1', parent_id: null, category_name: '期末', sort: 5 },
  { id: 'c2', parent_id: null, category_name: '期中', sort: 4 },
  { id: 'c3', parent_id: null, category_name: '周测', sort: 2 },
  { id: 'c4', parent_id: 'g1', category_name: '二轮专题', sort: 2 },
  { id: 'g1', parent_id: null, category_name: '高考复习', sort: 6 },
]

const CASES = [
  {
    name: '示例1-浙江期末',
    file: '浙江宁波市镇海中学2025-2026学年第二学期期末考试高一年级数学试卷.pdf',
    expect: { subject: '数学', area: '浙江-宁波', exam_year: 2026, grade: '高一', term: '下学期', categoryName: '期末' },
  },
  {
    name: '示例2-二轮含答案',
    file: '2026年高三二轮专题复习数学周测卷（含答案）.zip',
    expect: { subject: '数学', exam_year: 2026, grade: '高三', categoryName: '二轮专题', has_answer: true },
  },
  {
    name: '示例3-杭州期中',
    file: '杭州市2025学年第一学期九年级期中数学联考.docx',
    expect: { subject: '数学', area: '浙江-杭州', exam_year: 2025, grade: '九年级', term: '上学期', categoryName: '期中' },
  },

  // ── 学科识别（8 科全量）────────────────────────────────────
  // 注：categoryName 只有在 MOCK_CATEGORIES 里存在对应分类时才会回填
  { name: '学科-物理', file: '山东省2024届高三物理一模试题（山东卷）.pdf',
    expect: { subject: '物理', grade: '高三' } },
  { name: '学科-化学', file: '2025-2026学年高一上学期化学期末考试卷.docx',
    expect: { subject: '化学', grade: '高一', term: '上学期', categoryName: '期末' } },
  { name: '学科-生物', file: '2025学年高一下学期生物期中试卷.pdf',
    expect: { subject: '生物', grade: '高一', term: '下学期', categoryName: '期中' } },
  { name: '学科-语文', file: '2025-2026学年七年级上学期语文期末试题.docx',
    expect: { subject: '语文', grade: '七年级', term: '上学期', categoryName: '期末' } },
  { name: '学科-英语', file: '2026届高三英语二轮复习周测（含解析）.pdf',
    expect: { subject: '英语', grade: '高三', has_analysis: true } },
  { name: '学科-历史', file: '2025-2026学年九年级上册历史期末试卷.docx',
    expect: { subject: '历史', grade: '九年级', categoryName: '期末' } },
  { name: '学科-地理', file: '2024-2025学年高一下学期地理期中考试.pdf',
    expect: { subject: '地理', grade: '高一', term: '下学期', categoryName: '期中' } },

  // ── 边界：不识别错学科 ─────────────────────────────────────
  { name: '边界-无学科', file: '2025-2026学年高一上学期期末考试.pdf',
    expect: { subject: undefined } },
  { name: '边界-理综不推断', file: '2025届高三理综一模.pdf',
    expect: { subject: undefined } },
  { name: '边界-历史非历史学', file: '2025-2026学年高一上学期期末考试.pdf',
    expect: { subject: undefined } },
]

export function runPaperFilenameParserTests(): void {
  let pass = 0
  let fail = 0
  for (const c of CASES) {
    const r = parsePaperFilename(c.file, MOCK_CATEGORIES)
    const bad: string[] = []
    for (const [k, v] of Object.entries(c.expect)) {
      const got = (r as unknown as Record<string, unknown>)[k]
      if (got !== v) bad.push(`${k}: 期望 ${JSON.stringify(v)} 实得 ${JSON.stringify(got)}`)
    }
    if (bad.length) {
      fail++
      console.error(`✗ [${c.name}]`, bad.join('; '), '\n   全量=', r)
    } else {
      pass++
      console.log(`✓ [${c.name}]`, r)
    }
  }
  console.log(`\n解析器测试：通过 ${pass} / ${pass + fail}`)
  if (fail > 0) throw new Error(`${fail} 个用例未通过`)
}
