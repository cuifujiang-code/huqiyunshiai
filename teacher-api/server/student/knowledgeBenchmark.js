/**
 * 教材知识点基准模块
 *
 * 数据来源：
 *   · knowledge-tree.json   —— 教材知识点树（12 章 / 32 知识点 / 141 考点），覆盖高考全内容
 *   · knowledge-weights.json —— 每个知识点的高考单卷平均分、占分比、覆盖年份、难度构成
 *   · knowledge-topic-map.json —— 知识点 ↔ 高考 12 大专题映射
 *
 * 权重来源：近五年高考真题（10 套 / 202 道题）逐题考点标注反查，
 *   其中 102 题精确命中考点（教育部官方考查目标 + 真题解题思路关键词），
 *   81 题只到 12 专题，按题库在该专题内的知识点分布比例分摊分值。
 *   守恒校验：各知识点单卷平均分之和 = 139.5 ≈ 150 分。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function candidates(name) {
  return [
    path.join(__dirname, 'data', name),
    path.join(__dirname, '..', 'data', name),
    path.join(__dirname, '..', '..', 'data', name),
    path.join('/var/teacher-api/data', name),
  ]
}

function readJson(name) {
  for (const p of candidates(name)) {
    try {
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'))
    } catch (err) {
      console.warn(`[knowledgeBenchmark] 读取失败: ${p}`, err?.message)
    }
  }
  return null
}

let _tree = null
let _weights = null
let _map = null
let _solveScores = null
let _qKnowledge = null

export function loadKnowledgeTree() {
  if (_tree === null) _tree = readJson('knowledge-tree.json')
  return _tree
}

export function loadKnowledgeWeights() {
  if (_weights === null) _weights = readJson('knowledge-weights.json')
  return _weights
}

export function loadKnowledgeTopicMap() {
  if (_map === null) _map = readJson('knowledge-topic-map.json')
  return _map
}

/** 解答题分值表（来自官方评分细则）：{ '2026 全国I卷': { '17': 12, ... } } */
export function loadSolveScores() {
  if (_solveScores === null) _solveScores = readJson('solve-scores.json')
  return _solveScores
}

/** 真题逐题知识点映射（paper + 题号 → 知识点/考点） */
export function loadQuestionKnowledge() {
  if (_qKnowledge === null) _qKnowledge = readJson('question-knowledge-map.json')
  return _qKnowledge
}

/**
 * 从试卷名推断标准卷名（用于匹配解答题分值表 / 真题知识点表）
 * 例："2026年高考全国1卷数学高考真题" → "2026 全国I卷"
 */
export function normalizePaperName(name) {
  const s = String(name || '')
    .replace(/[Ⅰ]/g, '1')
    .replace(/[Ⅱ]/g, '2')
    .replace(/[（(].*?[）)]/g, '') // 去掉括号后缀
  const y = s.match(/(20\d{2})/)
  const year = y ? y[1] : ''
  let vol = ''
  if (/上海/.test(s)) vol = '上海卷'
  else if (/北京/.test(s)) vol = '北京卷'
  else if (/天津/.test(s)) vol = '天津卷'
  else if (/全国\s*2卷|全国2卷|新课标\s*2/i.test(s)) vol = '全国II卷'
  else if (/全国\s*1卷|全国1卷|新课标\s*1|新高考\s*I/i.test(s)) vol = '全国I卷'
  return year && vol ? `${year} ${vol}` : ''
}

/**
 * 取某份试卷的解答题分值
 * @param {string} examName 试卷名
 * @returns {Object} { 题号: 分值 }
 */
export function getSolveScores(examName) {
  const table = loadSolveScores()
  if (!table) return {}
  const key = normalizePaperName(examName)
  if (key && table[key]) return table[key]
  // 退化匹配：只要年份+卷别关键词命中
  const s = String(examName || '').replace(/[Ⅰ]/g, '1').replace(/[Ⅱ]/g, '2')
  for (const [k, v] of Object.entries(table)) {
    const y = k.split(' ')[0]
    const rest = k.slice(y.length)
    if (s.includes(y) && s.includes(rest.replace('卷', ''))) return v
  }
  return {}
}

