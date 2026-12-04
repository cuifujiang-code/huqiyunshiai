/**
 * ggbTextbookFigure.js —— GGB 教材/教辅规范成图服务（唯一权威出图入口）
 *
 * 为什么存在：
 *   旧 ggb_backfill.mjs 用 appName='3d' 三维视图出图，3D 坐标轴与密集刻度无法关闭，
 *   导致题库里满是「红绿蓝三轴 + 图形挤在原点」的废图。本模块固定使用
 *   appName='classic'（纯 2D）+ 斜二测投影 + 隐藏全部坐标轴，产出教材印刷风。
 *
 * 教材规范（硬约束，不可绕过）：
 *   1. 立体几何走斜二测：x 水平、y 斜 45° 压缩 0.5、z 竖直 → (x+0.3536y, 0.3536y+z)
 *   2. 全程 showAxes=false、setGridVisible(false)；函数图如需坐标轴，用手绘黑色箭头 Vector
 *   3. 线宽统一 thickness（默认 4）、纯黑 (0,0,0)；不可见棱用虚线 setLineStyle(nm,1)
 *   4. 禁止 Polygon 填充（试卷不允许底色），一律 Segment 逐边
 *   5. 视图自动收紧到图形 bbox + 8% padding，禁止大留白
 *
 * 用法：
 *   const { renderTextbookFigure } = await import('./ggbTextbookFigure.js')
 *   const { png, warnings } = await renderTextbookFigure({
 *     mode: 'solid',
 *     points: { A:[0,0,0], B:[2,0,0], C:[2,2,0], D:[0,2,0], P:[0,0,2.2] },
 *     segments: [['A','B'],['B','C'],['C','D'],['D','A'],['P','A'],['P','B'],['P','C'],['P','D']],
 *     dashed: [['A','D'],['D','C'],['P','D']],
 *   })
 */

const GGB_HOST = process.env.GGB_HOST_URL || 'https://huqiyunshiai.online/ggb_host.html'
const CHROME = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'

const S2 = Math.SQRT1_2  // 0.3536 * 2 = 0.7071 → 斜二测 y 轴压缩系数 0.5 与 45° 的乘积

/**
 * 确定性遮挡判定（纯代码，不依赖视觉模型）。
 * FACES / occludedEdgeSet 与 figureGeometryAssert 共用同一套数学内核。
 */
import { FACES, occludedEdgeSet, edgeKey, sub, add, cross, dot, len, project2d, pointSegmentDistance } from './geometryOcclusion.js'

/**
 * 标准几何体坐标模板（3D 原始坐标，非投影后）。
 *
 * 为什么要模板：AI 自由编造坐标会导致棱长不等、顶点偏移、图形失真。
 * 高中立体几何 90% 是固定几何体，坐标必须由代码给定，AI 只负责识别题型与遮挡关系。
 * 遮挡关系按斜二测固定视角（x 右、y 右上 45°、z 上）确定。
 */
/**
 * 折叠梯形下界：s ≥ √(2√3)。低于此值，AB=s 与高 h=2√3/s 无法构成实梯形。
 */
export const FOLD_TRAPEZOID_S_MIN = Math.sqrt(2 * Math.sqrt(3))
/** 通用下界：h≤s ⇒ s ≥ sqrt(area/1.5)；area 缺省为 3√3（兼容旧样张） */
export function foldTrapezoidSMin(area = 3 * Math.sqrt(3)) {
  const a = Number(area) > 0 ? Number(area) : 3 * Math.sqrt(3)
  return Math.sqrt(a / 1.5)
}

/**
 * 折叠梯形几何（Q18 类）
 * 题干：AD∥BC，AB=BC=s，AD=2s，面积 3√3 ⇒ h=2√3/s，s≥√(2√3)
 * 折痕 BE，E 在 AD 上（默认中点 t=0.5）；A 绕 BE 做 Rodrigues 旋转到 A1。
 * 返回绘制点（A1/B/C/D/E）、参考点 A 与参数，A 不进入绘制 points。
 */
export function foldTrapezoidGeometry({ s = 2.4, t = 0.5, angleDeg = 60, area = null, h: hIn = null } = {}) {
  const S = Number(s) > 0 ? Number(s) : 2.4
  const T = Math.min(0.999, Math.max(0.001, Number.isFinite(Number(t)) ? Number(t) : 0.5))
  const deg = Math.min(179.9, Math.max(0.1, Number.isFinite(Number(angleDeg)) ? Number(angleDeg) : 60))
  // ★ 面积参数化（2026-12-04）：梯形面积 = ((AD+BC)/2)·h = 1.5·s·h。
  //   题干给面积时 h = area/(1.5s)；不允许写死第 18 题的 3√3。
  const areaNum = Number(area) > 0 ? Number(area) : (Number(hIn) > 0 ? Number(hIn) * 1.5 * S : 3 * Math.sqrt(3))
  const h = areaNum / (1.5 * S)
  const offset = Math.sqrt(Math.max(0, S * S - h * h))
  const A = [0, 0, 0]
  const D = [2 * S, 0, 0]
  const E = [2 * S * T, 0, 0]
  const B = [offset, h, 0]
  const C = [offset + S, h, 0]
  // Rodrigues：v 绕单位轴 axis=BE 旋转 θ
  const axisRaw = sub(E, B)
  const n = len(axisRaw) || 1
  const axis = [axisRaw[0] / n, axisRaw[1] / n, axisRaw[2] / n]
  const v = sub(A, B)
  const th = (deg * Math.PI) / 180
  const cos = Math.cos(th)
  const sin = Math.sin(th)
  const cr = cross(axis, v)
  const k = dot(axis, v) * (1 - cos)
  const rotate = (sign) => [0, 1, 2].map((i) => v[i] * cos + sign * cr[i] * sin + axis[i] * k)
  let r = rotate(1)
  let A1 = add(B, r)
  // 取折起方向（z>0）；θ→0 时 A1→A
  if (A1[2] < -1e-9) { r = rotate(-1); A1 = add(B, r) }
  const points = { A1, B, C, D, E }
  const segments = [['B', 'C'], ['C', 'D'], ['D', 'E'], ['E', 'B'], ['A1', 'B'], ['A1', 'E']]
  return { points, segments, A, B, C, D, E, s: S, t: T, angleDeg: deg, h, offset, area: areaNum }
}

const FOLD_DEFAULT = foldTrapezoidGeometry({})

/**
 * 平行六面体默认几何（斜棱柱）：
 * 底面是边长 2、∠BAD=60° 的平行四边形；侧棱向量统一为 (0.9, 0, 2)，
 * 即「侧棱平行且相等、但不垂直底面」——这正是平行六面体的定义，
 * 也是高考立体几何里出现频率最高的斜棱柱形态。
 */
export const PARALLELEPIPED_SHEAR = [0.6, 0]

export function parallelepipedGeometry({ side = 2, angleDeg = 70, height = 2.6, shear = PARALLELEPIPED_SHEAR } = {}) {
  const a = (Number(angleDeg) || 60) * Math.PI / 180
  const S = Number(side) > 0 ? Number(side) : 2
  const H = Number(height) > 0 ? Number(height) : 2
  const [sx, sy] = Array.isArray(shear) ? shear.map(Number) : [Number(shear?.dx) || 0, Number(shear?.dy) || 0]
  const A = [0, 0, 0]
  const B = [S, 0, 0]
  const D = [S * Math.cos(a), S * Math.sin(a), 0]
  const C = [B[0] + D[0], B[1] + D[1], 0]
  const lift = (P) => [P[0] + sx, P[1] + sy, H]
  const points = { A, B, C, D, A1: lift(A), B1: lift(B), C1: lift(C), D1: lift(D) }
  const segments = [
    ['A', 'B'], ['B', 'C'], ['A', 'A1'], ['B', 'B1'], ['C', 'C1'],
    ['A1', 'B1'], ['B1', 'C1'], ['C1', 'D1'], ['D1', 'A1'],
  ]
  const dashed = [['A', 'D'], ['D', 'C'], ['D', 'D1']]
  return { points, segments, dashed, side: S, angleDeg: Number(angleDeg) || 60, height: H, shear: [sx, sy] }
}

