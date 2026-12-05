/**
 * figureTemplatesV3.js —— 图模板扩展（v3）
 * 独立模块，避免改 W 正在维护的 conicTemplates.js；复用其基础模板。
 */
import { buildConicSpec } from './conicTemplates.js'

const f4 = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`非数值参数：${v}`)
  return String(Number(n.toFixed(6)))
}
const sq = (v) => f4(Number(v) * Number(v))

/** 双纽线（伯努利）：(x²+y²)² = a²(x²-y²)，a>0 */
export function lemniscateTemplate({ a = 3, center = [0, 0], name = 'c1' } = {}) {
  const A = Number(a)
  if (!(A > 0)) throw new Error('双纽线需要 a>0')
  const [cx, cy] = center
  const x = `(x-${f4(cx)})`
  const y = `(y-${f4(cy)})`
  const eq = `(${x}^2+${y}^2)^2=${sq(A)}*(${x}^2-${y}^2)`
  return {
    shape: 'none', axes: true, labelBg: false,
    curves: [{ name, eq }],
    points: {}, captions: {}, labelPlacement: {},
    conicMeta: { kind: 'lemniscate', a: A, center: [cx, cy], equation: `(x^2+y^2)^2=${sq(A)}(x^2-y^2)` },
  }
}

/** 统一入口：lemniscate 走本模块，其余委托 conicTemplates */
export function buildFigureSpecV3(input = {}) {
  const kind = String(input.kind || '').toLowerCase()
  if (kind === 'lemniscate') return { ...lemniscateTemplate(input), kind }
  return buildConicSpec(input)
}

export default { lemniscateTemplate, buildFigureSpecV3 }