/**
 * 取真题某题的标准知识点（当题库匹配不到时兜底）
 * @param {string} examName 试卷名
 * @param {number} no 题号
 * @returns {{kpName:string, epName:string, gkTopicName:string}|null}
 */
export function getExamQuestionKnowledge(examName, no) {
  const list = loadQuestionKnowledge()
  if (!list) return null
  const map = loadKnowledgeTopicMap()
  if (!map) return null
  const key = normalizePaperName(examName)
  const hit = list.find((q) => q.no === no && q.paper === key)
  if (!hit || !hit.kpId) return null
  return {
    kpId: hit.kpId,
    epId: hit.epId,
    kpName: map.knowledgePointNames?.[hit.kpId] || '',
    epName: hit.epId ? map.examPointNames?.[hit.epId] || '' : '',
    gkTopicName: map.gkTopics?.[hit.topic_id] || '',
    goal: hit.goal || '',
  }
}

/** 知识点 ID → 权重记录 */
export function getWeightIndex() {
  const w = loadKnowledgeWeights()
  const idx = new Map()
  for (const r of w?.knowledgePointWeights || []) idx.set(r.id, r)
  return idx
}

/**
 * 归一化：题库里的自由知识点写法 → 标准知识点 ID
 *
 * 题库的 knowledge_point 由 AI 拆题时自由生成（实测 4000+ 种写法），
 * 这里用别名词典 + 关键词兜底映射到教材知识点树的考点。
 */
