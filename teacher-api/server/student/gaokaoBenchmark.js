/**
 * 高考数学基准数据模块
 *
 * 数据来源（权威性分级）：
 *   1. 教育部《2026 年高考试题分析（2027 版）》—— 逐题【考查目标】【试题分析】【试题亮点】，最高权威
 *   2. 2024 年高考数学评分细则（官方评分标准）、2023 新高考全国Ⅰ卷评分细则
 *   3. 教育部教育考试院《高考试题分析及解题精选》《高考蓝皮书·高考政策与命题解读》
 *   4. 官方《高考真题分类汇编》14 大专题体系
 *
 * 覆盖：2021—2026 全国Ⅰ卷 6 套 + 2026 全国Ⅱ卷/北京卷/上海卷/天津卷
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 基准数据文件位置（部署时与代码同级） */
const CANDIDATES = [
  path.join(__dirname, 'data', 'benchmark.json'),
  path.join(__dirname, '..', 'data', 'benchmark.json'),
  path.join(__dirname, '..', '..', 'data', 'benchmark.json'),
  '/var/teacher-api/data/benchmark.json',
]

let _cache = null

/** 载入高考基准数据 */
export function loadGaokaoBenchmark() {
  if (_cache) return _cache
  for (const p of CANDIDATES) {
    try {
      if (fs.existsSync(p)) {
        _cache = JSON.parse(fs.readFileSync(p, 'utf8'))
        return _cache
      }
    } catch (err) {
      console.warn('[gaokaoBenchmark] 读取失败:', p, err?.message)
    }
  }
  console.warn('[gaokaoBenchmark] 未找到 benchmark.json，高考对标将降级')
  _cache = null
  return null
}

/**
 * 生成数学科目的高考对标文本（供 AI prompt 使用）
 * @param {object} row 数学成绩 {score, avg, max}
 */
export function buildMathBenchmarkText(row) {
  const bm = loadGaokaoBenchmark()
  if (!bm) return ''

  const score = Number(row?.score ?? 0)
  const max = Number(row?.max ?? 150)
  const rate = max > 0 ? score / max : 0

  const topics = Object.entries(bm.topicBaseline || {})
    .sort((a, b) => b[1].avgScore - a[1].avgScore)
  const diffs = Object.entries(bm.difficultyBaseline || {})
  const types = Object.entries(bm.typeBaseline || {})

  // 按得分率估算"已达成的层次"（顺序必须是 基础→中档→压轴，不能依赖中文排序）
  const DIFF_ORDER = ['基础', '中档', '压轴']
  const reached = []
  let acc = 0
  for (const lvl of DIFF_ORDER) {
    const v = bm.difficultyBaseline?.[lvl]
    if (!v) continue
    acc += v.avgScore
    if (rate * 150 >= acc) reached.push(lvl)
  }

  return `## 数学·高考对标基准（2021—2026 全国Ⅰ卷 6 套实测均值）

**当前成绩**：${score} 分（满分 ${max}），得分率 ${(rate * 100).toFixed(1)}%

### 题型结构基准（2024 年起定型）
${Object.entries(bm.paperStructure?.['2024-2026'] || {})
    .map(([k, v]) => `- ${k}：${v}`).join('\n')}

### 难度分层基准（占总分比例）
${['基础', '中档', '压轴'].map((l) => {
    const v = bm.difficultyBaseline?.[l]
    return v ? `- ${l}：约 ${v.avgPct}%（${v.avgScore} 分）` : ''
}).filter(Boolean).join('\n')}

按当前得分率估算，**已稳拿的层次**：${reached.length ? reached.join('、') : '尚未稳拿任何完整层次'}
${reached.includes('基础') ? '' : '⚠ 基础题（约 24—40% 分值）尚未拿下，这属于必须清零的失分。'}

### 专题分值基准（六年均值，按分值降序）
${topics.map(([, v]) => `- ${v.name}：年均 ${v.avgScore} 分（占 ${v.avgPct}%），逐年区间 ${v.minScore}—${v.maxScore} 分`).join('\n')}

### 诊断口径要求（必须遵守）
1. **基础题失分 = 致命伤**：基础题考查教材原貌与计算准确率，不是能力问题。必须在诊断中单列。
2. **中档题失分 = 分水岭**：考查"知识点在教材上但设问需要转换"，缺的是同类题训练量。
3. **压轴题失分 = 常态**：约 27%—33% 分值，不必投入过多时间，但要保证写出有效步骤争取过程分。
4. **单选全对是底线**；多选注意"漏选得一半"规则；解答题要"踩点给分"。
5. 涉及专题判断时，**以教育部官方试题分析的表述为准**（见下方官方考点）。
${Object.entries(bm.officialTopicNotes || {}).slice(0, 20).map(([no, v]) =>
    `- 2026全国Ⅰ卷第${no}题【考查目标】${String(v.goal).slice(0, 110)}`).join('\n')}
`.trim()
}

/**
 * 纯规则版高考对标（不依赖 AI，兜底/快速返回用）
 */
export function buildMathBenchmarkSummary(row) {
  const bm = loadGaokaoBenchmark()
  if (!bm) return null
  const score = Number(row?.score ?? 0)
  const max = Number(row?.max ?? 150)
  const rate = max > 0 ? score / max : 0

  const diffs = Object.entries(bm.difficultyBaseline || {})
    .map(([lvl, v]) => ({
      level: lvl,
      avgPct: v.avgPct,
      avgScore: v.avgScore,
      // 该层次内的期望得分上限（得分率 × 该层次分值）
      expected: Math.round(v.avgScore * rate * 10) / 10,
    }))

  return {
    score, max,
    rate: Math.round(rate * 1000) / 1000,
    difficultyBenchmark: diffs,
    topicBenchmark: Object.entries(bm.topicBaseline || {})
      .map(([id, v]) => ({ id, name: v.name, avgScore: v.avgScore, avgPct: v.avgPct }))
      .sort((a, b) => b.avgScore - a.avgScore),
    typeBenchmark: bm.typeBaseline || {},
    paperStructure: bm.paperStructure || {},
  }
}
