/**
 * geometryScenes.js —— 两道专家级立体几何题的"数学家式"场景定义
 * ------------------------------------------------------------------
 * 铁律：这里没有任何模板坐标。所有顶点都由题干条件严格算出：
 *
 * 例3：三棱锥 A-BCD，AC⊥AB、BD⊥AB、AC=BD=10、AB=3
 *   A(0,0,0) B(3,0,0) C(0,10,0) D(3,10cosθ,10sinθ)
 *   → AB 沿 x 轴，AC 沿 y 轴（自动满足 AC⊥AB），BD 在 yz 面内（自动满足 BD⊥AB），
 *     θ 即二面角 A-AB-D 的平面角，D 由 θ 唯一确定。滑块直接驱动 θ。
 *
 * 例2：正六棱锥 P-ABCDEF，底面棱长 1（外接圆半径 1），侧棱 2 → 高 h=√3
 *   A(1,0,0) B(1/2,√3/2,0) C(-1/2,√3/2,0) D(-1,0,0) E(-1/2,-√3/2,0) F(1/2,-√3/2,0) P(0,0,√3)
 *   D₁ = PD 中点；截面与六条侧棱交于 A,B₁,C₁,D₁,E₁,F₁，比例由平面条件反解：
 *     PB₁/PB = t，PC₁/PC = 2t/(2+t)，PD₁/PD = 1/2，PE₁/PE = t/(3t-1)，PF₁/PF = 2t/(5t-2)
 */

const SQ3 = Math.sqrt(3)

// ───────────────────────── 例3 · 三棱锥 A-BCD ─────────────────────────
export function sceneACBD(thetaDeg = 90) {
  const th = (thetaDeg * Math.PI) / 180
  const A = [0, 0, 0]
  const B = [3, 0, 0]
  const C = [0, 10, 0]
  const D = [3, 10 * Math.cos(th), 10 * Math.sin(th)]
  const pts = { A, B, C, D }
  return {
    spec: {
      points: [
        { name: 'A', at: A, lplace: [-0.75, -0.7] },
        { name: 'B', at: B, lplace: [0.65, -0.55] },
        { name: 'C', at: C, lplace: [-0.85, 0.15] },
        { name: 'D', at: D, lplace: [0.35, 0.6] },
      ],
      segments: [
        { a: 'A', b: 'B', style: 'auto', thickness: 5 },
        { a: 'A', b: 'C', style: 'auto', thickness: 5 },
        { a: 'B', b: 'C', style: 'auto', thickness: 4 },
        { a: 'A', b: 'D', style: 'auto', thickness: 4 },
        { a: 'B', b: 'D', style: 'auto', thickness: 5 },
        { a: 'C', b: 'D', style: 'auto', thickness: 4 },
      ],
      // 直角标记：∠CAB 与 ∠ABD（几何画法，出版级）
      rightAngles: [
        { at: 'A', from: 'C', to: 'B', size: 0.42 },
        { at: 'B', from: 'A', to: 'D', size: 0.42 },
      ],
      topology: [
        { point: 'B', on: ['A', 'B'] },
        { point: 'D', on: ['B', 'D'] },
      ],
      occluders: [['A', 'B', 'C'], ['A', 'B', 'D'], ['B', 'C', 'D'], ['A', 'C', 'D']],
      dashAuto: true,
    },
    pts,
    camera: { xAngle: 26, zAngle: -100, scale: 40 },
  }
}

/** 例3 动态模型：θ 滑块驱动 D = Rotate((3,10,0), θ, Line(A,B)) */
export function sceneACBDDynamic(defaultTheta = 90) {
  return {
    spec: {
      points: [
        { name: 'A', at: [0, 0, 0] },
        { name: 'B', at: [3, 0, 0] },
        { name: 'C', at: [0, 10, 0] },
        { name: 'D0', at: [3, 10, 0], showLabel: false, size: 2 },
      ],
      raw: [
        'ABaxis=Line(A,B)',
        {
          cmd: 'D=Rotate(D0,th,ABaxis)',
          style: [
            { op: 'fixed', n: 'D', v: true },
            { op: 'pointsize', n: 'D', v: 5 },
            { op: 'pointstyle', n: 'D', v: 0 },
            { op: 'color', n: 'D', c: [31, 78, 121] },
            { op: 'label', n: 'D', v: true, caption: 'D' },
          ],
        },
      ],
      rightAngles: [
        { at: 'A', from: 'C', to: 'B', size: 0.42 },
        { at: 'B', from: 'A', to: 'D', size: 0.42 },
      ],
      segments: [
        { a: 'A', b: 'B', style: 'solid', thickness: 5 },
        { a: 'A', b: 'C', style: 'solid', thickness: 5 },
        { a: 'B', b: 'C', style: 'solid', thickness: 4 },
        { a: 'A', b: 'D', style: 'solid', thickness: 4 },
        { a: 'B', b: 'D', style: 'solid', thickness: 5 },
        { a: 'C', b: 'D', style: 'solid', thickness: 4 },
      ],
      sliders: [{ name: 'th', min: 30, max: 150, step: 1, default: defaultTheta, caption: 'θ (°)' }],
      dashAuto: false,
    },
    camera: { xAngle: 26, zAngle: -100, scale: 40 },
  }
}

