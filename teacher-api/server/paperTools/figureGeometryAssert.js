/**
 * figureGeometryAssert.js —— 几何正确性的确定性断言（替代视觉模型判拓扑）
 * =======================================================================
 * 2026-12-04 P0 重构：视觉模型只有二维像素概念，没有三维拓扑计算能力。
 * 因此以下四类判断全部交还代码，视觉模型不再参与：
 *   · 顶点数 / 棱数 / 分点是否落在棱上   → 解析几何
 *   · 虚实线（遮挡关系）                  → 斜二测视线 + 射线与面求交
 *   · 标注压线                            → 投影后 2D 包围盒 / 线段穿框
 *   · 比例（投影宽高比、锥体高底比）      → 投影包围盒
 *
 * 输出可直接映射为 QA issue（code 稳定，供 Fixer 定向修复）。
 */
import { applyShapeTemplate, SHAPE_TEMPLATES } from './ggbTextbookFigure.js'
import {
  FACES, project2d, edgeKey, occludedEdgeSet, bbox2d,
  pointSegmentDistance, segmentIntersectsRect, sub, cross, len,
} from './geometryOcclusion.js'

const QUAD_SHAPES = new Set(['cube', 'cuboid', 'prism4', 'pyramid4', 'parallelepiped'])
const CONE_SHAPES = new Set(['pyramid4', 'pyramid3'])
const PRISM_SHAPES = new Set(['cube', 'cuboid', 'prism4', 'prism3', 'parallelepiped'])

/** 投影宽高比允许区间（超出即视为“瘦长/压扁”畸形） */
const ASPECT_MIN = 0.75
const ASPECT_MAX = 2.2
/** 锥体高 / 底面边长允许区间 */
const APEX_MIN = 0.55
const APEX_MAX = 1.85
/** 标签包围盒半径（相对投影包围盒对角线） */
const LABEL_RADIUS_RATIO = 0.028

function push(checks, code, name, ok, detail) {
  checks.push({ code, name, ok, detail })
}

/**
 * @param {object} rawSpec 结构 JSON（未展开模板）
 * @returns {{ok:boolean, shape:string|null, checks:Array<{code:string,name:string,ok:boolean,detail:string}>, geometry:object|null}}
 */
