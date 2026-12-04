/**
 * conicTemplates.js —— 坐标图模板（椭圆 / 双曲线 / 抛物线 / 散点）
 * ================================================================
 * 2026-12-04：坐标图是实拍卷里覆盖页数最多的一类（解析几何 + 函数图象），
 * 但此前只能由模型手写 GGB 方程串，参数一错整张图就废。
 *
 * 这里把「题干给的几何要素」翻译成确定的 GGB 命令串，复用现有渲染器
 * （renderTextbookFigure 的 curves / points / axes 通道），不新起渲染器。
 *
 * 输入示例：
 *   { kind: 'ellipse', a: 4, b: 3 }                    → x²/16 + y²/9 = 1 + 焦点 + 顶点
 *   { kind: 'hyperbola', a: 2, b: 3, branch: 'both' }  → x²/4 - y²/9 = 1 + 渐近线（虚线）
 *   { kind: 'parabola', p: 2, axis: 'x' }              → y² = 4x + 焦点 (1,0)
 *   { kind: 'scatter', points: [[1,2],[2,3.1]], fit: true } → 散点 + 最小二乘直线
 *
 * 输出：可直接交给 renderTextbookFigure 的 spec（shape:'none'）。
 */

const f4 = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`非数值参数：${v}`)
  return String(Number(n.toFixed(6)))
}
const sq = (v) => f4(Number(v) * Number(v))

/** 椭圆：x²/a² + y²/b² = 1（a≥b>0），可选焦点/顶点标注 */
export function ellipseTemplate({ a, b, center = [0, 0], showFoci = true, showVertices = true, name = 'c1' } = {}) {
  const A = Number(a); const B = Number(b)
  if (!(A > 0) || !(B > 0)) throw new Error('椭圆需要 a>0, b>0')
  const [cx, cy] = center
  const big = Math.max(A, B); const small = Math.min(A, B)
  const c = Math.sqrt(big * big - small * small)
  const xTerm = `(x-${f4(cx)})^2/${sq(A)}`
  const yTerm = `(y-${f4(cy)})^2/${sq(B)}`
  const eq = `${xTerm}+${yTerm}=1`.replace(/\+\-/g, '-')
  const points = []
  const labels = []
  if (showFoci && c > 1e-9) {
    const alongX = A >= B
    points.push({ name: 'F1', at: [cx + (alongX ? -c : 0), cy + (alongX ? 0 : -c)] })
    points.push({ name: 'F2', at: [cx + (alongX ? c : 0), cy + (alongX ? 0 : c)] })
    labels.push({ text: 'F_1', at: 'F1', dx: -0.35, dy: -0.35 }, { text: 'F_2', at: 'F2', dx: 0.25, dy: -0.35 })
  }
  if (showVertices) {
    points.push({ name: 'V1', at: [cx - A, cy] }, { name: 'V2', at: [cx + A, cy] })
    labels.push({ text: 'A_1', at: 'V1', dx: -0.75, dy: 0.85 }, { text: 'A_2', at: 'V2', dx: 0.35, dy: 0.85 })
    if (B !== A) {
      points.push({ name: 'W1', at: [cx, cy - B] }, { name: 'W2', at: [cx, cy + B] })
      labels.push({ text: 'B_1', at: 'W1', dx: 0.15, dy: -0.45 }, { text: 'B_2', at: 'W2', dx: 0.15, dy: 0.2 })
    }
  }
  return {
    shape: 'none', axes: true, labelBg: false,
    curves: [{ name, eq }],
    points: Object.fromEntries(points.map((p) => [p.name, [p.at[0], p.at[1]]])),
    captions: Object.fromEntries(labels.map((l) => [l.at, l.text])),
    labelPlacement: Object.fromEntries(labels.map((l) => [l.at, [l.dx, l.dy]])),
    conicMeta: { kind: 'ellipse', a: A, b: B, c, center: [cx, cy] },
  }
}

/** 双曲线：x²/a² - y²/b² = 1（focusAxis='x'）或 y²/a² - x²/b² = 1（focusAxis='y'） */
export function hyperbolaTemplate({ a, b, center = [0, 0], focusAxis = 'x', asymptotes = true, name = 'c1' } = {}) {
  const A = Number(a); const B = Number(b)
  if (!(A > 0) || !(B > 0)) throw new Error('双曲线需要 a>0, b>0')
  const [cx, cy] = center
  const c = Math.sqrt(A * A + B * B)
  const eq = focusAxis === 'y'
    ? `(y-${f4(cy)})^2/${sq(A)}-(x-${f4(cx)})^2/${sq(B)}=1`
    : `(x-${f4(cx)})^2/${sq(A)}-(y-${f4(cy)})^2/${sq(B)}=1`
  const points = {
    F1: focusAxis === 'y' ? [cx, cy - c] : [cx - c, cy],
    F2: focusAxis === 'y' ? [cx, cy + c] : [cx + c, cy],
  }
  const curves = [{ name, eq }]
  const labels = { F1: 'F_1', F2: 'F_2' }
  const labelPlacement = { F1: [-0.55, 0.55], F2: [0.2, 0.55] }
  if (asymptotes) {
    const k = B / A
    // GGB 直线：y = ±(b/a)(x - cx) + cy → 写成 y=... 形式
    curves.push({ name: 'l1', eq: `y=${f4(k)}*(x-${f4(cx)})+${f4(cy)}` })
    curves.push({ name: 'l2', eq: `y=${f4(-k)}*(x-${f4(cx)})+${f4(cy)}` })
  }
  return {
    shape: 'none', axes: true, labelBg: false, curves, points,
    captions: labels, labelPlacement,
    conicMeta: { kind: 'hyperbola', a: A, b: B, c, focusAxis, center: [cx, cy] },
  }
}

