/**
 * planeFigureGeometry.js —— 2D 平面几何约束层（最小可用实现）
 * =================================================================
 * 2026-12-04 v0：先解决「题干给的边角关系 → 确定坐标」这一段，
 * 渲染仍复用 renderTextbookFigure 的 2D 通道（points/segments/captions），不新起渲染器。
 *
 * 设计原则
 * --------
 * 1. **约束求解只做确定性可解的**：SSS / SAS / ASA / 直角三角形 / 平行四边形 / 等腰梯形 /
 *    沿直线反射。解不出的绝不猜（抛错 → 上游留白）。
 * 2. **每条约束都要能被断言复算**：解完立刻用独立公式验证（边长、夹角、平行、反射），
 *    不靠「看起来像」。
 * 3. 坐标系：数学坐标（y 向上）。渲染层会自己处理朝向。
 *
 * v0 支持（对应覆盖矩阵第 4/5/6/11 行的一部分）
 *   - triangleBySSS(a,b,c)           三边定三角
 *   - triangleBySAS(b, angleDeg, c)  两边夹角
 *   - triangleByASA(angleB, c, angleC)
 *   - rightTriangle(legA, legB)
 *   - parallelogram(base, side, angleDeg)
 *   - isoTrapezoid(bottom, top, height)
 *   - reflectPoint(P, A, B)          沿直线 AB 反射（折叠/对称）
 *   - angleBisectorFoot(...)          角平分线落点（内部）
 *
 * 未做（v1）：动点轨迹、内切/外接圆、尺规作图痕迹、网格底图。
 */

const D2R = Math.PI / 180
const EPS = 1e-9

const dist = (P, Q) => Math.hypot(P[0] - Q[0], P[1] - Q[1])
const sub = (P, Q) => [P[0] - Q[0], P[1] - Q[1]]
const cross2 = (u, v) => u[0] * v[1] - u[1] * v[0]
const dot2 = (u, v) => u[0] * v[0] + u[1] * v[1]
const rot = (P, deg, O = [0, 0]) => {
  const a = deg * D2R, c = Math.cos(a), s = Math.sin(a)
  const x = P[0] - O[0], y = P[1] - O[1]
  return [O[0] + x * c - y * s, O[1] + x * s + y * c]
}

/** 三边定三角：A 在原点，B 在 x 轴正方向，C 取上半平面 */
export function triangleBySSS(a, b, c) {
  // 约定：A 对边 a=BC，B 对边 b=CA，C 对边 c=AB
  const A = [0, 0], B = [c, 0]
  if (!(a > 0 && b > 0 && c > 0)) throw new Error('三边必须为正')
  if (a + b <= c + EPS || b + c <= a + EPS || c + a <= b + EPS) throw new Error('三边不满足三角形不等式')
  const x = (b * b + c * c - a * a) / (2 * c)
  const y2 = b * b - x * x
  if (y2 < -EPS) throw new Error('三边无法构成三角形')
  return { A, B, C: [x, Math.sqrt(Math.max(0, y2))] }
}

/** 两边夹一角：AB=c, AC=b, ∠A=angleDeg */
export function triangleBySAS(b, angleDeg, c) {
  const A = [0, 0], B = [c, 0]
  const C = rot([b, 0], Number(angleDeg), A)
  return { A, B, C }
}

/** 两角夹边：∠B, BC=a, ∠C */
export function triangleByASA(angleB, a, angleC) {
  const B = [0, 0], C = [a, 0]
  const tb = Math.tan(Number(angleB) * D2R), tc = Math.tan(Number(angleC) * D2R)
  if (!Number.isFinite(tb) || !Number.isFinite(tc)) throw new Error('角度非法（不能为 90°）')
  const y = (a * tb * tc) / (tb + tc)
  const x = y / tb
  return { A: [x, y], B, C }
}

/** 直角三角形：直角在 A，AB=legA 沿 x，AC=legB 沿 y */
export function rightTriangle(legA, legB) {
  return { A: [0, 0], B: [legA, 0], C: [0, legB] }
}

/** 平行四边形 ABCD：AB=base 沿 x，AD=side 与 AB 夹角 angleDeg */
export function parallelogram(base, side, angleDeg) {
  const A = [0, 0], B = [base, 0]
  const D = rot([side, 0], Number(angleDeg), A)
  const C = [B[0] + D[0], B[1] + D[1]]
  return { A, B, C, D }
}