const ALIAS = {
  // 集合与逻辑
  '集合的交集运算': 'math-s3-ch01-kp02-ep01', '集合的并集运算': 'math-s3-ch01-kp02-ep01',
  '集合的运算': 'math-s3-ch01-kp02-ep01', '交集运算': 'math-s3-ch01-kp02-ep01',
  '并集运算': 'math-s3-ch01-kp02-ep01', '集合的补集运算': 'math-s3-ch01-kp02-ep02',
  '补集运算': 'math-s3-ch01-kp02-ep02', '子集与真子集': 'math-s3-ch01-kp01-ep02',
  '集合的概念': 'math-s3-ch01-kp01-ep01', '集合相等': 'math-s3-ch01-kp01-ep03',
  '充分条件必要条件': 'math-s3-ch01-kp03-ep02', '充分条件与必要条件': 'math-s3-ch01-kp03-ep02',
  '命题与逻辑': 'math-s3-ch01-kp03-ep01',
  // 函数与导数
  '函数的定义域和值域': 'math-s3-ch02-kp01-ep01', '定义域与值域': 'math-s3-ch02-kp01-ep01',
  '函数的单调性': 'math-s3-ch02-kp01-ep02', '函数的奇偶性': 'math-s3-ch02-kp01-ep02',
  '函数的奇偶性与单调性': 'math-s3-ch02-kp01-ep02', '函数的奇偶性与周期性': 'math-s3-ch02-kp01-ep02',
  '函数的单调性与奇偶性': 'math-s3-ch02-kp01-ep02', '函数的性质': 'math-s3-ch02-kp01-ep02',
  '复合函数': 'math-s3-ch02-kp01-ep03', '函数的零点': 'math-s3-ch02-kp01-ep04',
  '分段函数': 'math-s3-ch02-kp01-ep05', '抽象函数': 'math-s3-ch02-kp01-ep05',
  '指数函数': 'math-s3-ch02-kp02-ep02', '对数函数': 'math-s3-ch02-kp02-ep04',
  '指数运算': 'math-s3-ch02-kp02-ep01', '幂运算': 'math-s3-ch02-kp02-ep01',
  '对数运算': 'math-s3-ch02-kp02-ep03', '导数的几何意义': 'math-s3-ch02-kp03-ep01',
  '导数的概念': 'math-s3-ch02-kp03-ep01', '导数的运算': 'math-s3-ch02-kp03-ep02',
  '求导法则': 'math-s3-ch02-kp03-ep02', '导数的应用': 'math-s3-ch02-kp04-ep01',
  '单调性与极值': 'math-s3-ch02-kp04-ep01', '最值问题': 'math-s3-ch02-kp04-ep02',
  '恒成立问题': 'math-s3-ch02-kp04-ep03', '恒成立与存在性': 'math-s3-ch02-kp04-ep03',
  '切线问题': 'math-s3-ch02-kp04-ep04', '函数与导数': 'math-s3-ch02-kp04-ep01',
  // 三角
  '三角函数的图像与性质': 'math-s3-ch03-kp01-ep01', '三角函数的图象与性质': 'math-s3-ch03-kp01-ep01',
  '三角函数的性质': 'math-s3-ch03-kp01-ep01', '三角函数图像与性质': 'math-s3-ch03-kp01-ep01',
  '周期性': 'math-s3-ch03-kp01-ep01', '三角函数图像变换': 'math-s3-ch03-kp01-ep02',
  '同角三角函数关系': 'math-s3-ch03-kp01-ep04', '三角恒等变换': 'math-s3-ch03-kp02-ep01',
  '和差角公式': 'math-s3-ch03-kp02-ep01', '二倍角公式': 'math-s3-ch03-kp02-ep02',
  '半角公式': 'math-s3-ch03-kp02-ep02', '辅助角公式': 'math-s3-ch03-kp02-ep03',
  '正弦定理与余弦定理': 'math-s3-ch03-kp03-ep01', '解三角形': 'math-s3-ch03-kp03-ep01',
  '三角形面积': 'math-s3-ch03-kp03-ep02',
  // 向量
  '平面向量数量积': 'math-s3-ch04-kp02-ep02', '平面向量的数量积': 'math-s3-ch04-kp02-ep02',
  '数量积': 'math-s3-ch04-kp02-ep02', '平面向量': 'math-s3-ch04-kp01-ep01',
  '向量共线': 'math-s3-ch04-kp02-ep01', '平面向量的应用': 'math-s3-ch04-kp02-ep01',
  // 数列
  '等差数列': 'math-s3-ch05-kp01-ep01', '等比数列': 'math-s3-ch05-kp01-ep01',
  '通项公式': 'math-s3-ch05-kp01-ep01', '数列通项': 'math-s3-ch05-kp01-ep01',
  '等差数列前n项和': 'math-s3-ch05-kp01-ep02', '等比数列前n项和': 'math-s3-ch05-kp01-ep02',
  '前n项和': 'math-s3-ch05-kp01-ep02', '数列求和': 'math-s3-ch05-kp02-ep01',
  '裂项相消': 'math-s3-ch05-kp02-ep01', '错位相减': 'math-s3-ch05-kp02-ep02',
  '放缩法': 'math-s3-ch05-kp02-ep03', '放缩证明不等式': 'math-s3-ch05-kp02-ep03',
  '递推关系': 'math-s3-ch05-kp02-ep05',
  // 不等式
  '基本不等式': 'math-s3-ch06-kp01-ep02', '基本不等式求最值': 'math-s3-ch06-kp01-ep03',
  '均值不等式': 'math-s3-ch06-kp01-ep02', '不等式的性质': 'math-s3-ch06-kp01-ep01',
  '一元二次不等式': 'math-s3-ch06-kp02-ep01', '高次不等式': 'math-s3-ch06-kp02-ep02',
  // 立体几何
  '立体几何': 'math-s3-ch07-kp02-ep01', '表面积与体积': 'math-s3-ch07-kp01-ep01',
  '二面角': 'math-s3-ch07-kp02-ep02', '线面角': 'math-s3-ch07-kp02-ep02',
  '空间向量': 'math-s3-ch07-kp03-ep01', '空间向量与立体几何': 'math-s3-ch07-kp03-ep04',
  '空间直角坐标系': 'math-s3-ch07-kp03-ep04',
  // 解析几何
  '解析几何': 'math-s3-ch08-kp02-ep01', '圆锥曲线': 'math-s3-ch08-kp02-ep01',
  '椭圆的离心率': 'math-s3-ch08-kp02-ep01',
  '双曲线的离心率': 'math-s3-ch08-kp02-ep03',
  '椭圆': 'math-s3-ch08-kp02-ep01', '双曲线': 'math-s3-ch08-kp02-ep03',
  '抛物线': 'math-s3-ch08-kp02-ep05', '直线与圆': 'math-s3-ch08-kp01-ep04',
  '直线与圆的位置关系': 'math-s3-ch08-kp01-ep04', '直线的倾斜角与斜率': 'math-s3-ch08-kp01-ep02',
  '直线方程': 'math-s3-ch08-kp01-ep01', '圆的方程': 'math-s3-ch08-kp01-ep03',
  '设而不求': 'math-s3-ch08-kp03-ep01', '点差法': 'math-s3-ch08-kp03-ep01',
  '定点问题': 'math-s3-ch08-kp03-ep02', '定值问题': 'math-s3-ch08-kp03-ep02',
  // 复数
  '复数的运算': 'math-s3-ch09-kp02-ep01', '复数运算': 'math-s3-ch09-kp02-ep01',
  '复数': 'math-s3-ch09-kp01-ep01', '复数的模': 'math-s3-ch09-kp01-ep03',
  '共轭复数': 'math-s3-ch09-kp01-ep03',
  // 计数概率统计
  '排列组合': 'math-s3-ch10-kp01-ep02', '二项式定理': 'math-s3-ch10-kp01-ep03',
  '二项式系数': 'math-s3-ch10-kp01-ep03', '古典概型': 'math-s3-ch10-kp02-ep02',
  '概率': 'math-s3-ch10-kp02-ep01', '条件概率': 'math-s3-ch10-kp02-ep04',
  '独立性与伯努利概型': 'math-s3-ch10-kp02-ep05', '二项分布': 'math-s3-ch10-kp02-ep05',
  '分布列': 'math-s3-ch10-kp02-ep06', '离散型随机变量': 'math-s3-ch10-kp02-ep06',
  '期望与方差': 'math-s3-ch10-kp03-ep03', '几何概型': 'math-s3-ch10-kp02-ep07',
  '频率分布直方图': 'math-s3-ch10-kp03-ep04', '直方图': 'math-s3-ch10-kp03-ep04',
  '中位数': 'math-s3-ch10-kp03-ep02', '平均数': 'math-s3-ch10-kp03-ep02',
  '众数': 'math-s3-ch10-kp03-ep03', '方差': 'math-s3-ch10-kp03-ep03',
  '标准差': 'math-s3-ch10-kp03-ep03', '线性回归方程': 'math-s3-ch10-kp03-ep06',
  '回归分析': 'math-s3-ch10-kp03-ep06', '相关系数': 'math-s3-ch10-kp03-ep06',
  '独立性检验': 'math-s3-ch10-kp03-ep07', '分位数': 'math-s3-ch10-kp03-ep05',
  '百分位数': 'math-s3-ch10-kp03-ep05', '正态分布': 'math-s3-ch10-kp03-ep01',
  // 建模创新
  '新定义问题': 'math-s3-ch11-kp01-ep01', '新定义': 'math-s3-ch11-kp01-ep01',
  '数学建模': 'math-s3-ch11-kp02-ep01', '创新题': 'math-s3-ch11-kp03-ep01',
}