const PARALLELEPIPED_DEFAULT = parallelepipedGeometry({})

/**
 * 相机自动分离（2026-12-04）
 * ─────────────────────────────
 * 平行六面体在斜二测下，体顶点标签（B1）与面斜线（CD1）的投影偶尔会贴在一起。
 * 断言按几何距离拦下是**对的**（宁可不交付），但重试靠模型猜角度不可靠（实测 5 轮未过）。
 * 这里在引擎侧确定性扫描一组绕 z 轴的角度，挑一个让所有「顶点—非相邻棱」距离都达标的视角。
 * 纯刚体旋转：棱长、平行、角度关系全部不变。
 */
/**
 * 标签自动摆放（2026-12-04）
 * ─────────────────────────────
 * GGB 的自动避让只保证「尽量不压线」，密集辅助线（BE 与 CD1 同时出现）时会把
 * 「D」「B1」摆到线上。这里用确定性搜索：在点周围 8 个方向 × 2 个距离里，
 * 挑一个到所有棱距离最大、且不与其他标签重叠的位置，写进 labelPlacement。
 * 断言读的是「标签真实位置」，所以这是把图摆对，不是把标准放宽。
 */
function autoPlaceLabels(points, edges, { ratio = 0.028 } = {}) {
  const proj = {}
  for (const [k, v] of Object.entries(points)) proj[k] = project2d(v)
  const xs = Object.values(proj).map((v) => v[0])
  const ys = Object.values(proj).map((v) => v[1])
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1
  const r = ratio * diag
  const names = Object.keys(proj)
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
    .map(([x, y]) => [x / Math.hypot(x, y), y / Math.hypot(x, y)])
  const offsets = {}
  const placed = { ...proj }
  for (const n of names) {
    const P = proj[n]
    const needMove = edges.some(([a, b]) => {
      if (a === n || b === n) return false
      const A = proj[a], B = proj[b]
      // 断言用「线段是否穿过标签方框」判，方框对角半径 ≈ r*1.42，故安全距离取 1.5r
      return A && B && pointSegmentDistance(P, A, B) < r * 1.5
    })
    if (!needMove) continue
    let best = null
    for (const k of [1.8, 2.6, 3.4]) {
      for (const [dx, dy] of dirs) {
        const cand = [P[0] + dx * k * r, P[1] + dy * k * r]
        let minEdge = Infinity
        for (const [a, b] of edges) {
          if (a === n || b === n) continue
          const A = proj[a], B = proj[b]
          if (!A || !B) continue
          minEdge = Math.min(minEdge, pointSegmentDistance(cand, A, B))
        }
        let minPt = Infinity
        for (const m of names) {
          if (m === n) continue
          minPt = Math.min(minPt, Math.hypot(cand[0] - placed[m][0], cand[1] - placed[m][1]))
        }
        const score = Math.min(minEdge, minPt) - k * r * 0.05
        if (!best || score > best.score) best = { score, off: [cand[0] - P[0], cand[1] - P[1]], clear: minEdge >= r * 1.5 && minPt >= r * 1.5 }
      }
      if (best?.clear) break
    }
    if (best && best.score > r) {
      offsets[n] = [Number(best.off[0].toFixed(4)), Number(best.off[1].toFixed(4))]
      placed[n] = [P[0] + offsets[n][0], P[1] + offsets[n][1]]
    }
  }
  return offsets
}

/**
 * 折叠图的「折痕可读角」（2026-12-04）
 * ─────────────────────────────────────
 * 斜二测把 y 方向压一半再转 45°，若折痕 BE 恰好落在 y 向，投影后只剩 0.2 个 BC 长，
 * A1B 与 A1E 几乎重合、B/E 标签叠字（18 题实测）。这里绕 z 轴扫角，取第一个
 * 让 |BE|投影 / |BC|投影 ≥ 0.45 且整体宽高比 ≤ 2.3 的角度。
 * 判据只依赖图形本身的投影比例，不写死角度；扫描失败则退回最优角。
 */
function foldReadableRotation(points, names, { stepDeg = 5, maxDeg = 60, floor = 0.45, maxAspect = 2.3 } = {}) {
  const score = (deg) => {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a)
    const proj = {}
    for (const n of names) {
      const [x, y, z] = points[n]
      const rx = x * c - y * sn, ry = x * sn + y * c
      proj[n] = project2d([rx, ry, z])
    }
    const d = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1])
    const bc = d(proj.B, proj.C) || 1
    const be = d(proj.B, proj.E)
    const xs = Object.values(proj).map((p) => p[0])
    const ys = Object.values(proj).map((p) => p[1])
    const w = Math.max(...xs) - Math.min(...xs)
    const h = Math.max(...ys) - Math.min(...ys)
    return { ratio: be / bc, aspect: h > 1e-9 ? w / h : 99 }
  }
  let best = { deg: 0, ratio: score(0).ratio, ok: false }
  for (let deg = 0; deg <= maxDeg; deg += stepDeg) {
    const sc = score(deg)
    const ok = sc.ratio >= floor && sc.aspect <= maxAspect
    if (ok) return deg
    if (sc.ratio > best.ratio && sc.aspect <= maxAspect) best = { deg, ratio: sc.ratio, ok: false }
  }
  return best.ratio > score(0).ratio ? best.deg : 0
}

function autoRotateToAvoidLabels(points, edges, bodyNames, { stepDeg = 5, maxDeg = 60, ratio = 0.030 } = {}) {
  const p2 = (q) => project2d(q)
  const violations = (pts) => {
    const proj = {}
    for (const k of Object.keys(pts)) proj[k] = p2(pts[k])
    const xs = Object.values(proj).map((v) => v[0])
    const ys = Object.values(proj).map((v) => v[1])
    const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1
    const r = ratio * diag
    let bad = 0
    for (const n of bodyNames) {
      const P = proj[n]
      if (!P) continue
      for (const [a, b] of edges) {
        if (a === n || b === n) continue
        const A = proj[a], B = proj[b]
        if (!A || !B) continue
        if (pointSegmentDistance(P, A, B) < r) bad += 1
      }
    }
    // 标签互相贴住（折叠图 B/E 只差 0.03 个宽度时，两个字会叠在一起）
    const ns = bodyNames.filter((n) => proj[n])
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const p1 = proj[ns[i]], p2 = proj[ns[j]]
        if (Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) < r * 1.9) bad += 1
      }
    }
    return bad
  }
  let best = { deg: 0, bad: violations(points) }
  if (best.bad === 0) return 0
  for (let deg = stepDeg; deg <= maxDeg; deg += stepDeg) {
    const a = (deg * Math.PI) / 180
    const c = Math.cos(a), sn = Math.sin(a)
    const rot = {}
    for (const [k, v] of Object.entries(points)) rot[k] = [v[0] * c - v[1] * sn, v[0] * sn + v[1] * c, v[2]]
    const bad = violations(rot)
    if (bad < best.bad) best = { deg, bad }
    if (bad === 0) return deg
  }
  return best.bad < violations(points) ? best.deg : 0
}

