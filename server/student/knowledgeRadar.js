/**
 * 知识掌握雷达聚合
 *
 * 输入：学生错题列表（student_mistake_book 行）
 * 输出：6 大知识板块的掌握度（0-100），供前端画雷达图。
 *
 * 掌握度算法（含小样本平滑）：
 *   score = 100 * (1 - lostSum / (fullSum + PSEUDO_FULL))
 *   该板块无错题 → 100（未暴露薄弱）。
 *
 * 为什么要平滑：错题本天然只记录「做错的题」，不含做对的题，
 * 若直接按 lostSum/fullSum 计算，1 道全错题就会把整个板块打到 0 分，
 * 中等生会呈现成「六维全 0」的失真画像。引入 PSEUDO_FULL（虚拟满分基数）
 * 等价于「假设该板块还有 PSEUDO_FULL 分的题做对了」，让小样本不极端、
 * 同时保留错题越多分数越低的单调性。
 */
const PSEUDO_FULL = 50

/** 高中数学 6 大板块 + 关键词（命中即归类；顺序即优先级） */
const DIMENSIONS = [
  { label: '函数与导数', keywords: ['函数', '导数', '单调', '极值', '指数', '对数', '幂', '不等式'] },
  { label: '三角函数', keywords: ['三角', '正弦', '余弦', '正切', '解三角形', '弧度'] },
  { label: '数列', keywords: ['数列', '等差', '等比', '递推', '通项', '前n项'] },
  { label: '立体几何', keywords: ['立体', '空间', '棱柱', '棱锥', '球', '线面', '面面', '二面角', '异面', '三视图'] },
  { label: '解析几何', keywords: ['解析', '圆锥', '椭圆', '双曲线', '抛物线', '直线与圆', '圆的方程', '离心率'] },
  { label: '概率统计', keywords: ['概率', '统计', '随机', '分布', '期望', '方差', '排列', '组合', '抽样', '回归'] },
]

function classify(mistake) {
  const text = `${mistake.knowledge_point || ''} ${mistake.topic || ''}`.toLowerCase()
  if (!text.trim()) return -1
  return DIMENSIONS.findIndex((d) => d.keywords.some((k) => text.includes(k.toLowerCase())))
}

/**
 * @param {Array} mistakes 错题行
 * @returns {Array<{label:string, score:number, wrongCount:number, avgLostRate:number|null}>}
 */
export function buildRadarDimensions(mistakes = []) {
  const buckets = DIMENSIONS.map((d) => ({
    label: d.label,
    wrongCount: 0,
    lostSum: 0,
    fullSum: 0,
  }))

  for (const m of mistakes) {
    const idx = classify(m)
    if (idx < 0) continue
    const b = buckets[idx]
    b.wrongCount += 1
    const full = Number(m.full_score) || 0
    const lost = Number(m.lost_score) || 0
    if (full > 0) {
      b.fullSum += full
      b.lostSum += Math.max(0, Math.min(full, lost))
    }
  }

  return buckets.map((b) => {
    // 无错题 → 100；有错题但缺满分数据 → 给中性 70，避免误判为满分
    const score =
      b.wrongCount === 0
        ? 100
        : b.fullSum > 0
          ? Math.max(0, Math.round(100 * (1 - b.lostSum / (b.fullSum + PSEUDO_FULL))))
          : 70
    const avgLostRate = b.fullSum > 0 ? Math.round((b.lostSum / b.fullSum) * 100) / 100 : null
    return {
      label: b.label,
      score,
      wrongCount: b.wrongCount,
      avgLostRate,
    }
  })
}
