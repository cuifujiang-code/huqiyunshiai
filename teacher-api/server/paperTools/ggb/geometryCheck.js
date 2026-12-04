/**
 * 几何一致性硬校验（节点 5 的第一道闸）
 *
 * 为什么必须有这一层：
 *   手绘教材图与重绘图不可能像素级重合，纯 SSIM/Chamfer 门禁会把「拓扑正确但比例略异」
 *   与「拓扑错误」判成同一档。真正能判定对错的只有几何关系本身：
 *   侧棱是否平行等长、底面是否共面、题目给的垂直/中点/等长是否成立。
 *
 * 校验对象：解析器声明的约束 + 基本体性质（共面、非退化、棱平行等长）
 * 输出：{ ok, errors[], warnings[], metrics{} } —— errors 直接回灌给节点 3 修正
 */
const EPS = 1e-6

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a) => Math.sqrt(dot(a, a))
const norm = (a) => { const L = len(a) || 1; return [a[0] / L, a[1] / L, a[2] / L] }
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]

/** 由若干点拟合平面法向量（用前三个不共线点，再对全部点做最小二乘校正） */
function planeNormal(points) {
  if (points.length < 3) return null
  const p0 = points[0]
  let n = null
  for (let i = 1; i < points.length - 1 && !n; i++) {
    const v1 = sub(points[i], p0)
    const v2 = sub(points[i + 1], p0)
    const c = cross(v1, v2)
    if (len(c) > 1e-9) n = norm(c)
  }
  return n
}

function planeDist(p, n, p0) { return Math.abs(dot(sub(p, p0), n)) }

function scaleOf(pts) {
  const arr = Object.values(pts)
  if (!arr.length) return 1
  let mn = [Infinity, Infinity, Infinity]; let mx = [-Infinity, -Infinity, -Infinity]
  for (const p of arr) {
    for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]) }
  }
  const d = len(sub(mx, mn))
  return d > 1e-9 ? d : 1
}

/**
 * @param {object} schema 解析器输出的几何 JSON
 * @param {Record<string,[number,number,number]>} pts 求解得到的 3D 坐标
 * @param {{pts2d?:Record<string,[number,number]>}} extra
 */
