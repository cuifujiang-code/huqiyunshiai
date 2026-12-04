/**
 * geometryOcclusion.js —— 纯代码几何内核（零视觉模型）
 * =====================================================
 * 与绘图引擎同源：斜二测投影  P(x,y,z) → (x + 0.3536y, 0.3536y + z)
 *   - 投影基向量 u=(1, 0.3536, 0)、v=(0, 0.3536, 1)
 *   - 视线方向（指向观察者）eye = normalize(u × v) = (0.3536, -1, 0.3536)/‖·‖
 *
 * 用途：
 *   1. 虚实线：对每条棱采样，沿 eye 方向发射线，与「不含该棱的面」求交，
 *      被挡住 → 该棱应虚化。这是解析几何，不是猜。
 *   2. 2D 包围盒 / 压线：投影后做平面几何运算。
 *
 * 铁律：本文件不 import 任何视觉模型、不读网络、不依赖随机数。
 */

const S2 = Math.SQRT1_2
/** 斜二测 y 轴压缩系数（与 ggbTextbookFigure.oblique 完全一致） */
export const OBLIQUE_K = 0.5 * S2

export function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
export function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
export function mul(a, k) { return [a[0] * k, a[1] * k, a[2] * k] }
export function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
export function len(a) { return Math.hypot(a[0], a[1], a[2]) }
function unit(a) { const n = len(a) || 1; return [a[0] / n, a[1] / n, a[2] / n] }
export function lerp3(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] }

/** 视线方向（从物体指向观察者），由投影基向量叉乘得到，不手写常量 */
export const EYE = unit(cross([1, OBLIQUE_K, 0], [0, OBLIQUE_K, 1]))

/** 3D → 2D 斜二测投影 */
export function project2d(p) {
  const [x, y, z = 0] = p
  return [x + y * OBLIQUE_K, y * OBLIQUE_K + z]
}

/** 各几何体的封闭面（用于遮挡判定；顶点名与 SHAPE_TEMPLATES 一致） */
export const FACES = {
  cube: [
    ['A', 'B', 'C', 'D'], ['A1', 'B1', 'C1', 'D1'],
    ['A', 'B', 'B1', 'A1'], ['B', 'C', 'C1', 'B1'],
    ['C', 'D', 'D1', 'C1'], ['D', 'A', 'A1', 'D1'],
  ],
  cuboid: [
    ['A', 'B', 'C', 'D'], ['A1', 'B1', 'C1', 'D1'],
    ['A', 'B', 'B1', 'A1'], ['B', 'C', 'C1', 'B1'],
    ['C', 'D', 'D1', 'C1'], ['D', 'A', 'A1', 'D1'],
  ],
  prism4: [
    ['A', 'B', 'C', 'D'], ['A1', 'B1', 'C1', 'D1'],
    ['A', 'B', 'B1', 'A1'], ['B', 'C', 'C1', 'B1'],
    ['C', 'D', 'D1', 'C1'], ['D', 'A', 'A1', 'D1'],
  ],
  // 平行六面体：拓扑与四棱柱一致，但侧棱不垂直底面（剪切后遮挡会变）
  parallelepiped: [
    ['A', 'B', 'C', 'D'], ['A1', 'B1', 'C1', 'D1'],
    ['A', 'B', 'B1', 'A1'], ['B', 'C', 'C1', 'B1'],
    ['C', 'D', 'D1', 'C1'], ['D', 'A', 'A1', 'D1'],
  ],
  prism3: [
    ['A', 'B', 'C'], ['A1', 'B1', 'C1'],
    ['A', 'B', 'B1', 'A1'], ['B', 'C', 'C1', 'B1'], ['C', 'A', 'A1', 'C1'],
  ],
  pyramid4: [
    ['A', 'B', 'C', 'D'],
    ['P', 'A', 'B'], ['P', 'B', 'C'], ['P', 'C', 'D'], ['P', 'D', 'A'],
  ],
  pyramid3: [
    ['A', 'B', 'C'],
    ['P', 'A', 'B'], ['P', 'B', 'C'], ['P', 'C', 'A'],
  ],
  // 正方形+梯形垂直组合体：底面梯形 ABCD + 竖起的正方形 ADEF
  'square-trapezoid': [
    ['A', 'B', 'C', 'D'],
    ['A', 'D', 'E', 'F'],
  ],
  // 翻折梯形：底面 B-C-D-E（E 在 AD 上）+ 折起的面 A1-B-E
  'fold-trapezoid': [
    ['B', 'C', 'D', 'E'],
    ['A1', 'B', 'E'],
  ],
}