const KW_TO_EP = [
  ['外接球', 'math-s3-ch07-kp01-ep01'], ['翻折', 'math-s3-ch07-kp01-ep01'],
  ['体积', 'math-s3-ch07-kp01-ep01'], ['表面积', 'math-s3-ch07-kp01-ep01'],
  ['三视图', 'math-s3-ch07-kp01-ep03'], ['截面', 'math-s3-ch07-kp01-ep02'],
  ['线面垂直', 'math-s3-ch07-kp02-ep04'], ['面面垂直', 'math-s3-ch07-kp02-ep04'],
  ['线面平行', 'math-s3-ch07-kp02-ep03'], ['面面平行', 'math-s3-ch07-kp02-ep03'],
  ['点到平面', 'math-s3-ch07-kp03-ep03'], ['异面直线', 'math-s3-ch07-kp02-ep02'],
  ['二面角', 'math-s3-ch07-kp02-ep02'], ['法向量', 'math-s3-ch07-kp03-ep02'],
  ['空间向量', 'math-s3-ch07-kp03-ep01'], ['建系', 'math-s3-ch07-kp03-ep04'],
  ['定点', 'math-s3-ch08-kp03-ep02'], ['定值', 'math-s3-ch08-kp03-ep02'],
  ['韦达定理', 'math-s3-ch08-kp03-ep01'], ['设而不求', 'math-s3-ch08-kp03-ep01'],
  ['弦长', 'math-s3-ch08-kp02-ep07'], ['焦点', 'math-s3-ch08-kp02-ep05'],
  ['准线', 'math-s3-ch08-kp02-ep05'], ['离心率', 'math-s3-ch08-kp02-ep01'],
  ['抛物线', 'math-s3-ch08-kp02-ep05'], ['双曲线', 'math-s3-ch08-kp02-ep03'],
  ['椭圆', 'math-s3-ch08-kp02-ep01'], ['圆的方程', 'math-s3-ch08-kp01-ep03'],
  ['斜率', 'math-s3-ch08-kp01-ep02'], ['倾斜角', 'math-s3-ch08-kp01-ep02'],
  ['存在性', 'math-s3-ch02-kp04-ep03'], ['恒成立', 'math-s3-ch02-kp04-ep03'],
  ['切线', 'math-s3-ch02-kp04-ep04'], ['最值', 'math-s3-ch02-kp04-ep02'],
  ['极值', 'math-s3-ch02-kp04-ep01'], ['单调区间', 'math-s3-ch02-kp04-ep01'],
  ['导数', 'math-s3-ch02-kp03-ep02'], ['零点', 'math-s3-ch02-kp01-ep04'],
  ['分段函数', 'math-s3-ch02-kp01-ep05'], ['奇偶性', 'math-s3-ch02-kp01-ep02'],
  ['单调性', 'math-s3-ch02-kp01-ep02'], ['定义域', 'math-s3-ch02-kp01-ep01'],
  ['值域', 'math-s3-ch02-kp01-ep01'], ['指数', 'math-s3-ch02-kp02-ep02'],
  ['对数', 'math-s3-ch02-kp02-ep04'], ['正弦定理', 'math-s3-ch03-kp03-ep01'],
  ['余弦定理', 'math-s3-ch03-kp03-ep01'], ['二倍角', 'math-s3-ch03-kp02-ep02'],
  ['辅助角', 'math-s3-ch03-kp02-ep03'], ['三角函数', 'math-s3-ch03-kp01-ep01'],
  ['数量积', 'math-s3-ch04-kp02-ep02'], ['向量', 'math-s3-ch04-kp01-ep01'],
  ['等差', 'math-s3-ch05-kp01-ep01'], ['等比', 'math-s3-ch05-kp01-ep01'],
  ['递推', 'math-s3-ch05-kp02-ep05'], ['裂项', 'math-s3-ch05-kp02-ep01'],
  ['错位相减', 'math-s3-ch05-kp02-ep02'], ['放缩', 'math-s3-ch05-kp02-ep03'],
  ['基本不等式', 'math-s3-ch06-kp01-ep02'], ['均值不等式', 'math-s3-ch06-kp01-ep02'],
  ['排列组合', 'math-s3-ch10-kp01-ep02'], ['二项式定理', 'math-s3-ch10-kp01-ep03'],
  ['古典概型', 'math-s3-ch10-kp02-ep02'], ['条件概率', 'math-s3-ch10-kp02-ep04'],
  ['分布列', 'math-s3-ch10-kp02-ep06'], ['期望', 'math-s3-ch10-kp02-ep06'],
  ['方差', 'math-s3-ch10-kp03-ep03'], ['回归', 'math-s3-ch10-kp03-ep06'],
  ['直方图', 'math-s3-ch10-kp03-ep04'], ['中位数', 'math-s3-ch10-kp03-ep02'],
  ['复数', 'math-s3-ch09-kp02-ep01'], ['交集', 'math-s3-ch01-kp02-ep01'],
  ['并集', 'math-s3-ch01-kp02-ep01'], ['补集', 'math-s3-ch01-kp02-ep02'],
  ['子集', 'math-s3-ch01-kp01-ep02'], ['充分条件', 'math-s3-ch01-kp03-ep02'],
]