/** 抛物线：axis='x' → y²=2px（焦点 (p/2,0)）；axis='y' → x²=2py（焦点 (0,p/2)） */
export function parabolaTemplate({ p, vertex = [0, 0], axis = 'x', name = 'c1' } = {}) {
  const P = Number(p)
  if (!(Math.abs(P) > 1e-9)) throw new Error('抛物线需要 p≠0')
  const [h, k] = vertex
  const eq = axis === 'y'
    ? `(x-${f4(h)})^2=${f4(2 * P)}*(y-${f4(k)})`
    : `(y-${f4(k)})^2=${f4(2 * P)}*(x-${f4(h)})`
  const focus = axis === 'y' ? [h, k + P / 2] : [h + P / 2, k]
  return {
    shape: 'none', axes: true, labelBg: false,
    curves: [{ name, eq }],
    points: { F: focus, V: [h, k] },
    captions: { F: 'F', V: 'O' },
    labelPlacement: { F: [0.15, -0.45], V: [-0.45, -0.35] },
    conicMeta: { kind: 'parabola', p: P, axis, vertex: [h, k] },
  }
}

/** 散点：points=[[x,y],...]，可选最小二乘拟合直线（确定性，不用 AI 估） */
export function scatterTemplate({ points = [], fit = false, showGrid = false, name = 'pts' } = {}) {
  if (!Array.isArray(points) || points.length < 2) throw new Error('散点至少 2 个点')
  const pts = { O: [0, 0] }
  const labels = { O: 'O' }
  const placement = { O: [-0.35, -0.4] }
  points.forEach((p, i) => {
    const id = `P${i + 1}`
    pts[id] = [Number(p[0]), Number(p[1])]
    // 教材散点图不会给每个点标坐标，标点名即可
    labels[id] = id
    placement[id] = [0.1, 0.1]
  })
  const curves = []
  let line = null
  if (fit) {
    const n = points.length
    const sx = points.reduce((a, p) => a + Number(p[0]), 0)
    const sy = points.reduce((a, p) => a + Number(p[1]), 0)
    const sxx = points.reduce((a, p) => a + Number(p[0]) ** 2, 0)
    const sxy = points.reduce((a, p) => a + Number(p[0]) * Number(p[1]), 0)
    const den = n * sxx - sx * sx
    if (Math.abs(den) > 1e-12) {
      const k = (n * sxy - sx * sy) / den
      const b0 = (sy - k * sx) / n
      line = { k, b: b0 }
      const xs = points.map((p) => Number(p[0]))
      const x1 = Math.min(...xs); const x2 = Math.max(...xs)
      // 用线段而不是整条直线：整条直线会画出画布外，把图撑扁
      pts.L1 = [x1, k * x1 + b0]
      pts.L2 = [x2, k * x2 + b0]
      curves.push({ name: 'fit', eq: `Segment(L1,L2)` })
      labels.L1 = ''; labels.L2 = ''
      placement.L1 = [0, 0]; placement.L2 = [0, 0]
    }
  }
  return {
    shape: 'none', axes: true, labelBg: false, showGrid, curves, points: pts,
    captions: labels, labelPlacement: placement, pointSize: 5,
    scatterMeta: { count: points.length, fitLine: line },
  }
}

/** 统一入口：{kind, ...} → renderTextbookFigure 可吃的 spec */
export function buildConicSpec(input = {}) {
  const kind = String(input.kind || '').toLowerCase()
  if (kind === 'ellipse') return { ...ellipseTemplate(input), kind }
  if (kind === 'hyperbola') return { ...hyperbolaTemplate(input), kind }
  if (kind === 'parabola') return { ...parabolaTemplate(input), kind }
  if (kind === 'scatter') return { ...scatterTemplate(input), kind }
  throw new Error(`未知坐标图类型：${input.kind}（支持 ellipse/hyperbola/parabola/scatter）`)
}

export default { ellipseTemplate, hyperbolaTemplate, parabolaTemplate, scatterTemplate, buildConicSpec }