/** 棱的规范化键：AB 与 BA 视为同一条 */
export function edgeKey(a, b) { return [a, b].sort().join('|') }

/** Möller–Trumbore：射线 o+td 与三角形 (a,b,c) 求交，返回 t（无交 null） */
export function rayTriangle(o, d, a, b, c) {
  const e1 = sub(b, a)
  const e2 = sub(c, a)
  const h = cross(d, e2)
  const det = dot(e1, h)
  if (Math.abs(det) < 1e-12) return null
  const inv = 1 / det
  const s = sub(o, a)
  const u = dot(s, h) * inv
  if (u < -1e-9 || u > 1 + 1e-9) return null
  const q = cross(s, e1)
  const v = dot(q, d) * inv
  if (v < -1e-9 || u + v > 1 + 1e-9) return null
  return dot(e2, q) * inv
}

/**
 * 判定一组棱中哪些应被虚化。
 * @param {Record<string, number[]>} points 顶点坐标
 * @param {string[][]} edges 待判定棱 [[a,b],...]
 * @param {string[][]} faces 封闭面（顶点名数组，支持多边形，内部三角化）
 * @param {{samples?:number, ratio?:number}} opts
 * @returns {Set<string>} 应虚化的棱键集合
 */
export function occludedEdgeSet(points, edges, faces, opts = {}) {
  const samples = Math.max(3, Number(opts.samples) || 11)
  const ratio = Number(opts.ratio) || 0.55
  const out = new Set()
  for (const [a, b] of edges) {
    const A = points[a]
    const B = points[b]
    if (!A || !B) continue
    let blockedCount = 0
    for (let k = 0; k < samples; k++) {
      const t = (k + 0.5) / samples
      const Q = lerp3(A, B, t)
      let blocked = false
      for (const f of faces) {
        // 这条棱所在的面不构成自我遮挡
        if (f.includes(a) && f.includes(b)) continue
        for (let i = 1; i + 1 < f.length; i++) {
          const P0 = points[f[0]]
          const P1 = points[f[i]]
          const P2 = points[f[i + 1]]
          if (!P0 || !P1 || !P2) continue
          const hit = rayTriangle(Q, EYE, P0, P1, P2)
          if (hit !== null && hit > 1e-4) { blocked = true; break }
        }
        if (blocked) break
      }
      if (blocked) blockedCount++
    }
    if (blockedCount / samples >= ratio) out.add(edgeKey(a, b))
  }
  return out
}

/** 2D 包围盒 */
export function bbox2d(points2d) {
  const xs = points2d.map((p) => p[0])
  const ys = points2d.map((p) => p[1])
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY }
}

/** 点到线段距离（2D） */
export function pointSegmentDistance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const den = dx * dx + dy * dy
  if (den < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1])
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / den
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

/** 线段是否穿过轴对齐矩形 */
export function segmentIntersectsRect(a, b, rect) {
  const { minX, maxX, minY, maxY } = rect
  const inside = (p) => p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY
  if (inside(a) || inside(b)) return true
  // Liang–Barsky 裁剪
  let t0 = 0, t1 = 1
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-12) return q >= 0
    const r = q / p
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r }
    else { if (r < t0) return false; if (r < t1) t1 = r }
    return true
  }
  return clip(-dx, a[0] - minX) && clip(dx, maxX - a[0]) && clip(-dy, a[1] - minY) && clip(dy, maxY - a[1])
}

export default {
  OBLIQUE_K, EYE, FACES, project2d, edgeKey, rayTriangle,
  occludedEdgeSet, bbox2d, pointSegmentDistance, segmentIntersectsRect,
}