// ───────────────────────── 例2 · 正六棱锥 P-ABCDEF ─────────────────────────
export function hexPyramidPoints() {
  const base = {
    A: [1, 0, 0],
    B: [1 / 2, SQ3 / 2, 0],
    C: [-1 / 2, SQ3 / 2, 0],
    D: [-1, 0, 0],
    E: [-1 / 2, -SQ3 / 2, 0],
    F: [1 / 2, -SQ3 / 2, 0],
    P: [0, 0, SQ3],
  }
  base.D1 = [(base.D[0] + base.P[0]) / 2, (base.D[1] + base.P[1]) / 2, (base.D[2] + base.P[2]) / 2]
  return base
}

/** 截面比例：由"平面过 A、D₁"反解，t = PB₁/PB */
export function sectionRatios(t) {
  return {
    B: t,
    C: (2 * t) / (2 + t),
    D: 0.5,
    E: t / (3 * t - 1),
    F: (2 * t) / (5 * t - 2),
  }
}

const lerp = (P, V, s) => [P[0] + s * (V[0] - P[0]), P[1] + s * (V[1] - P[1]), P[2] + s * (V[2] - P[2])]

/**
 * 例2 静态图：六棱锥 + 六边形截面 A B₁C₁D₁E₁F₁（t 由调用方给定）
 * @param {number} t PB₁/PB
 * @param {{withSection?:boolean, withAxes?:boolean}} opts
 */
export function sceneHexPyramid(t = 0.8, opts = {}) {
  const base = hexPyramidPoints()
  const r = sectionRatios(t)
  const on = (name, s) => lerp(base.P, base[name], s)
  const pts = { ...base, B1: on('B', r.B), C1: on('C', r.C), E1: on('E', r.E), F1: on('F', r.F) }

  const points = [
    { name: 'P', at: base.P, lplace: [0.0, 0.85] },
    { name: 'A', at: base.A, lplace: [-0.85, -0.55] },
    { name: 'B', at: base.B, lplace: [0.1, -0.95] },
    { name: 'C', at: base.C, lplace: [0.95, -0.35] },
    { name: 'D', at: base.D, lplace: [0.95, 0.45] },
    { name: 'E', at: base.E, lplace: [-0.55, -0.75] },
    { name: 'F', at: base.F, lplace: [-0.95, -0.75] },
    { name: 'D1', at: base.D1, caption: "D₁", lplace: [0.85, 0.2] },
  ]
  if (opts.withSection !== false) {
    points.push(
      { name: 'B1', at: pts.B1, caption: 'B₁', color: '#b45309', lplace: [0.85, -0.35], size: 7 },
      { name: 'C1', at: pts.C1, caption: 'C₁', color: '#b45309', lplace: [0.8, 0.4], size: 7 },
      { name: 'E1', at: pts.E1, caption: 'E₁', color: '#c2410c', lplace: [-0.75, -0.1] },
      { name: 'F1', at: pts.F1, caption: 'F₁', color: '#b45309', lplace: [-0.45, 0.45], size: 7 },
    )
  }

  const EC = '#333333'
  const segments = [
    // 底面六条边（后方自动虚线）
    { a: 'A', b: 'B', style: 'auto', thickness: 4, color: EC },
    { a: 'B', b: 'C', style: 'auto', thickness: 4, color: EC },
    { a: 'C', b: 'D', style: 'auto', thickness: 4, color: EC },
    { a: 'D', b: 'E', style: 'auto', thickness: 4, color: EC },
    { a: 'E', b: 'F', style: 'auto', thickness: 4, color: EC },
    { a: 'F', b: 'A', style: 'auto', thickness: 4, color: EC },
    // 六条侧棱
    { a: 'P', b: 'A', style: 'auto', thickness: 4, color: EC },
    { a: 'P', b: 'B', style: 'auto', thickness: 4, color: EC },
    { a: 'P', b: 'C', style: 'auto', thickness: 4, color: EC },
    { a: 'P', b: 'D', style: 'auto', thickness: 4, color: EC },
    { a: 'P', b: 'E', style: 'auto', thickness: 4, color: EC },
    { a: 'P', b: 'F', style: 'auto', thickness: 4, color: EC },
  ]

  // 截面：用六条实线段贴合真实棱，不画 Polygon——Polygon 的粗描边会盖住原棱，
  // 视觉上会被误判为"截面顶点离开了棱"。线段端点严格等于六个交点，绝不偏移。
  const polygons = []
  const SC = '#b45309'
  if (opts.withSection !== false) {
    const ring = [['A', 'B1'], ['B1', 'C1'], ['C1', 'D1'], ['D1', 'E1'], ['E1', 'F1'], ['F1', 'A']]
    for (const [u, v] of ring) segments.push({ a: u, b: v, style: 'solid', thickness: 6, color: SC })
  }

  return {
    spec: {
      points,
      segments,
      polygons,
      topology: [
        { point: 'B1', on: ['P', 'B'] },
        { point: 'C1', on: ['P', 'C'] },
        { point: 'D1', on: ['P', 'D'] },
        { point: 'E1', on: ['P', 'E'] },
        { point: 'F1', on: ['P', 'F'] },
      ],
      expectVertexCount: opts.withSection === false ? 8 : 12,
      expectEdgeCount: 12,
      occluders: [['A', 'B', 'C'], ['A', 'C', 'D'], ['A', 'D', 'E'], ['A', 'E', 'F'],
        ['A', 'F', 'P'], ['A', 'B', 'P'], ['B', 'C', 'P'], ['C', 'D', 'P'], ['D', 'E', 'P'], ['E', 'F', 'P'],
        ['A', 'B', 'C', 'D', 'E', 'F']],
      axes: opts.withAxes ? { origin: 'O', length: 1.9 } : null,
      raw: opts.withAxes ? ['O=(0,0,0)'] : [],
      dashAuto: true,
    },
    points: opts.withAxes ? [
      ...points.filter((p) => p.name !== 'O'),
      { name: 'O', at: [0, 0, 0], caption: 'O', color: '#6b7280', size: 3 },
    ] : points,
    pts,
    camera: { xAngle: 42, zAngle: 48, scale: 240 },
  }
}