export function checkSolid(schema, pts, extra = {}) {
  const errors = []
  const warnings = []
  const metrics = {}
  const S = scaleOf(pts)
  const tol = S * 1e-3

  const need = schema?.vertices || Object.keys(pts)
  const missing = need.filter((n) => !pts[n])
  if (missing.length) {
    errors.push(`以下顶点未求解出坐标：${missing.join('、')}（命令依赖顺序错误或名称拼写不一致）`)
    return { ok: false, errors, warnings, metrics }
  }

  // ① 非退化：任意两顶点不得重合
  const names = Object.keys(pts)
  let minPair = Infinity
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const d = len(sub(pts[names[i]], pts[names[j]]))
      if (d < minPair) minPair = d
    }
  }
  metrics.min_vertex_distance = Number(minPair.toFixed(4))
  if (minPair < S * 1e-3) errors.push(`存在重合顶点（最近两点距离 ${minPair.toFixed(4)}，要素退化）`)

  // ② 底面共面
  const base = schema?.base || []
  if (base.length >= 3) {
    const bp = base.map((n) => pts[n]).filter(Boolean)
    const n0 = planeNormal(bp)
    if (n0) {
      const maxD = Math.max(...bp.map((p) => planeDist(p, n0, bp[0])))
      metrics.base_planarity = Number(maxD.toFixed(4))
      if (maxD > tol) errors.push(`底面 ${base.join('')} 不共面（最大偏差 ${maxD.toFixed(4)}），底面画错了`)
    }
  }

  // ③ 棱柱：侧棱平行且等长
  const top = schema?.top || []
  if (base.length >= 3 && top.length === base.length) {
    const vecs = base.map((b, i) => sub(pts[top[i]], pts[b]))
    const lens = vecs.map((v) => len(v))
    const avg = lens.reduce((a, b) => a + b, 0) / lens.length
    const spread = Math.max(...lens.map((l) => Math.abs(l - avg))) / (avg || 1)
    metrics.lateral_length_spread = Number(spread.toFixed(4))
    if (spread > 2e-3) {
      errors.push(`侧棱不等长（相对偏差 ${(spread * 100).toFixed(1)}%：${lens.map((l) => l.toFixed(3)).join(' / ')}），不是棱柱`)
    }
    for (let i = 1; i < vecs.length; i++) {
      const c = cross(norm(vecs[0]), norm(vecs[i]))
      if (len(c) > 3e-3) {
        errors.push(`侧棱 ${base[0]}${top[0]} 与 ${base[i]}${top[i]} 不平行（叉积模 ${len(c).toFixed(4)}），不是棱柱`)
      }
    }
    for (const v of vecs) if (len(v) < tol) errors.push('某条侧棱长度为 0')
  }

  // ④ 棱锥：顶点不在底面上
  if (schema?.apex && base.length >= 3) {
    const bp = base.map((n) => pts[n]).filter(Boolean)
    const n0 = planeNormal(bp)
    if (n0) {
      const h = planeDist(pts[schema.apex], n0, bp[0])
      metrics.apex_height = Number(h.toFixed(4))
      if (h < tol) errors.push(`棱锥顶点 ${schema.apex} 落在底面上，高度为 0`)
    }
  }

  // ⑤ 声明约束逐条核验
  for (const c of schema?.constraints || []) {
    const kind = c.kind || c.type
    try {
      if (kind === 'perp_line_plane') {
        const dz = norm(sub(pts[c.line[1]], pts[c.line[0]]))
        const pp = c.plane.map((n) => pts[n]).filter(Boolean)
        const n0 = planeNormal(pp)
        if (!n0) continue
        const s = Math.abs(dot(dz, n0))
        if (s < 0.997) errors.push(`声明的垂直不成立：${c.line.join('')} 与平面 ${c.plane.join('')} 夹角余弦 ${s.toFixed(3)}（应≈1）`)
      } else if (kind === 'perp_plane_plane') {
        const n1 = planeNormal((c.p1 || c.plane1).map((n) => pts[n]).filter(Boolean))
        const n2 = planeNormal((c.p2 || c.plane2).map((n) => pts[n]).filter(Boolean))
        if (!n1 || !n2) continue
        const s = Math.abs(dot(n1, n2))
        if (s > 0.03) errors.push(`声明的面面垂直不成立：两平面法向量夹角余弦 ${s.toFixed(3)}（应≈0）`)
      } else if (kind === 'parallel') {
        const v1 = norm(sub(pts[c.a[1]], pts[c.a[0]]))
        const v2 = norm(sub(pts[c.b[1]], pts[c.b[0]]))
        if (len(cross(v1, v2)) > 3e-3) errors.push(`声明的平行不成立：${c.a.join('')} 与 ${c.b.join('')}`)
      } else if (kind === 'equal') {
        const ls = c.items.map((it) => {
          if (Array.isArray(it)) return len(sub(pts[it[1]], pts[it[0]]))
          const m = String(it).match(/^([A-Za-z]+\d*)([A-Za-z]+\d*)$/)
          return m ? len(sub(pts[m[2]], pts[m[1]])) : NaN
        })
        if (ls.every(Number.isFinite)) {
          const avg = ls.reduce((a, b) => a + b, 0) / ls.length
          const bad = Math.max(...ls.map((l) => Math.abs(l - avg))) / (avg || 1)
          if (bad > 5e-3) errors.push(`声明的等长不成立：${c.items.join(' = ')}（实测 ${ls.map((l) => l.toFixed(3)).join(' / ')}）`)
        }
      } else if (kind === 'angle') {
        const v1 = sub(pts[c.to || c.from], pts[c.at])
        const v2 = sub(pts[c.other || c.to2], pts[c.at])
        const cos = dot(v1, v2) / ((len(v1) * len(v2)) || 1)
        const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI
        metrics[`angle_${c.at}`] = Number(deg.toFixed(2))
        if (c.deg != null && Math.abs(deg - Number(c.deg)) > 1.0) {
          errors.push(`声明的角度不成立：∠${c.at} 实测 ${deg.toFixed(1)}°，题目为 ${c.deg}°`)
        }
      } else if (kind === 'midpoint') {
        const expect = mid(pts[c.of[0]], pts[c.of[1]])
        const d = len(sub(pts[c.point], expect))
        if (d > tol) errors.push(`${c.point} 不是 ${c.of.join('')} 的中点（偏差 ${d.toFixed(4)}）`)
      }
    } catch (e) {
      warnings.push(`约束 ${kind} 校验跳过：${e.message}`)
    }
  }

  // ⑥ 投影后不得严重重叠（两个顶点在图上叠在一起，图就废了）
  if (extra.pts2d) {
    const p2 = Object.entries(extra.pts2d).filter(([, v]) => Array.isArray(v))
    let min2 = Infinity
    for (let i = 0; i < p2.length; i++) {
      for (let j = i + 1; j < p2.length; j++) {
        const d = Math.hypot(p2[i][1][0] - p2[j][1][0], p2[i][1][1] - p2[j][1][1])
        if (d < min2) min2 = d
      }
    }
    metrics.min_projected_distance = Number(min2.toFixed(4))
    const diag = Math.hypot(
      Math.max(...p2.map(([, v]) => v[0])) - Math.min(...p2.map(([, v]) => v[0])),
      Math.max(...p2.map(([, v]) => v[1])) - Math.min(...p2.map(([, v]) => v[1])),
    )
    if (diag > 0 && min2 < diag * 0.02) {
      warnings.push(`投影后有两个顶点几乎重合（间距 ${min2.toFixed(3)}，图宽 ${diag.toFixed(2)}），建议调整视向或深度分配`)
    }
  }

  return { ok: errors.length === 0, errors, warnings, metrics }
}