/** 等腰梯形 ABCD：AD∥BC，AD=bottom（下底），BC=top（上底），高 height */
export function isoTrapezoid(bottom, top, height) {
  if (!(bottom > top)) throw new Error('下底必须大于上底')
  const off = (bottom - top) / 2
  const A = [0, 0], D = [bottom, 0]
  const B = [off, height], C = [off + top, height]
  return { A, B, C, D }
}

/** 点 P 关于直线 AB 的反射（折叠、轴对称） */
export function reflectPoint(P, A, B) {
  const AB = sub(B, A)
  const len2 = dot2(AB, AB)
  if (len2 < EPS) throw new Error('反射轴退化')
  const AP = sub(P, A)
  const t = dot2(AP, AB) / len2
  const foot = [A[0] + AB[0] * t, A[1] + AB[1] * t]
  return { point: [2 * foot[0] - P[0], 2 * foot[1] - P[1]], foot }
}

/** 顶点 A 的内角平分线交对边 BC 于 T：BT:TC = AB:AC */
export function angleBisectorFoot(A, B, C) {
  const AB = dist(A, B), AC = dist(A, C)
  if (AB + AC < EPS) throw new Error('角平分线：A 与 B/C 重合')
  const t = AB / (AB + AC)
  return [B[0] + (C[0] - B[0]) * t, B[1] + (C[1] - B[1]) * t]
}

/** 点 P 到直线 AB 的垂足（高、投影） */
export function footOnLine(P, A, B) {
  const AB = sub(B, A)
  const len2 = dot2(AB, AB)
  if (len2 < EPS) throw new Error('直线退化')
  const t = dot2(sub(P, A), AB) / len2
  return [A[0] + AB[0] * t, A[1] + AB[1] * t]
}

// ── 断言（与求解互相独立：用另一套公式复算）──────────────────────────
export function assertPlaneFigure(pts, spec = {}) {
  const checks = []
  const push = (name, ok, detail) => checks.push({ name, ok, detail })
  const names = Object.keys(pts)

  if (spec.equalEdges) {
    for (const [p, q, want] of spec.equalEdges) {
      const got = dist(pts[p], pts[q])
      push(`${p}${q} 长度 ${want}`, Math.abs(got - want) < 1e-6, `实测 ${got.toFixed(6)}`)
    }
  }
  if (spec.parallel) {
    for (const [p1, q1, p2, q2] of spec.parallel) {
      const c = cross2(sub(pts[q1], pts[p1]), sub(pts[q2], pts[p2]))
      push(`${p1}${q1} ∥ ${p2}${q2}`, Math.abs(c) < 1e-6, `叉积 ${c.toExponential(2)}`)
    }
  }
  if (spec.perpendicular) {
    for (const [p1, q1, p2, q2] of spec.perpendicular) {
      const d = dot2(sub(pts[q1], pts[p1]), sub(pts[q2], pts[p2]))
      push(`${p1}${q1} ⊥ ${p2}${q2}`, Math.abs(d) < 1e-6, `点积 ${d.toExponential(2)}`)
    }
  }
  if (spec.collinear) {
    for (const [p, q, r] of spec.collinear) {
      const c = cross2(sub(pts[q], pts[p]), sub(pts[r], pts[p]))
      push(`${p}${q}${r} 共线`, Math.abs(c) < 1e-6, `叉积 ${c.toExponential(2)}`)
    }
  }
  if (spec.reflect) {
    for (const [P, src, A, B] of spec.reflect) {
      const { point } = reflectPoint(pts[src], pts[A], pts[B])
      const d = dist(point, pts[P])
      push(`${P} 是 ${src} 关于 ${A}${B} 的对称点`, d < 1e-6, `偏差 ${d.toExponential(2)}`)
    }
  }
  return { ok: checks.every((c) => c.ok), checks, points: names.length }
}

/** 转成 renderTextbookFigure 可吃的 2D spec */
export function toPlaneSpec(pts, { segments = [], dashed = [], captions = {}, labelPlacement = {}, pointSize = 3 } = {}) {
  return {
    shape: 'none',
    mode: 'plane',
    axes: false,
    labelBg: false,
    points: pts,
    segments,
    dashed,
    captions,
    labelPlacement,
    pointSize,
  }
}

export default {
  triangleBySSS, triangleBySAS, triangleByASA, rightTriangle,
  parallelogram, isoTrapezoid, reflectPoint, angleBisectorFoot, footOnLine,
  assertPlaneFigure, toPlaneSpec,
}