/** 例2 动态模型：滑块 t 驱动 + 实时虚线 + 约束构造辅助线 */
export function sceneHexPyramidDynamic(defaultT = 0.8) {
  const base = hexPyramidPoints()
  const EC = '#333333'
  const edges = [
    ['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'E'], ['E', 'F'], ['F', 'A'],
    ['P', 'A'], ['P', 'B'], ['P', 'C'], ['P', 'D'], ['P', 'E'], ['P', 'F'],
  ]
  return {
    spec: {
      points: [
        { name: 'P', at: base.P, lplace: [0, 0.9] },
        { name: 'A', at: base.A, lplace: [-0.85, -0.55] },
        { name: 'B', at: base.B, lplace: [0.1, -0.95] },
        { name: 'C', at: base.C, lplace: [0.95, -0.35] },
        { name: 'D', at: base.D, lplace: [0.95, 0.45] },
        { name: 'E', at: base.E, lplace: [-0.55, -0.75] },
        { name: 'F', at: base.F, lplace: [-0.95, -0.75] },
      ],
      raw: [
        // ── 约束构造（不写死坐标，图形一动全程跟随）──
        'D1=Midpoint(P,D)',                          // 中点：命令构造
        { cmd: 'baseplane=Plane(A,B,C)', style: [{ op: 'visible', n: 'baseplane', v: false }] },
        { cmd: 'auxLine=PerpendicularLine(P,baseplane)', style: [{ op: 'visible', n: 'auxLine', v: false }] },
        { cmd: 'auxFoot=Intersect(auxLine,baseplane)', style: [{ op: 'visible', n: 'auxFoot', v: false }] },
        // 高线：约束构造（过 P 垂直底面），红色虚线，跟随顶点
        { cmd: 'auxH=Segment(P,auxFoot)', style: [
          { op: 'color', n: 'auxH', c: [255, 0, 0] },
          { op: 'thickness', n: 'auxH', v: 3 },
          { op: 'linestyle', n: 'auxH', v: 1 },
          { op: 'label', n: 'auxH', v: false },
        ] },
        'B1=P+t*(B-P)',                              // 参数点：显式乘号，滑块驱动
        'C1=P+(2t/(2+t))*(C-P)',
        'E1=P+(t/(3t-1))*(E-P)',
        'F1=P+(2t/(5t-2))*(F-P)',
      ],
      segments: [
        ...edges.map(([u, v]) => ({ a: u, b: v, style: 'auto', thickness: 3, color: EC })),
      ],
      polygons: [{
        pts: ['A', 'B1', 'C1', 'D1', 'E1', 'F1'],
        color: '#1E3A8A', opacity: 0.3, thickness: 5,
      }],
      splitEdges: 8,          // ★ 每条棱预切 8 段，实时改线型
      pointCaptions: { D1: 'D₁', B1: 'B₁', C1: 'C₁', E1: 'E₁', F1: 'F₁' },
      sliders: [{ name: 't', min: 0.67, max: 1, step: 0.01, default: defaultT, caption: 't = PB₁/PB' }],
      dashAuto: true,
      occluders: [
        ['A', 'B', 'C'], ['A', 'C', 'D'], ['A', 'D', 'E'], ['A', 'E', 'F'],
        ['A', 'F', 'P'], ['A', 'B', 'P'], ['B', 'C', 'P'], ['C', 'D', 'P'], ['D', 'E', 'P'], ['E', 'F', 'P'],
        ['A', 'B', 'C', 'D', 'E', 'F'],
      ],
    },
    camera: { xAngle: 42, zAngle: 48, scale: 240 },
  }
}

export default {
  sceneACBD, sceneACBDDynamic, sceneHexPyramid, sceneHexPyramidDynamic,
  hexPyramidPoints, sectionRatios,
}
