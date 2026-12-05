/**
 * server/paperTools/specTable.js —— 双向细目表（最小版）
 * IR/试卷 Markdown → Excel 四列：题号 / 知识点 / 难度 / 分值
 */
import * as XLSX from 'xlsx'

const KP_RULES = [
  [/集合|交集|并集|补集/, '集合'],
  [/复数|虚数单位/i, '复数'],
  [/向量|数量积|投影/, '平面向量'],
  [/函数|导数|单调|零点|定义域|奇偶/, '函数与导数'],
  [/数列|等差|等比|递推|通项/, '数列'],
  [/三角|正弦|余弦|解三角形|角度/, '三角函数'],
  [/不等式|基本不等式|范围/, '不等式'],
  [/圆|椭圆|双曲线|抛物线|直线|离心率/, '解析几何'],
  [/棱|面|空间|二面角|三棱锥|正方体|体积|外接球/, '立体几何'],
  [/概率|统计|样本|期望|方差|回归|分布/, '概率统计'],
]

function guessKnowledge(text = '') {
  for (const [re, name] of KP_RULES) if (re.test(text)) return name
  return '综合'
}

function guessDifficulty(section = '', no = 0) {
  if (/多选题/.test(section)) return '中'
  if (/填空题/.test(section)) return '中'
  if (/解答题|证明题|计算题|综合题|应用题|简答题/.test(section)) return '难'
  return no <= 8 ? '易' : '中'
}

export function buildSpecTableRows(markdown = '') {
  const lines = String(markdown || '').split(/\r?\n/)
  let section = ''
  let perScore = 5
  const rows = []
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      section = line.replace(/^##\s+/, '').trim()
      const m = section.match(/每小题\s*(\d+(?:\.\d+)?)\s*分/)
      perScore = m ? Number(m[1]) : (/解答题|证明题|计算题|综合题|应用题|简答题/.test(section) ? 10 : 5)
      continue
    }
    const m = line.match(/^\s*(\d{1,2})\s*[.．、]\s*([\s\S]*)$/)
    if (!m) continue
    const no = Number(m[1])
    // 题干块：到下一个题号/标题前的文本
    const stem = m[2].slice(0, 400)
    rows.push({
      no,
      section,
      knowledge: guessKnowledge(stem),
      difficulty: guessDifficulty(section, no),
      score: perScore,
    })
  }
  return rows
}

export function buildSpecTableXlsx(markdown = '') {
  const rows = buildSpecTableRows(markdown)
  if (!rows.length) throw new Error('未识别到题号，无法生成细目表')
  const aoa = [['题号', '知识点', '难度', '分值'], ...rows.map((r) => [r.no, r.knowledge, r.difficulty, r.score])]
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = [{ wch: 8 }, { wch: 16 }, { wch: 8 }, { wch: 8 }]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, '双向细目表')
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  return { buffer: Buffer.from(buffer), rows, count: rows.length }
}