/** 拓扑自检：解析结果的边集是否自洽（不依赖坐标） */
export function checkTopology(schema) {
  const errors = []
  const warnings = []
  const vset = new Set(schema?.vertices || [])
  const solid = schema?.edges_visible || []
  const hidden = schema?.edges_hidden || []
  const key = (a, b) => [a, b].sort().join('|')
  const seen = new Map()
  for (const [tag, list] of [['实线', solid], ['虚线', hidden]]) {
    for (const e of list) {
      if (!Array.isArray(e) || e.length < 2) { errors.push(`${tag}边格式非法：${JSON.stringify(e)}`); continue }
      if (!vset.has(e[0]) || !vset.has(e[1])) errors.push(`${tag}边 ${e.join('')} 引用了未声明的顶点`)
      if (e[0] === e[1]) errors.push(`${tag}边 ${e[0]}${e[1]} 是自环`)
      const k = key(e[0], e[1])
      if (seen.has(k)) errors.push(`边 ${e.join('')} 同时被声明为${seen.get(k)}和${tag}`)
      else seen.set(k, tag)
    }
  }
  const expected = { prism3: 9, prism4: 12, pyramid3: 6, pyramid4: 8, cube: 12, cuboid: 12 }
  const kind = schema?.solid_kind
  const auxCount = Array.isArray(schema?.auxiliary) ? schema.auxiliary.length : 0
  if (expected[kind]) {
    const declared = solid.length + hidden.length
    if (declared < expected[kind]) {
      // 少棱 = 几何体残缺，必须报错
      errors.push(`${kind} 应有 ${expected[kind]} 条棱，实际只声明 ${declared} 条`)
    } else if (declared > expected[kind] && auxCount === 0) {
      // 多棱：没在 auxiliary 里声明辅助线，多半是对角线/中线被塞进棱集。
      // 这属于 schema 语义不干净，但几何体本身可能正确 → 降级为 warning，不阻断出图，
      // 否则「四棱锥 + 两条对角线」这种完全正常的题会被误杀（第16题就是）。
      warnings.push(`${kind} 棱数 ${declared} 多于标准 ${expected[kind]} 条，多出的线宜按 auxiliary 声明`)
    }
  }
  return { ok: errors.length === 0, errors, warnings }
}