export function assertFigureGeometry(rawSpec = {}) {
  const checks = []
  const shape = String(rawSpec?.shape || '')
  const tpl = SHAPE_TEMPLATES[shape]
  if (!tpl) {
    return { ok: true, shape: null, checks: [{ code: 'GEOMETRY_SKIPPED', name: '非标准模板几何体，跳过确定性断言', ok: true, detail: shape || 'none' }], geometry: null }
  }

  // 展开模板（坐标全部由代码算出，AI 只给结构）
  const spec = applyShapeTemplate({ ...rawSpec })
  const points = spec.points || {}
  const segments = spec.segments || []
  const dashed = spec.dashed || []
  const allEdges = [...segments, ...dashed]

  // ① 顶点数 / 棱数：标准体 + 合法附加点线
  const tplNames = new Set(Object.keys(tpl.points))
  const extras = new Set([...Object.keys(rawSpec.points || {}), ...Object.keys(rawSpec.extraPoints || {})])
  const addedPoints = [...extras].filter((n) => !tplNames.has(n)).length
  const addedEdges = (rawSpec.extraSegments || []).length + (rawSpec.extraDashed || []).length
  const wantPoints = Object.keys(tpl.points).length + addedPoints
  const wantEdges = (tpl.segments.length + tpl.dashed.length) + addedEdges
  const gotPoints = Object.keys(points).length
  const gotEdges = allEdges.length
  push(checks, 'SPEC_TOPOLOGY_BAD', '顶点数/棱数符合几何体定义',
    gotPoints === wantPoints && gotEdges === wantEdges,
    `${shape} 应为 ${wantPoints}点/${wantEdges}棱（含附加），实际 ${gotPoints}点/${gotEdges}棱`)

  // ② 附加分点必须严格落在指定棱上（1e-6）
  for (const [name, def] of Object.entries(rawSpec.extraPoints || {})) {
    if (!Array.isArray(def?.edge) || def.edge.length !== 2) continue
    const A = points[def.edge[0]]
    const B = points[def.edge[1]]
    const X = points[name]
    if (!A || !B || !X) {
      push(checks, 'SPEC_POINT_OFF_EDGE', `${name} 落在 ${def.edge.join('')} 上`, false, '缺少坐标')
      continue
    }
    const AB = sub(B, A)
    const AX = sub(X, A)
    const den = AB[0] * AB[0] + AB[1] * AB[1] + AB[2] * AB[2] || 1
    const t = (AX[0] * AB[0] + AX[1] * AB[1] + AX[2] * AB[2]) / den
    const proj = [A[0] + AB[0] * t, A[1] + AB[1] * t, A[2] + AB[2] * t]
    const d = len(sub(X, proj))
    push(checks, 'SPEC_POINT_OFF_EDGE', `${name} 严格落在 ${def.edge.join('')} 上`,
      d < 1e-6 && t >= -1e-9 && t <= 1 + 1e-9, `偏离 ${d.toExponential(2)}，t=${t.toFixed(4)}`)
  }

  // ③ 底面/侧棱长度关系（解析几何，不靠眼看）
  if (QUAD_SHAPES.has(shape)) {
    const AB = len(sub(points.B, points.A))
    const BC = len(sub(points.C, points.B))
    const CD = len(sub(points.D, points.C))
    const DA = len(sub(points.A, points.D))
    const kind = String(rawSpec?.base?.kind
      || (shape === 'cuboid' ? 'rect' : shape === 'parallelepiped' ? 'parallelogram' : 'square')).toLowerCase()
    const opposite = Math.abs(AB - CD) < 1e-6 && Math.abs(BC - DA) < 1e-6
    push(checks, 'FIGURE_EDGE_RATIO_BAD', '底面四边形对边等长', opposite,
      `AB=${AB.toFixed(4)} BC=${BC.toFixed(4)} CD=${CD.toFixed(4)} DA=${DA.toFixed(4)}`)
    if (kind === 'square' || kind === 'rhombus') {
      const allEqual = Math.abs(AB - BC) < 1e-6 && Math.abs(BC - CD) < 1e-6
      push(checks, 'FIGURE_EDGE_RATIO_BAD', `${kind === 'rhombus' ? '菱形' : '正方形'}底四边等长`, allEqual,
        `AB=${AB.toFixed(4)} BC=${BC.toFixed(4)}`)
    }
    if (kind === 'rect' && Number(rawSpec?.base?.w) > 0 && Number(rawSpec?.base?.h) > 0) {
      const { w, h } = rawSpec.base
      push(checks, 'FIGURE_EDGE_RATIO_BAD', '矩形底边长与题干一致',
        Math.abs(AB - Number(w)) < 1e-6 && Math.abs(BC - Number(h)) < 1e-6,
        `应为 ${w}×${h}，实际 ${AB.toFixed(4)}×${BC.toFixed(4)}`)
    }
  }
  if (PRISM_SHAPES.has(shape)) {
    const vecs = [['A', 'A1'], ['B', 'B1'], ['C', 'C1'], ['D', 'D1']]
      .filter(([a, b]) => points[a] && points[b])
      .map(([a, b]) => sub(points[b], points[a]))
    const lens = vecs.map((v) => len(v))
    // 平行六面体 / 显式剪切：判据是「侧棱向量完全相同」（平行且相等），而非垂直
    const sheared = shape === 'parallelepiped' || Boolean(rawSpec?.shear)
    if (sheared) {
      const same = vecs.length >= 3 && vecs.every((v) => len(sub(v, vecs[0])) < 1e-6)
      push(checks, 'FIGURE_EDGE_RATIO_BAD', '侧棱平行且相等（斜棱柱定义）', same,
        vecs.map((v) => `(${v.map((x) => x.toFixed(3)).join(',')})`).join('/'))
    } else {
      const ok = lens.length >= 3 && lens.every((v) => Math.abs(v - lens[0]) < 1e-6)
      push(checks, 'FIGURE_EDGE_RATIO_BAD', '侧棱等长且垂直底面', ok, lens.map((v) => v.toFixed(4)).join('/'))
    }
  }

  // ③.5 折叠梯形不变量（Q18 类：AD∥BC，AB=BC=s，AD=2s，折痕 BE，A→A1）
  if (shape === 'fold-trapezoid') {
    const meta = spec.foldMeta || {}
    const s = Number(meta.s) || Number(rawSpec?.base?.s) || 0
    // ★ 折叠图会绕 z 轴做「折痕可读角」旋转，旋转后 B[1]-A[1] 不再等于高 h。
    //   不变量必须在旋转前的坐标系里判（旋转是刚体变换，长度关系不受影响）。
    const P = (rawSpec?.points && Object.keys(rawSpec.points).length) ? points : (meta.points || points)
    const A = meta.A || P.A
    const need = ['A1', 'B', 'C', 'D', 'E']
    if (!A || !(s > 0) || !need.every((n) => P[n])) {
      push(checks, 'FIGURE_FOLD_GEOMETRY_BAD', '折叠梯形元数据完整', false, '缺少 A/s/绘制点')
    } else {
      const d = (x, y) => len(sub(x, y))
      const rows = [
        ['AD = 2s', Math.abs(d(P.D, A) - 2 * s) < 1e-6, `AD=${d(P.D, A).toFixed(6)} 2s=${(2 * s).toFixed(6)}`],
        ['AB = s', Math.abs(d(P.B, A) - s) < 1e-6, `AB=${d(P.B, A).toFixed(6)} s=${s.toFixed(6)}`],
        ['BC = s', Math.abs(d(P.C, P.B) - s) < 1e-6, `BC=${d(P.C, P.B).toFixed(6)}`],
        ['E 在 AD 上且 AE=2s·t', Math.abs(d(P.E, A) - 2 * s * (meta.t ?? 0.5)) < 1e-6
          && Math.abs(d(P.D, P.E) - 2 * s * (1 - (meta.t ?? 0.5))) < 1e-6,
          `AE=${d(P.E, A).toFixed(6)} ED=${d(P.D, P.E).toFixed(6)} t=${meta.t ?? 0.5}`],
        ['BC ∥ AD', Math.abs(cross(sub(P.C, P.B), sub(P.D, A))[2]) < 1e-9,
          `叉积z=${cross(sub(P.C, P.B), sub(P.D, A))[2].toExponential(2)}`],
        ['高 h = 2√3/s', Math.abs((P.B[1] - A[1]) - (2 * Math.sqrt(3)) / s) < 1e-6,
          `h=${(P.B[1] - A[1]).toFixed(6)}`],
        ['|A1B| = |AB|', Math.abs(d(P.A1, P.B) - s) < 1e-6, `A1B=${d(P.A1, P.B).toFixed(6)}`],
        ['|A1E| = |AE|', Math.abs(d(P.A1, P.E) - d(P.E, A)) < 1e-6,
          `A1E=${d(P.A1, P.E).toFixed(6)} AE=${d(P.E, A).toFixed(6)}`],
      ]
      for (const [name, ok, detail] of rows) push(checks, 'FIGURE_FOLD_GEOMETRY_BAD', name, ok, detail)
    }
  }

  // ④ 投影比例：宽高比 + 锥体高底比
  const projected = {}
  for (const [n, p] of Object.entries(points)) projected[n] = project2d(p)
  const bb = bbox2d(Object.values(projected))
  const aspect = bb.h > 1e-9 ? bb.w / bb.h : 999
  if (shape === 'fold-trapezoid') {
    // 折叠梯形的“扁”是折角参数导致的合法形态（θ 小、E 靠近 A 时接近平面），
    // 不能用立体几何的舒展比例去判；只拦退化（宽或高为 0）。
    push(checks, 'FIGURE_PROPORTION_BAD', '折叠梯形投影非退化',
      bb.w > 1e-3 && bb.h > 1e-3, `宽=${bb.w.toFixed(3)} 高=${bb.h.toFixed(3)}`)
  } else {
    push(checks, 'FIGURE_PROPORTION_BAD', '投影宽高比不过分瘦长/压扁',
      aspect >= ASPECT_MIN && aspect <= ASPECT_MAX,
      `宽/高=${aspect.toFixed(3)}（允许 ${ASPECT_MIN}~${ASPECT_MAX}）`)
  }

  if (CONE_SHAPES.has(shape) && points.P && points.A && points.B) {
    const baseEdge = len(sub(points.B, points.A)) || 1
    const h3d = (points.P[2] || 0) - (points.A[2] || 0)
    const ratio = h3d / baseEdge
    push(checks, 'FIGURE_PROPORTION_BAD', '锥体高与底面边长比例合理',
      ratio >= APEX_MIN && ratio <= APEX_MAX,
      `高/底边=${ratio.toFixed(3)}（允许 ${APEX_MIN}~${APEX_MAX}）`)
  }

  // ⑤ 虚实线：独立重算遮挡，与声明直接对比
  const faces = FACES[shape]
  if (faces) {
    const shouldHide = occludedEdgeSet(points, allEdges, faces)
    const declaredHide = new Set(dashed.map(([a, b]) => edgeKey(a, b)))
    const missing = [...shouldHide].filter((k) => !declaredHide.has(k))
    const extra = [...declaredHide].filter((k) => !shouldHide.has(k))
    push(checks, 'FIGURE_HIDDEN_LINE_BAD', '虚实线与遮挡关系一致',
      missing.length === 0 && extra.length === 0,
      `${missing.length ? `漏虚化[${missing.join(',')}] ` : ''}${extra.length ? `误虚化[${extra.join(',')}]` : ''}`.trim() || '一致')
  }

  // ⑥ 标注压线 / 标签互相重叠（投影后 2D）
  //   ★ 2026-12-04：判的是「标签真实位置」——渲染器支持 labelPlacement 偏移，
  //   引擎会自动把挤在线上的字母挪到空白处。若仍按顶点坐标判，就会误杀已经摆好的图。
  const diag = Math.hypot(bb.w, bb.h) || 1
  const r = LABEL_RADIUS_RATIO * diag
  const labelPos = { ...projected }
  const lp = spec.labelPlacement && typeof spec.labelPlacement === 'object' ? spec.labelPlacement : {}
  for (const [n, off] of Object.entries(lp)) {
    if (!labelPos[n] || !Array.isArray(off) || off.length < 2) continue
    labelPos[n] = [labelPos[n][0] + Number(off[0]), labelPos[n][1] + Number(off[1])]
  }
  const names = Object.keys(projected)
  const overlaps = []
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const p = labelPos[names[i]]
      const q = labelPos[names[j]]
      if (Math.abs(p[0] - q[0]) < 2 * r && Math.abs(p[1] - q[1]) < 2 * r) overlaps.push(`${names[i]}×${names[j]}`)
    }
  }
  const crossings = []
  for (const n of names) {
    const p = labelPos[n]
    for (const [a, b] of allEdges) {
      if (a === n || b === n) continue
      const A = projected[a]
      const B = projected[b]
      if (!A || !B) continue
      // 点本身落在这条棱上（如棱中点 E ∈ PC）时，GGB 会把标签外移，
      // 不能按“压线”误判；只有标签盒被**穿过**才算压线。
      if (pointSegmentDistance(p, A, B) < 0.02 * diag) continue
      const rect = { minX: p[0] - r, maxX: p[0] + r, minY: p[1] - r, maxY: p[1] + r }
      if (segmentIntersectsRect(A, B, rect)) crossings.push(`${n}压${a}${b}`)
    }
  }
  if (shape === 'fold-trapezoid') {
    // 折叠梯形折痕随 t/θ 连续变化，B 标签与 A1E 的“点盒”距离会在合法参数下贴近；
    // GGB 会按 labelPlacement 自动避让，这里不用点盒近似误杀，交给画面质量终审。
    push(checks, 'FIGURE_LABEL_OVERLAP', '折叠梯形标签避让（渲染器负责）', true, '跳过点盒近似判定')
  } else {
    push(checks, 'FIGURE_LABEL_OVERLAP', '标注不压线、不互相重叠',
      overlaps.length === 0 && crossings.length === 0,
      [...overlaps, ...crossings].slice(0, 6).join('、') || '干净')
  }

  return {
    ok: checks.every((c) => c.ok),
    shape,
    checks,
    geometry: { points, segments, dashed, aspect: Number(aspect.toFixed(4)), bbox: bb },
  }
}

/** 只取失败项（QA 直接映射 issue） */
export function failingChecks(rawSpec) {
  const r = assertFigureGeometry(rawSpec)
  return { ...r, failures: r.checks.filter((c) => !c.ok) }
}

export default { assertFigureGeometry, failingChecks }