/**
 * 把题库的自由知识点写法归一化到标准考点 ID
 * @returns {string|null} 考点 ID
 */
export function normalizeKnowledgePoint(raw) {
  const s = String(raw || '').replace(/[\s\u3000]+/g, '')
  if (!s) return null
  if (ALIAS[s]) return ALIAS[s]

  // 包含匹配。
  // 注意：中文里限定词在前、通用词在后 ——「椭圆的方程与性质」同时含
  // 「椭圆」(位置0) 与「圆的方程」(位置1)，按长度排序会错判成"圆的方程"。
  // 正确规则：取匹配位置最靠前者；同位置再取最长的。
  const cands = []
  for (const [k, ep] of Object.entries(ALIAS)) {
    const pos = s.indexOf(k)
    if (pos >= 0) cands.push({ k, ep, pos })
  }
  if (cands.length) {
    cands.sort((a, b) => (a.pos - b.pos) || (b.k.length - a.k.length))
    return cands[0].ep
  }
  // 关键词兜底 —— 同样按位置最靠前优先
  const kwCands = []
  for (const [kw, ep] of KW_TO_EP) {
    const pos = s.indexOf(kw)
    if (pos >= 0) kwCands.push({ pos, len: -kw.length, ep })
  }
  if (kwCands.length) {
    kwCands.sort((a, b) => a.pos - b.pos || a.len - b.len)
    return kwCands[0].ep
  }
  return null
}

