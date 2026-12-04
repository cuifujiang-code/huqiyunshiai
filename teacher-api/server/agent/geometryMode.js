/**
 * geometryMode.js —— 动静双轨几何引擎的「题目模式识别器」
 * ------------------------------------------------------------------
 * 静态题：原图无损清洗 + CV 坐标叠加（静态 1:1）
 * 动态题：GGB 3D 约束建模 + 滑动条动画 + 三关键帧
 *
 * 纯确定性规则，零模型、零幻觉；命中关键词/结构信号即路由到动态轨。
 */

const RULES = [
  { type: 'folding', weight: 5, re: /翻折|折叠|折起|沿.{0,12}(?:折|翻)|折痕|fold(?:ed|ing)?|fold along/i },
  { type: 'rotation', weight: 4, re: /旋转|绕.{0,12}(?:转|轴)|转动|rotate|rotation|绕轴/i },
  { type: 'moving_point', weight: 5, re: /动点|移动点|点\s*[PQMNT]\s*在.{0,18}(?:运动|移动|滑动)|随.{0,10}移动|moving point/i },
  { type: 'trajectory', weight: 5, re: /轨迹|轨迹方程|点的轨迹|locus|trajectory/i },
  { type: 'parameter', weight: 4, re: /参数\s*[tθαβ]|参数方程|含参|当\s*[tθαβ]\s*(?:从|变化|增大|减小)|t\s*∈|θ\s*∈|as\s+t\s+(?:varies|changes)/i },
  { type: 'continuous_angle', weight: 3, re: /角度(?:连续|不断|逐渐)|夹角(?:变化|改变|连续)|连续变化|continuously|vary(?:ing)?\s+(?:the\s+)?angle/i },
  { type: 'section', weight: 2, re: /截面|截得|平面截|cross.s?ection/i },
]

/** 识别题干+解析中的动态信号，返回路由决策 */
export function classifyGeometryMode({ stem = '', analysis = '', question_text = '' } = {}) {
  const text = `${stem}\n${analysis}\n${question_text}`.replace(/<[^>]*>/g, ' ').slice(0, 12000)
  const hits = []
  for (const rule of RULES) {
    const m = text.match(rule.re)
    if (m) hits.push({ type: rule.type, keyword: m[0].slice(0, 40), weight: rule.weight })
  }
  const score = hits.reduce((s, h) => s + h.weight, 0)
  const dynamic = score >= 3
  const types = [...new Set(hits.map((h) => h.type))]
  return {
    mode: dynamic ? 'dynamic' : 'static',
    pipeline: dynamic ? 'ggb_3d_constrained' : 'clean_original_and_overlay',
    dynamic: dynamic ? (types[0] || 'generic') : null,
    signals: hits,
    score,
    confidence: dynamic ? Math.min(0.99, 0.65 + 0.08 * hits.length) : 0.9,
    note: dynamic
      ? `命中动态信号：${hits.map((h) => h.keyword).join('、')}；必须使用 GGB 动态轨`
      : '未命中动态信号，走原图清洗 + 2D 叠加静态轨',
  }
}

export const GEOMETRY_MODE_RULES = RULES.map(({ type, re }) => ({ type, pattern: String(re) }))

export default { classifyGeometryMode, GEOMETRY_MODE_RULES }