export const SHAPE_TEMPLATES = {
  // 正方体 ABCD-A1B1C1D1（棱长 2，底面 ABCD，上面 A1B1C1D1）
  cube: {
    points: {
      A: [0, 0, 0], B: [2, 0, 0], C: [2, 2, 0], D: [0, 2, 0],
      A1: [0, 0, 2], B1: [2, 0, 2], C1: [2, 2, 2], D1: [0, 2, 2],
    },
    segments: [
      ['A', 'B'], ['B', 'C'], ['A', 'A1'], ['B', 'B1'], ['C', 'C1'],
      ['A1', 'B1'], ['B1', 'C1'], ['C1', 'D1'], ['D1', 'A1'],
    ],
    dashed: [['A', 'D'], ['D', 'C'], ['D', 'D1']],
  },
  // 四棱锥 P-ABCD
  pyramid4: {
    points: { A: [0, 0, 0], B: [2, 0, 0], C: [2, 2, 0], D: [0, 2, 0], P: [1, 1, 2.4] },
    segments: [['A', 'B'], ['B', 'C'], ['P', 'A'], ['P', 'B'], ['P', 'C']],
    dashed: [['A', 'D'], ['D', 'C'], ['P', 'D']],
  },
  // 三棱锥 P-ABC
  pyramid3: {
    points: { A: [0, 0, 0], B: [2.2, 0, 0], C: [1.1, 1.9, 0], P: [1.1, 0.7, 2.2] },
    segments: [['A', 'B'], ['P', 'A'], ['P', 'B']],
    // ★ 2026-12-04 遮挡复算：C 在背面，AC、BC、PC 三条都被前面 PAB 挡住。
    dashed: [['A', 'C'], ['B', 'C'], ['P', 'C']],
  },
  // 三棱柱 ABC-A1B1C1
  prism3: {
    points: {
      A: [0, 0, 0], B: [2.2, 0, 0], C: [1.1, 1.9, 0],
      A1: [0, 0, 2], B1: [2.2, 0, 2], C1: [1.1, 1.9, 2],
    },
    segments: [
      ['A', 'B'], ['A', 'A1'], ['B', 'B1'],
      ['A1', 'B1'], ['B1', 'C1'], ['C1', 'A1'],
    ],
    // ★ 2026-12-04 确定性遮挡复算：C 是背面顶点，CC1 被前面 ABB1A1 挡住，
    //   必须虚化。此前误列为实线，射线求交断言一跑就露馅。
    dashed: [['A', 'C'], ['B', 'C'], ['C', 'C1']],
  },
  // 四棱柱 ABCD-A1B1C1D1
  prism4: {
    points: {
      A: [0, 0, 0], B: [2, 0, 0], C: [2, 2, 0], D: [0, 2, 0],
      A1: [0, 0, 2], B1: [2, 0, 2], C1: [2, 2, 2], D1: [0, 2, 2],
    },
    segments: [
      ['A', 'B'], ['B', 'C'], ['A', 'A1'], ['B', 'B1'], ['C', 'C1'],
      ['A1', 'B1'], ['B1', 'C1'], ['C1', 'D1'], ['D1', 'A1'],
    ],
    dashed: [['A', 'D'], ['D', 'C'], ['D', 'D1']],
  },
  // 长方体（默认 2×1.4×1.8）
  cuboid: {
    points: {
      A: [0, 0, 0], B: [2, 0, 0], C: [2, 1.4, 0], D: [0, 1.4, 0],
      A1: [0, 0, 1.8], B1: [2, 0, 1.8], C1: [2, 1.4, 1.8], D1: [0, 1.4, 1.8],
    },
    segments: [
      ['A', 'B'], ['B', 'C'], ['A', 'A1'], ['B', 'B1'], ['C', 'C1'],
      ['A1', 'B1'], ['B1', 'C1'], ['C1', 'D1'], ['D1', 'A1'],
    ],
    dashed: [['A', 'D'], ['D', 'C'], ['D', 'D1']],
  },
  // 正方形与梯形所在平面互相垂直（real07 类：正方形 ADEF ⊥ 梯形 ABCD）
  // AB∥CD、AD⊥CD、AB=AD、CD=cdRatio·AB；正方形 ADEF 以 AD 为边竖起
  'square-trapezoid': {
    points: {
      A: [0, 0, 0], B: [2, 0, 0], D: [0, 2, 0], C: [4, 2, 0],
      E: [0, 2, 2], F: [0, 0, 2],
    },
    segments: [
      ['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'A'],
      ['D', 'E'], ['E', 'F'], ['F', 'A'],
    ],
    dashed: [],
  },
  // 平行六面体 ABCD-A1B1C1D1（底面为平行四边形，侧棱平行且相等但不垂直底面）
  // 坐标由 PARALLELEPIPED_DEFAULT 算出；dashed 留空，最终由遮挡复算决定（绝不手写）。
  parallelepiped: {
    points: PARALLELEPIPED_DEFAULT.points,
    segments: PARALLELEPIPED_DEFAULT.segments,
    // 模板这里只是「拓扑占位」（供点数/棱数断言），真实虚实线在 applyShapeTemplate
    // 里由遮挡复算覆盖，任何情况下都不允许沿用这里的声明。
    dashed: PARALLELEPIPED_DEFAULT.dashed,
  },
  // 折叠梯形（Q18 类）：AD∥BC，AB=BC=s，AD=2s；折痕 BE，E 为 AD 中点，A→A1
  // ★ 与原卷印刷图对齐（2026-12-04）：图中 A 是折前参考点（保留标注），
  //   实线 = A1A/A1B/A1C/A1D/A1E/BE/BC/CD；虚线 = 折前轮廓 AB、AD（A-E-D）。
  'fold-trapezoid': {
    points: { A: FOLD_DEFAULT.A, ...FOLD_DEFAULT.points },
    segments: [
      ['A1', 'A'], ['A1', 'B'], ['A1', 'C'], ['A1', 'D'], ['A1', 'E'],
      ['B', 'E'], ['B', 'C'], ['C', 'D'],
    ],
    dashed: [['A', 'B'], ['A', 'E'], ['E', 'D']],
  },
}

/**
 * 套用标准几何体模板：AI 只需给 shape + 棱上点，坐标全部由模板确定。
 * 支持：
 *   spec.shape           模板名（cube/pyramid4/pyramid3/prism3/prism4/cuboid）
 *   spec.extraPoints     { E: {edge:['A1','B1'], t:0.5} }  棱上分点
 *   spec.extraSegments   [[E,C1], ...]  附加实线
 *   spec.extraDashed     [[E,F], ...]   附加虚线
 */
export function applyShapeTemplate(spec) {
  const tpl = SHAPE_TEMPLATES[spec?.shape]
  if (!tpl) return spec

  // ★ 2026-12-04：正方形+梯形垂直组合体（real07 类），坐标全由参数算出
  if (spec.shape === 'square-trapezoid') {
    const side = Number(spec.base?.side) > 0 ? Number(spec.base.side) : 2
    const cdRatio = Number(spec.base?.cdRatio) > 1 ? Number(spec.base.cdRatio) : 2
    const A = [0, 0, 0]
    const B = [side, 0, 0]
    const D = [0, side, 0]
    const C = [cdRatio * side, side, 0]
    const E = [0, side, side]
    const F = [0, 0, side]
    const points = { A, B, C, D, E, F, ...(spec.points || {}) }
    // 棱上分点（extraPoints，如 M 在 EC 上）：与通用分支同语义，必须在遮挡计算前落点
    for (const [name, def] of Object.entries(spec.extraPoints || {})) {
      if (Array.isArray(def?.at)) { points[name] = def.at.map(Number); continue }
      const edge = def?.edge
      if (!Array.isArray(edge) || edge.length !== 2) continue
      const pa = points[edge[0]], pb = points[edge[1]]
      if (!pa || !pb) continue
      const t = Math.min(1, Math.max(0, Number(def.t ?? 0.5)))
      points[name] = [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t]
    }
    const edges = [['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'A'], ['D', 'E'], ['E', 'F'], ['F', 'A']]
    const extraSeg = (spec.extraSegments || []).filter((e) => points[e[0]] && points[e[1]])
    const extraDash = (spec.extraDashed || []).filter((e) => points[e[0]] && points[e[1]])
    const all = [...edges, ...extraSeg, ...extraDash]
    const faces = FACES['square-trapezoid']
    const shouldHide = occludedEdgeSet(points, all, faces)
    const solid = []
    const dashed = []
    for (const e of all) (shouldHide.has(edgeKey(e[0], e[1])) ? dashed : solid).push(e)
    return { ...spec, mode: 'solid', points, segments: solid, dashed }
  }

  // ★ 2026-12-04 图型覆盖：平行六面体 / 斜四棱柱
  //   底面平行四边形 + 侧棱平行且相等（不垂直底面）。虚实线一律遮挡复算，绝不手写。
  if (spec.shape === 'parallelepiped') {
    const geo = parallelepipedGeometry({
      side: Number(spec.base?.side) || 2,
      angleDeg: Number(spec.base?.angleDeg) || 70,
      height: Number(spec.base?.height) || 2.6,
      shear: spec.shear || PARALLELEPIPED_SHEAR,
    })
    const points = { ...geo.points, ...(spec.points || {}) }
    for (const [name, def] of Object.entries(spec.extraPoints || {})) {
      if (Array.isArray(def?.at)) { points[name] = def.at.map(Number); continue }
      const edge = def?.edge
      if (!Array.isArray(edge) || edge.length !== 2) continue
      const pa = points[edge[0]], pb = points[edge[1]]
      if (!pa || !pb) continue
      const tt = Number.isFinite(Number(def.t)) ? Number(def.t) : 0.5
      points[name] = [0, 1, 2].map((i) => pa[i] + (pb[i] - pa[i]) * tt)
    }
    const segments = [...geo.segments]
    const dashed = [...geo.dashed]
    for (const e of (spec.extraSegments || [])) if (points[e[0]] && points[e[1]]) segments.push(e)
    for (const e of (spec.extraDashed || [])) if (points[e[0]] && points[e[1]]) dashed.push(e)
    // 刚体旋转（Fixer 拉开近共线棱用）；未指定时由引擎确定性扫描避免标签压辅助线
    const bodyNames = geo.segments.flat()
    const rzAuto = spec.rotateZ === undefined
      ? autoRotateToAvoidLabels(points, [...segments, ...dashed], [...new Set(bodyNames)])
      : 0
    const rz0 = Number(spec.rotateZ) || rzAuto || 0
    if (rz0) {
      const a0 = rz0 * Math.PI / 180, c0 = Math.cos(a0), s0 = Math.sin(a0)
      for (const k of Object.keys(points)) {
        const [x, y, z] = points[k]
        points[k] = [x * c0 - y * s0, x * s0 + y * c0, z]
      }
    }
    // 遮挡复算：剪切/旋转后真实遮挡会变，必须重算而不是沿用模板 dashed
    const all0 = [...segments, ...dashed]
    const hide0 = occludedEdgeSet(points, all0, FACES.parallelepiped)
    const solid0 = [], hidden0 = []
    for (const e of all0) (hide0.has(edgeKey(e[0], e[1])) ? hidden0 : solid0).push(e)
    // 标签自动摆放（仅补用户没指定的）
    const autoLabels = spec.autoLabel === false ? {} : autoPlaceLabels(points, all0)
    const labelPlacement = { ...autoLabels, ...(spec.labelPlacement || {}) }
    return {
      ...spec, mode: 'solid', points, segments: solid0, dashed: hidden0,
      labelPlacement, obliquMeta: geo,
    }
  }

  // ★ 2026-12-04 B2：折叠梯形（参数化，坐标由题干约束算出）
  //   AD∥BC，AB=BC=s，AD=2s，h=2√3/s；折痕 BE，E 在 AD 上；A→A1。
  if (spec.shape === 'fold-trapezoid') {
    const geo = foldTrapezoidGeometry({
      s: Number(spec.base?.s ?? spec.s),
      t: Number(spec.fold?.t ?? 0.5),
      angleDeg: Number(spec.fold?.angleDeg ?? 60),
      area: spec.base?.area ?? spec.area ?? null,
      h: spec.base?.h ?? null,
    })
    const points = { A: geo.A, ...geo.points, ...(spec.points || {}) }
    // 边集必须取「模板声明」的与原卷一致集合（之前用 geo.segments 会漏 A1A/A1C/A1D 与折前轮廓虚线）
    const foldTpl = SHAPE_TEMPLATES['fold-trapezoid']
    const segments = [...foldTpl.segments]
    const dashed = [...foldTpl.dashed]
    for (const [name, def] of Object.entries(spec.extraPoints || {})) {
      if (Array.isArray(def?.at)) { points[name] = def.at.map(Number); continue }
      const edge = def?.edge
      if (!Array.isArray(edge) || edge.length !== 2) continue
      const pa = points[edge[0]], pb = points[edge[1]]
      if (!pa || !pb) continue
      const tt = Number.isFinite(Number(def.t)) ? Number(def.t) : 0.5
      points[name] = [0, 1, 2].map((i) => pa[i] + (pb[i] - pa[i]) * tt)
    }
    for (const e of (spec.extraSegments || [])) if (points[e[0]] && points[e[1]]) segments.push(e)
    for (const e of (spec.extraDashed || [])) if (points[e[0]] && points[e[1]]) dashed.push(e)
    // ★ 相机分离：折痕 BE 在斜二测下会被压成近竖直短段（B/E 只差 0.03 宽度），
    //   导致 A1B 与 A1E 看起来是同一条线、B/E 标签叠字。绕 z 轴找角度让 BE 投影展开。
    if (spec.rotateZ === undefined) {
      const names = Object.keys(points)
      const deg = foldReadableRotation(points, names)
      if (deg) {
        const a = (deg * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a)
        for (const k of Object.keys(points)) {
          const [x, y, z] = points[k]
          points[k] = [x * c - y * sn, x * sn + y * c, z]
        }
      }
    }
    // 虚实线：投影 + 射线面求交，绝不用手写 dashed；
    // 例外：折前轮廓 AB / AD(A-E-D) 是原卷印刷图固定画法，永远虚线（不做遮挡重算）。
    const faces = FACES['fold-trapezoid']
    const all = [...segments, ...dashed]
    const shouldHide = occludedEdgeSet(points, all, faces)
    const ghostKey = new Set([['A', 'B'], ['A', 'E'], ['E', 'D']].map(([a, b]) => edgeKey(a, b)))
    const solid = []
    const hiddenEdges = []
    for (const e of all) {
      const k = edgeKey(e[0], e[1])
      if (ghostKey.has(k) || shouldHide.has(k)) hiddenEdges.push(e)
      else solid.push(e)
    }
    // ★ 2026-12-04 标签避让提前：折痕 BE 附近 B/E 挤在一起，接同一套确定性摆放
    // 折叠图的字母本来就挤在折痕附近，用比断言更严的半径（0.045 vs 0.028）主动外推
    const autoLabels = spec.autoLabel === false ? {} : autoPlaceLabels(points, all, { ratio: 0.045 })
    const labelPlacement = { ...autoLabels, ...(spec.labelPlacement || {}) }
    return {
      ...spec, mode: 'solid', points, segments: solid, dashed: hiddenEdges,
      labelPlacement, foldMeta: geo,
    }
  }

  // ★ 底面参数化（2026-12-03）：标准模板只给了正方形底，但真题里「底面 ABCD 为菱形，
  //   ∠BAD=π/3」「底面为矩形，AB=2,BC=3」比比皆是。底面形状不参数化，
  //   画出来的锥体就是错的（菱形底被画成正方形，D 点位置全错）。
  //   支持：base={kind:'rhombus'|'rect'|'square', side|w,h|angleDeg}
  let tplPoints = { ...tpl.points }
  const base = spec?.base && typeof spec.base === 'object' ? spec.base : null

  // 正方体 / 长方体：模板按棱长 2 写死，这里按题干真实棱长等比缩放
  if (base && (spec.shape === 'cube' || spec.shape === 'cuboid')) {
    const sx = Number(base.side) || Number(base.w) || 2
    const sy = Number(base.h) || sx
    const sz = Number(base.height) || sx
    for (const k of Object.keys(tplPoints)) {
      const p = tplPoints[k]
      tplPoints[k] = [p[0] / 2 * sx, p[1] / 2 * sy, p[2] / 2 * sz]
    }
  }

  if (base && (spec.shape === 'pyramid4' || spec.shape === 'prism4' || spec.shape === 'pyramid3')) {
    const kind = String(base.kind || 'square').toLowerCase()
    const side = Number(base.side) || 2
    const ang = (Number(base.angleDeg) || 60) * Math.PI / 180
    const w = Number(base.w) || side
    const hgt = Number(base.h) || side
    let A, B, C, D
    if (kind === 'rhombus') {
      // A 在原点，AB 沿 x 轴长 side，AD 与 AB 夹角 angleDeg（∠BAD）
      A = [0, 0, 0]
      B = [side, 0, 0]
      D = [side * Math.cos(ang), side * Math.sin(ang), 0]
      C = [B[0] + D[0], B[1] + D[1], 0]
    } else if (kind === 'rect') {
      A = [0, 0, 0]; B = [w, 0, 0]; C = [w, hgt, 0]; D = [0, hgt, 0]
    } else {
      A = [0, 0, 0]; B = [side, 0, 0]; C = [side, side, 0]; D = [0, side, 0]
    }
    if (spec.shape === 'pyramid3') {
      // ★ 顶点绝不能丢：以前 base 参数化时只留 A/B/C，P 被覆盖掉，
      //   画出来是平面三角形而非三棱锥，QA 会（正确地）判形实不符。
      tplPoints = {
        A, B, C,
        P: [(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, Number(spec.apexHeight) || 2.2],
      }
    } else {
      const zTop = Number(base.height) || (spec.shape === 'prism4' ? 2 : 0)
      tplPoints = { A, B, C, D }
      if (spec.shape === 'pyramid4') {
        // 默认顶点在底面形心正上方；显式 apexHeight 必须在这里生效（Fixer 定向修复依赖它），
        // 未给高度时才由 autoAspect 按出版比例反推。
        tplPoints.P = [(A[0] + C[0]) / 2, (A[1] + C[1]) / 2, Number(spec.apexHeight) || 1.6]
      }
      if (spec.shape === 'prism4') {
        tplPoints.A1 = [A[0], A[1], zTop]; tplPoints.B1 = [B[0], B[1], zTop]
        tplPoints.C1 = [C[0], C[1], zTop]; tplPoints.D1 = [D[0], D[1], zTop]
      }
    }
  }

  // ★ 顶点位置（2026-12-03）：「PA⊥平面ABCD」的锥，顶点必须落在 A 的正上方，
  //   而不是底面中心上方。apexAt 指定哪个顶点正上方，apexHeight 指定高度。
  // ★ 2026-12-04：apexAt 只对锥体有意义。三棱柱/四棱柱曾因模型误传 apexAt 被注入一个
  //   多余的 P 点（6点变7点），QA 判 SPEC_TOPOLOGY_BAD 直接打死（三棱柱实测 60s 全废）。
  if (spec?.apexAt && (spec.shape === 'pyramid4' || spec.shape === 'pyramid3') && tplPoints[spec.apexAt]) {
    const anchor = tplPoints[spec.apexAt]
    const h = Number(spec.apexHeight) || 2.4
    tplPoints.P = [anchor[0], anchor[1], (anchor[2] || 0) + h]
  }

  // ★ 自动舒展（2026-12-03）：题目没给具体高时，按投影后的宽高比反推顶点高度，
  //   让图形像标准卷那样接近 1.27（实测 h=2.4 时是 1.51，太扁；1.27 才对）。
  //   给了 apexHeight 或 points.P 的绝不干预。
  const isCone = spec.shape === 'pyramid4' || spec.shape === 'pyramid3'
  if (isCone && tplPoints.P && !Number(spec.apexHeight) && !(spec.points && spec.points.P) && spec.autoAspect !== false) {
    const S2v = Math.SQRT1_2
    const proj = ([x, y, z = 0]) => [x + y * 0.5 * S2v, y * 0.5 * S2v + z]
    const baseKeys = Object.keys(tplPoints).filter((k) => k !== 'P')
    const projBase = baseKeys.map((k) => proj(tplPoints[k]))
    const wProj = Math.max(...projBase.map((p) => p[0])) - Math.min(...projBase.map((p) => p[0]))
    const baseTop = Math.max(...projBase.map((p) => p[1]))
    const baseBottom = Math.min(...projBase.map((p) => p[1]))
    const baseProjH = baseTop - baseBottom
    // 出版比例按终审实测校准：1.27 会画出视觉模型判定的“瘦长锥”，1.45 才舒展且不扁
    const TARGET_RATIO = 1.45
    const targetH = wProj / TARGET_RATIO            // 期望的「投影总高」
    const anchor = tplPoints[spec.apexAt] || tplPoints.P
    // 顶点投影 y = anchor.y*0.3536 + apexZ，故 apexZ = targetH - (anchor投影y - 底最低y)
    const anchorProjY = (anchor[1] || 0) * 0.5 * S2v
    const apexZ = Math.max(baseProjH * 1.15, targetH - (anchorProjY - baseBottom))
    // ★ 2026-12-04 修复：无 apexAt 时 anchor 就是模板自带的 P（已含高度 2.2/2.4），
    //   直接叠加 apexZ 会把高度滚成 3.2+，画成“竹竿”。基准面必须取底面 z。
    const baseZ = (tplPoints.A && tplPoints.A[2]) || 0
    tplPoints.P = [anchor[0], anchor[1], baseZ + apexZ]
  }

  // ★ D 标签避让（2026-12-03，四棱锥 + 顶点锚角专用）
  //   顶点锚在 A 时，D 落在长对角线 AC 的上方仅 0.34 单位，GGB 自动避让仍会把
  //   「D」压到 AC 上。实测：往下偏不可行（下方 65px 就是 AC），
  //   唯一干净的空白区是 D 沿 PD 斜面的右上方。这里给默认覆写，题目可用 labelPlacement 覆盖。
  if (spec.shape === 'pyramid4' && spec.apexAt && !spec.labelPlacement) {
    spec.labelPlacement = { D: [0.06, 0.16] }
  }
  // ★ 视角旋转（Fixer 定向修复用）：虚线 PD 与实线 PA 在某些正锥投影下几乎共线，
  //   终审模型会误判成「PA 被画成虚线」。绕 z 轴旋转整个几何体可拉开两条棱，
  //   且正方形底面、棱长、垂直关系完全不变（纯刚体旋转）。
  const rz = Number(spec.rotateZ) || 0
  if (rz) {
    const a = rz * Math.PI / 180
    const cos = Math.cos(a), sin = Math.sin(a)
    for (const k of Object.keys(tplPoints)) {
      const [x, y, z] = tplPoints[k]
      tplPoints[k] = [x * cos - y * sin, x * sin + y * cos, z]
    }
  }

  // ★ 斜四棱柱：平行六面体的等价形态（底面矩形/菱形 + 侧棱倾斜）。
  //   只平移顶面四点，底面与棱的连接关系完全不变。
  if (spec.shear && (spec.shape === 'prism4' || spec.shape === 'cuboid')) {
    const [dx0, dy0] = Array.isArray(spec.shear)
      ? spec.shear.map(Number)
      : [Number(spec.shear?.dx) || 0, Number(spec.shear?.dy) || 0]
    for (const k of ['A1', 'B1', 'C1', 'D1']) {
      if (tplPoints[k]) tplPoints[k] = [tplPoints[k][0] + dx0, tplPoints[k][1] + dy0, tplPoints[k][2]]
    }
  }

  const points = { ...tplPoints, ...(spec.points || {}) }
  const segments = [...tpl.segments]
  const dashed = [...tpl.dashed]

  // 模板里的实/虚线是按"从右前上方看"的标准视角写死的；若顶点锚在某个角上，
  // 遮挡关系会变（例如 PA⊥底面时 P 在左上，被遮挡的棱不同）。
  // 这里根据"顶点水平位置"做一次确定性重排：顶点在 A 上方时，A 的对角棱可见性反转。
  if (spec?.apexAt && (spec.shape === 'pyramid4' || spec.shape === 'pyramid3')) {
    const k = String(spec.apexAt).toUpperCase()
    const hiddenMap = {
      // 顶点在 A 上：从右前上方看，A 是最近点，被挡的是 D 附近的两条
      A: [['D', 'C'], ['P', 'D']],
      B: [['A', 'D'], ['P', 'D']],
      C: [['A', 'B'], ['P', 'B']],
      D: [['B', 'C'], ['P', 'B']],
    }
    if (hiddenMap[k]) {
      const wantDashed = hiddenMap[k].map(([a, b]) => [a, b].sort().join('|'))
      const visible = []
      const hidden = []
      for (const e of segments) {
        if (wantDashed.includes([...e].sort().join('|'))) hidden.push(e)
        else visible.push(e)
      }
      for (const e of dashed) {
        if (wantDashed.includes([...e].sort().join('|'))) hidden.push(e)
        else visible.push(e)
      }
      segments.length = 0
      segments.push(...visible)
      dashed.length = 0
      dashed.push(...hidden)
    }
  }

  for (const [name, def] of Object.entries(spec.extraPoints || {})) {
    if (Array.isArray(def?.at)) { points[name] = def.at.map(Number); continue }
    const edge = def?.edge
    if (!Array.isArray(edge) || edge.length !== 2) continue
    const pa = points[edge[0]], pb = points[edge[1]]
    if (!pa || !pb) continue
    const t = Number.isFinite(Number(def.t)) ? Number(def.t) : 0.5
    points[name] = [0, 1, 2].map((i) => pa[i] + (pb[i] - pa[i]) * t)
  }
  for (const e of (spec.extraSegments || [])) {
    if (points[e[0]] && points[e[1]]) segments.push(e)
  }
  for (const e of (spec.extraDashed || [])) {
    if (points[e[0]] && points[e[1]]) dashed.push(e)
  }

  // ── 视觉比例校正 ──
  // 锥体高 / 底面边长 落在 [0.85, 1.45] 才舒展；AI 常把顶点抬得过高导致"竹竿图"。
  // 保持顶点水平位置不变，只压低高度，绝不影响几何关系（垂直关系仍在同一竖直线上）。
  const apex = points.P || points.S
  if (apex && points.A && points.B) {
    const base = Math.hypot(points.B[0] - points.A[0], points.B[1] - points.A[1]) || 2
    const baseZ = points.A[2] || 0
    const h = apex[2] - baseZ
    const ratio = h / base
    // Fixer 已按视觉终审结论确定性定高时，不再二次钳制（否则修复会被引擎悄悄抵消）
    if ((ratio > 1.45 || ratio < 0.85) && spec.autoAspect !== false) {
      const target = Math.min(1.45, Math.max(0.85, ratio))
      const newH = base * target
      if (points.P) points.P = [points.P[0], points.P[1], baseZ + newH]
      if (points.S) points.S = [points.S[0], points.S[1], baseZ + newH]
    }
  }
  // extraPoints 若挂在这条棱上，比例校正后要重新插值（否则点会浮空）
  for (const [name, def] of Object.entries(spec.extraPoints || {})) {
    if (Array.isArray(def?.at)) continue
    const edge = def?.edge
    if (!Array.isArray(edge) || edge.length !== 2) continue
    const pa = points[edge[0]], pb = points[edge[1]]
    if (!pa || !pb) continue
    const t = Number.isFinite(Number(def.t)) ? Number(def.t) : 0.5
    points[name] = [0, 1, 2].map((i) => pa[i] + (pb[i] - pa[i]) * t)
  }
  // ★ 确定性虚实线重算（2026-12-04 P0 刮骨）：
  //   手写 dashed 在「顶点锚在角上 / 参数化底面」时会与真实遮挡不符（实测曾把 CC1、
  //   AD 等背面棱画成实线）。autoHidden 打开时用射线-面求交重算：
  //   几何上该虚的才虚，该实的才实，不再让视觉模型猜。
  const autoHidden = spec.autoHidden === true || Boolean(spec.shear) || Boolean(spec.apexAt && spec.autoHidden !== false)
  const faces = FACES[spec.shape]
  if (autoHidden && faces) {
    const all = [...segments, ...dashed]
    const shouldHide = occludedEdgeSet(points, all, faces)
    const solid = []
    const hiddenEdges = []
    for (const e of all) (shouldHide.has(edgeKey(e[0], e[1])) ? hiddenEdges : solid).push(e)
    segments.length = 0; segments.push(...solid)
    dashed.length = 0; dashed.push(...hiddenEdges)
  }

  // extraPoints 若不在任何边上也要画出来（点本身）
  return { ...spec, mode: 'solid', points, segments, dashed }
}

let _browser = null
let _page = null

async function getPage() {
  if (_page) return _page
  const { default: puppeteer } = await import('puppeteer')
  if (!_browser) {
    _browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: 'shell',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
             '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    })
  }
  _page = await _browser.newPage()
  await _page.setViewport({ width: 900, height: 900 })
  await _page.goto(GGB_HOST, { waitUntil: 'domcontentloaded' })
  await _page.evaluate((o) => window.createGGB(o), {
    // ★ 画布必须正方形（2026-12-03）：GGB 的 setCoordSystem 会把视口范围铺满画布，
    //   画布非正方形（原 820×740）时，正方形视口被拉成竖长，正方体被画成"瘦高条"。
    appName: 'classic', width: 820, height: 820, showAxes: false,
  })
  return _page
}

export async function closeGgb() {
  try { if (_page) await _page.close() } catch { /* ignore */ }
  try { if (_browser) await _browser.close() } catch { /* ignore */ }
  _page = null; _browser = null
}

function round4(v) { return Number(v.toFixed(4)) }

/** 斜二测投影：3D → 2D 平面 */
function oblique([x, y, z = 0]) {
  return [round4(x + y * 0.5 * S2), round4(y * 0.5 * S2 + z)]
}

/** 采样函数曲线用于 bbox 估计（不依赖 GGB 内部状态） */
function sampleFn(expr, xmin, xmax, n = 60) {
  // 极简多项式求值：仅支持教材题常见的 + - * ^ 与 x、数字（用于视图估算，不要求精确）
  const safe = String(expr).replace(/\s+/g, '')
  if (!/^[0-9x+\-*^().\/]+$/i.test(safe)) return []
  const src = safe.replace(/\^/g, '**')
  let fn
  try { fn = new Function('x', `return ${src}`) } catch { return [] }
  const out = []
  for (let i = 0; i <= n; i++) {
    const x = xmin + (xmax - xmin) * (i / n)
    try {
      const y = fn(x)
      if (Number.isFinite(y)) out.push([x, y])
    } catch { /* ignore */ }
  }
  return out
}

/**
 * 渲染教材规范图
 * @returns {Promise<{png: Buffer, view: object, warnings: string[]}>}
 */
export async function renderTextbookFigure(rawSpec = {}) {
  // 有 shape 就先套标准模板，坐标由代码确定，杜绝 AI 自由编造导致失真
  const spec = rawSpec.shape ? applyShapeTemplate(rawSpec) : rawSpec
  const mode = spec.mode === 'function' ? 'function' : (spec.mode === 'plane' ? 'plane' : 'solid')
  // 线宽按「印刷后」反推：65mm 宽 ≈ 245px@96dpi，原图 810px 要缩到 0.30 倍，
  // 想要印刷 1.6px 的线，原图需 5px。之前用 3px 缩完只剩 0.9px，PA 边几乎看不见。
  const thickness = Number(spec.thickness) || 5
  // 教材图顶点不画实心点：默认 1px（几乎不可见），但保留字母标签
  const pointSize = Number.isFinite(Number(spec.pointSize)) ? Number(spec.pointSize) : 1
  const warnings = []

  const points = spec.points || {}
  const projected = {}
  for (const [name, p] of Object.entries(points)) {
    projected[name] = mode === 'solid' ? oblique(p) : [round4(p[0]), round4(p[1])]
  }

  const cmds = []
  // 1) 点
  for (const [name, xy] of Object.entries(projected)) {
    cmds.push(`${name}=(${xy[0]},${xy[1]})`)
  }

  // 1b) 标签精确覆写 labelPlacement: { D: [dx, dy] }
  //     GGB 自动标签避让只会"尽量不压线"，遇到「PA⊥底面 + 菱形底」这种
  //     顶点挤在长对角线上的情形，D 的标签必然压在 AC 上（实测）。
  //     这里对指定点：隐藏原点标签，用独立 Text 锚到手工指定的空白位置。
  const labelOffsets = (spec.labelPlacement && typeof spec.labelPlacement === 'object') ? spec.labelPlacement : {}
  const placedLabels = []
  for (const [name, off] of Object.entries(labelOffsets)) {
    const p = projected[name]
    if (!p || !Array.isArray(off) || off.length < 2) continue
    const ax = round4(p[0] + Number(off[0]))
    const ay = round4(p[1] + Number(off[1]))
    cmds.push(`La${name}=(${ax},${ay})`)
    cmds.push(`Ta${name}=Text("${String(spec.captions?.[name] || name).replace(/"/g, '\\"')}",La${name})`)
    placedLabels.push(name)
  }
  // 2) 曲线（限区间）
  const fnSpecs = []
  for (const f of (spec.functions || [])) {
    const nm = f.name || 'f'
    const xmin = Number(f.xmin ?? -3), xmax = Number(f.xmax ?? 3)
    cmds.push(`${nm}=Function(${f.expr},${round4(xmin)},${round4(xmax)})`)
    fnSpecs.push(`${nm}`)
  }
  // 3) 直线
  for (const ln of (spec.lines || [])) {
    if (ln.expr) cmds.push(`Line(${ln.expr})`)
    else if (ln.through && ln.through.length === 2) cmds.push(`Line(${ln.through[0]},${ln.through[1]})`)
  }
  // 3b) 隐式曲线（椭圆/双曲线/抛物线）：c1: x^2/16+y^2/9=1
  for (const cv of (spec.curves || [])) {
    const nm = cv.name || 'c1'
    if (cv.eq) cmds.push(`${nm}: ${cv.eq}`)
  }
  // 4) 线段 / 虚线（显式命名，虚线精确落点，杜绝顺序猜测）
  //    ⚠ 关键：同一条边不能既画实线又画虚线 —— 两条重合线段叠画时，
  //    虚线的空隙会露出下面的实线，视觉上等同实线（已由四棱锥实测复现）。
  //    这里以虚线为准，自动从实线集合剔除重复边。
  const edgeKey = (a, b) => [a, b].sort().join('|')
  const dashedKeys = new Set((spec.dashed || []).map(([a, b]) => edgeKey(a, b)))
  const solidSegNames = []
  const dashedSegNames = []
  let segIdx = 0
  for (const [a, b] of (spec.segments || [])) {
    if (dashedKeys.has(edgeKey(a, b))) continue   // 该边要用虚线，跳过实线
    const nm = `s${++segIdx}`
    cmds.push(`${nm}=Segment(${a},${b})`)
    solidSegNames.push(nm)
  }
  let dashIdx = 0
  for (const [a, b] of (spec.dashed || [])) {
    // 独立命名 d1/d2…：与实线 s1..sN 隔离，且避免两位数字名被 GGB 误解析
    const nm = `d${++dashIdx}`
    cmds.push(`${nm}=Segment(${a},${b})`)
    dashedSegNames.push(nm)
  }
  // 5) 圆
  for (const c of (spec.circles || [])) {
    if (c.center && c.point) cmds.push(`Circle(${c.center},${c.point})`)
    else if (c.center && c.radius) cmds.push(`Circle(${c.center},${round4(c.radius)})`)
  }
  // 坐标轴命令在 view 计算后再追加（长度需按视图铺满，避免小十字）

  // 自动视图范围
  let view = spec.view
  if (!view) {
    const pts = [...Object.values(projected)]
    for (const f of (spec.functions || [])) {
      pts.push(...sampleFn(f.expr, Number(f.xmin ?? -3), Number(f.xmax ?? 3)))
    }
    for (const ln of (spec.lines || [])) {
      if (ln.through && ln.through.length === 2 && projected[ln.through[0]] && projected[ln.through[1]]) {
        pts.push(projected[ln.through[0]], projected[ln.through[1]])
      }
    }
    for (const c of (spec.circles || [])) {
      if (c.center && projected[c.center] && Number.isFinite(Number(c.radius))) {
        const [cx, cy] = projected[c.center]
        pts.push([cx - Number(c.radius), cy - Number(c.radius)], [cx + Number(c.radius), cy + Number(c.radius)])
      }
    }
    // 圆锥曲线：从标准方程粗估包围盒（x²/a² ± y²/b² = 1）
    for (const cv of (spec.curves || [])) {
      const m = String(cv.eq || '').match(/x\^2\/([\d.]+)\s*[+\-]\s*y\^2\/([\d.]+)/)
      if (m) {
        const a = Math.sqrt(Number(m[1])), b = Math.sqrt(Number(m[2]))
        const r = Math.max(a, b) * 1.25
        pts.push([-r, -r], [r, r])
      }
    }
    const xs = pts.map((p) => p[0]).filter(Number.isFinite)
    const ys = pts.map((p) => p[1]).filter(Number.isFinite)
    if (xs.length && ys.length) {
      let xmin = Math.min(...xs), xmax = Math.max(...xs)
      let ymin = Math.min(...ys), ymax = Math.max(...ys)
      if (xmax - xmin < 1e-6) { xmin -= 1; xmax += 1 }
      if (ymax - ymin < 1e-6) { ymin -= 1; ymax += 1 }
      // ★ 正方形视口（2026-12-03）：setCoordSystem 会把给定范围**铺满整个画布**，
      //   若 x/y 范围不等，图形就被拉伸。正方体斜二测本应接近正方形，
      //   之前按 x、y 各自留白导致画出来瘦高 1:2，看着像长方体 —— 严重失真。
      //   这里统一取长边做正方形视口，保证纵横比恒为 1:1。
      const w = xmax - xmin, h = ymax - ymin
      // ★ 2026-12-04：14% 留白不足以容纳顶点字母（P/A/B/C 被画布边缘裁掉），
      //   加到 27.5%/边，保证标签完整入画。
      const side = Math.max(w, h) * 1.55
      const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2
      view = {
        xmin: round4(cx - side / 2), xmax: round4(cx + side / 2),
        ymin: round4(cy - side / 2), ymax: round4(cy + side / 2),
      }
    } else {
      view = { xmin: -3, xmax: 3, ymin: -3, ymax: 3 }
      warnings.push('无法推断视图范围，使用默认 -3..3')
    }
  }

  // 坐标轴：按视图范围铺满，黑色箭头（教材函数图标准）
  const axes = spec.axes === true
  if (axes) {
    const x0 = round4(view.xmin + (view.xmax - view.xmin) * 0.03)
    const x1 = round4(view.xmax - (view.xmax - view.xmin) * 0.03)
    const y0 = round4(view.ymin + (view.ymax - view.ymin) * 0.03)
    const y1 = round4(view.ymax - (view.ymax - view.ymin) * 0.03)
    cmds.push(`AxX=Vector((${x0},0),(${x1},0))`)
    cmds.push(`AxY=Vector((0,${y0}),(0,${y1}))`)
  }

  const page = await getPage()

  // ★ 按「实际画布宽高比」校正视口（2026-12-03）
  //   GGB applet 注入后宽度并不等于传入的 width（实测被压到 ~482px，高度却是 818px），
  //   而 setCoordSystem 会把视口铺满画布 → 正方形视口被拉成竖长，正方体画成"瘦高条"。
  //   这里先量真实画布，再把视口比例调成与画布一致，保证图形纵横比恒为 1:1。
  try {
    const canvas = await page.evaluate(() => {
      // 必须读真实 <canvas>（GGB 渲染面），#ggb 容器的 100% 宽度会给出 900 的假值
      const cs = Array.from(document.querySelectorAll('canvas'))
        .map((c) => ({ w: c.clientWidth || c.width, h: c.clientHeight || c.height }))
        .filter((s) => s.w > 50 && s.h > 50)
        .sort((a, b) => b.w * b.h - a.w * a.h)
      if (cs.length) return cs[0]
      const el = document.getElementById('ggb')
      return { w: (el && el.clientWidth) || 820, h: (el && el.clientHeight) || 820 }
    })
    const aspect = canvas.w / Math.max(1, canvas.h)
    const vw = view.xmax - view.xmin
    const vh = view.ymax - view.ymin
    if (vw > 0 && vh > 0 && Math.abs(vw / vh - aspect) > 0.02) {
      if (vw / vh < aspect) {
        const nw = vh * aspect
        const cx = (view.xmin + view.xmax) / 2
        view.xmin = round4(cx - nw / 2); view.xmax = round4(cx + nw / 2)
      } else {
        const nh = vw / aspect
        const cy = (view.ymin + view.ymax) / 2
        view.ymin = round4(cy - nh / 2); view.ymax = round4(cy + nh / 2)
      }
      warnings.push(`画布 ${canvas.w}×${canvas.h}，已按实际比例校正视口以防图形拉伸`)
    }
  } catch (e) {
    warnings.push(`画布尺寸探测失败：${String(e?.message || e).slice(0, 80)}`)
  }

  const auxiliaryPointNames = Object.keys(spec.extraPoints || {})
  await page.evaluate(async ({ cmds, view, thickness, pointSize, axes, captions, spec, dashedSegNames, placedLabels, auxiliaryPointNames }) => {
    api.newConstruction()
    await new Promise((r) => setTimeout(r, 120))
    for (const c of cmds) {
      try { api.evalCommand(c) } catch (e) { /* 单条失败不中断 */ }
    }
    // 创建后立即打虚线（隔离实验证明该时机 100% 生效），后续再补一次防覆盖
    for (const nm of dashedSegNames) {
      try { api.setLineStyle(nm, 1) } catch (e) {}
    }

    // 统一样式
    const names = api.getAllObjectNames()
    for (const nm of names) {
      const ty = api.getObjectType(nm)
      if (ty === 'point') {
        // 辅助点（棱上中点等）画成清晰可见的实心点，视觉终审才能确认它真的落在哪条棱上；
        // 主顶点仍保持教材规范的小点。
        try { api.setPointSize(nm, auxiliaryPointNames.includes(nm) ? 4 : pointSize) } catch (e) {}
        try { api.setColor(nm, 0, 0, 0) } catch (e) {}
        try { api.setLabelVisible(nm, true) } catch (e) {}
      } else if (['segment', 'line', 'function', 'vector', 'circle', 'conic', 'implicit'].includes(ty)) {
        try { api.setColor(nm, 0, 0, 0) } catch (e) {}
        try { api.setLineThickness(nm, thickness) } catch (e) {}
        try { api.setLabelVisible(nm, false) } catch (e) {}
      }
    }
    // 坐标轴向量不显示标签
    if (axes) { try { api.setLabelVisible('AxX', false) } catch (e) {} try { api.setLabelVisible('AxY', false) } catch (e) {} }
    // 曲线对象名（c1/l1/fit）是程序标识，不是题目符号，必须隐藏，否则图上会冒出「c1」
    for (const cv of (spec.curves || [])) {
      const nm = cv.name || 'c1'
      if (cv.showLabel === true) continue
      try { api.setLabelVisible(nm, false) } catch (e) {}
    }

    // 虚线二次加固：只设线型，不再改线宽（避免 setLineThickness 重置 lineStyle）
    for (const nm of dashedSegNames) {
      try { api.setLineStyle(nm, 1) } catch (e) {}
    }

    // 辅助点/不需要标注的对象隐藏标签（如切线方向辅助点 R）
    for (const nm of (spec.hideLabels || [])) {
      try { api.setLabelVisible(nm, false) } catch (e) {}
    }

    // 自定义标签（caption 模式）
    for (const [nm, text] of Object.entries(captions || {})) {
      try {
        api.evalCommand(`SetCaption(${nm},"${String(text).replace(/"/g, '\\"')}")`)
        api.evalCommand(`SetLabelMode(${nm},3)`)
      } catch (e) {}
    }

    // 标签精确覆写：隐藏原点标签 + 隐藏锚点 + 文本纯黑无框
    for (const nm of (placedLabels || [])) {
      try { api.setLabelVisible(nm, false) } catch (e) {}
      try { api.setVisible(`La${nm}`, false) } catch (e) {}
      try { api.setLabelVisible(`Ta${nm}`, false) } catch (e) {}
      try { api.setColor(`Ta${nm}`, 0, 0, 0) } catch (e) {}
      // 坐标图（稀疏）不需要白底遮罩：白底会把坐标轴切成两段（椭圆 A1/A2 实测）
      if (spec.labelBg !== false) {
        try { api.evalCommand(`SetBackgroundColor(Ta${nm},255,255,255)`); } catch (e) {}
      }
    }

    api.setAxesVisible(false, false)
    api.setGridVisible(false)
    api.setCoordSystem(view.xmin, view.xmax, view.ymin, view.ymax)
    api.setRepaintingActive(true)
    await new Promise((r) => setTimeout(r, 350))

    // 回读线型，确认虚线真的写进对象（不做 setXML 重建，避免样式被规范化覆盖）
    window.__dashProbe = dashedSegNames.map((nm) => {
      try { return { nm, style: api.getLineStyle(nm) } } catch (e) { return { nm, style: 'err' } }
    })
  }, { cmds, view, thickness, pointSize, axes, captions: spec.captions || {}, spec, dashedSegNames, placedLabels, auxiliaryPointNames })

  const dashProbe = await page.evaluate(() => window.__dashProbe || [])
  const badDash = dashProbe.filter((d) => Number(d.style) !== 1)
  if (badDash.length) warnings.push(`虚线未生效：${JSON.stringify(badDash)}`)

  const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
  const png = Buffer.from(b64, 'base64')
  if (!png.length) throw new Error('GGB 返回空图')

  // 背景纯白（GGB 偶发中性灰）
  let out = png
  try {
    const sharp = (await import('sharp')).default
    // ★ 自动裁白边（2026-12-03）：画布被 GGB 压窄后，两侧留白极多，
    //   不裁的话插到试卷里图很小、留白却占一大片。裁掉纯白外围再补 12px 呼吸边。
    let buf = await sharp(png).flatten({ background: '#ffffff' }).png().toBuffer()
    try {
      const trimmed = await sharp(buf).trim({ threshold: 8 }).toBuffer()
      const meta = await sharp(trimmed).metadata()
      // ★ 2026-12-04：固定 12px 呼吸边太窄，插进 A4 卷面后顶点字母贴着框线，
      //   视觉上像被裁掉。改为按图宽 6% 动态留白（下限 22px）。
      const pad = Math.max(22, Math.round((meta.width || 900) * 0.06))
      buf = await sharp(trimmed)
        .extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#ffffff' })
        .png({ compressionLevel: 8 }).toBuffer()
      warnings.push(`已裁白边：${meta.width}×${meta.height}（原画布 ${png.width || ''}）`)
    } catch (e) {
      warnings.push(`裁边跳过：${String(e?.message || e).slice(0, 60)}`)
      buf = await sharp(buf).png({ compressionLevel: 8 }).toBuffer()
    }
    out = buf
  } catch { /* 无 sharp 时原样返回 */ }

  return { png: out, view, warnings }
}