/**
 * 逐题知识点标注（教材粒度 + 高考权重）
 * @param {Array} rows 批改后的逐题行
 * @returns {Array} 带知识点与高考权重的行
 */
export function annotateKnowledgePoints(rows = []) {
  const tree = loadKnowledgeTree()
  const map = loadKnowledgeTopicMap()
  const weightIdx = getWeightIndex()
  if (!tree || !map) return rows

  const epToKp = map.examPointToKnowledgePoint || {}
  const epName = map.examPointNames || {}
  const kpName = map.knowledgePointNames || {}
  const kpTopic = map.knowledgePointToTopic || {}
  const gkTopics = map.gkTopics || {}

  return rows.map((r) => {
    const rawKp = r.knowledgePoint || ''
    // 题库里已是标准知识点名（真题兜底场景）→ 直接按名反查
    let epId = normalizeKnowledgePoint(rawKp)
    let kpId = epId ? epToKp[epId] : null
    if (!kpId) {
      const byName = Object.entries(kpName).find(([, n]) => n === rawKp)
      if (byName) kpId = byName[0]
    }
    if (!kpId && r.examPointHint) {
      epId = Object.entries(epName).find(([, n]) => n === r.examPointHint)?.[0] || null
      kpId = epId ? epToKp[epId] : null
    }
    const w = kpId ? weightIdx.get(kpId) : null
    return {
      ...r,
      knowledgePointStandard: kpId ? kpName[kpId] || '' : '',
      examPointStandard: epId ? epName[epId] || '' : r.examPointHint || '',
      knowledgePointId: kpId || '',
      examPointId: epId || '',
      gkTopic: kpId ? kpTopic[kpId] || '' : '',
      gkTopicName: kpId ? gkTopics[kpTopic[kpId]] || r.gkTopicHint || '' : r.gkTopicHint || '',
      // 高考权重（该知识点在真题里的年均分值）
      gaokaoScoreWeight: w?.avgScorePerPaper ?? null,
      gaokaoPct: w?.avgPctOf150 ?? null,
      gaokaoYearCoverage: w?.yearCoverage ?? null,
      // 优先级：高考权重越高 → 该知识点失分越值得优先补
      lossPriority: r.lostScore > 0 && w ? r.lostScore * (1 + (w.avgPctOf150 || 0) / 100) : 0,
    }
  })
}

/**
 * 生成知识点维度的诊断（按高考权重排序，而非单纯失分绝对值）
 * @param {Array} rows 已标注的逐题行
 */
export function buildKnowledgeDiagnosis(rows = []) {
  const agg = new Map()
  for (const r of rows) {
    const key = r.knowledgePointStandard || r.knowledgePoint || '未归类'
    if (!agg.has(key)) {
      agg.set(key, {
        knowledgePoint: key,
        examPoint: r.examPointStandard || '',
        gkTopicName: r.gkTopicName || '',
        gaokaoScoreWeight: r.gaokaoScoreWeight ?? null,
        gaokaoPct: r.gaokaoPct ?? null,
        fullScore: 0,
        score: 0,
        lostScore: 0,
        questionCount: 0,
        wrongCount: 0,
        errorTypes: new Set(),
        questions: [],
      })
    }
    const a = agg.get(key)
    a.fullScore += r.fullScore || 0
    a.score += r.score || 0
    a.lostScore += r.lostScore || 0
    a.questionCount += 1
    if (!r.correct) a.wrongCount += 1
    if (r.errorTypeName) a.errorTypes.add(r.errorTypeName)
    a.questions.push({
      no: r.no,
      score: r.score,
      fullScore: r.fullScore,
      errorType: r.errorTypeName,
      lostScore: r.lostScore,
    })
  }

  const list = [...agg.values()].map((a) => ({
    ...a,
    errorTypes: [...a.errorTypes],
    rate: a.fullScore > 0 ? Math.round((a.score / a.fullScore) * 1000) / 10 : 0,
    // 优先级 = 失分绝对值 × (1 + 高考权重占比)
    priority: Math.round(a.lostScore * (1 + (a.gaokaoPct || 0) / 100) * 10) / 10,
    // 判断是不是「高权重却低得分率」的系统性漏洞
    isSystemicGap:
      a.gaokaoPct != null && a.gaokaoPct >= 3 && a.fullScore > 0 && a.score / a.fullScore < 0.6,
  }))
  list.sort((a, b) => b.priority - a.priority)
  return list
}

/**
 * 生成给 AI prompt 用的知识点基准文本
 */
export function buildKnowledgeBenchmarkText(topN = 18) {
  const w = loadKnowledgeWeights()
  if (!w) return ''
  const rows = (w.knowledgePointWeights || []).slice(0, topN)
  if (!rows.length) return ''
  const lines = rows.map(
    (r) =>
      `- ${r.name}（${r.gkTopicName}）：单卷约 ${r.avgScorePerPaper} 分，占 ${r.avgPctOf150}%，` +
      `近五年 ${r.yearsPresent} 年都考`,
  )
  return `### 教材知识点高考权重（近五年真题实测）\n${lines.join('\n')}`
}
