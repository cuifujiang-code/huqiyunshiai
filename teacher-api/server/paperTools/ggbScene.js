/**
 * ggbScene.js —— 【GGB 专家级场景编译器】
 * ------------------------------------------------------------------
 * 与 dynamicGgb.js 的本质区别：
 *   dynamicGgb 是"顶点 + 铰链 + 多边形"的模板机，缺隐藏线、缺视图控制、允许不传坐标就套默认模板；
 *   本模块按"数学家思维"工作：所有顶点坐标由题干约束算出（调用方负责），
 *   引擎负责用光线遮挡判定自动区分虚实线，并用 SetLineStyle / SetViewDirection /
 *   SetVisibleInView / SetLineThickness / SetColor 等命令严控出版级画法。
 *
 * 能力：
 *   1. 点 / 线段 / 多边形面 / 原始命令（中线、交点、旋转体、滑动条表达式）
 *   2. 隐藏线自动判定：eye→sample 射线与遮挡面求交，逐边判定，虚线仅在真正被遮的部分
 *   3. 相机：xAngle/zAngle/scale 精确注入（XML + SetViewDirection 双保险）
 *   4. 坐标系：可画"教科书式"三轴（O 点 + x/y/z 带标签，负半轴虚线）
 *   5. 动态：滑块驱动的表达式顶点（如 B1 = P + t(B-P)），关键帧逐角度出图
 *
 * 契约：
 *   renderScene({ spec, camera, frames, size }) →
 *     { frames:[{angle,pngBase64}], ggbBuffer, previewHtml, commands, diagnostics }
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer'
import JSZip from 'jszip'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const EXEC = process.env.PUPPETEER_EXECUTABLE_PATH
  || (process.platform === 'win32'
    ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    : '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell')

function findDeployScript() {
  const cands = [
    process.env.GGB_DEPLOY_PATH,
    '/var/www/huqiyunshiai/ggb/deployggb.js',
    path.resolve(__dirname, '../../public/ggb/deployggb.js'),
    path.resolve(__dirname, '../../../public/ggb/deployggb.js'),
    path.resolve(__dirname, '../../../_poc/tight_visual/deployggb.js'),
  ].filter(Boolean)
  for (const p of cands) { try { if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8') } catch { /* ignore */ } }
  return null
}

const HOST_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}#ggb{width:100%;height:100%}</style></head>
<body><div id="ggb"></div><script src="/deployggb.js"></script><script>
window.__ready=false; window.__err=''; window.api=null;
window.boot=function(cfg){
  window.__ready=false; window.__err=''; window.api=null;
  var p={appName:'3d',width:900,height:760,showToolBar:false,showMenuBar:false,
    showAlgebraInput:false,showAlgebraView:false,showResetIcon:false,
    showZoomButtons:false,showAxes:false,showGrid:false,showYAxis:false,showXAxis:false,
    language:'zh',appletOnLoad:function(api){
      window.api=api;
      try{api.setPerspective('T')}catch(e){}
      try{api.setAlgebraViewVisible&&api.setAlgebraViewVisible(false)}catch(e){}
      window.__ready=true;
    }};
  Object.keys(cfg||{}).forEach(function(k){p[k]=cfg[k]});
  try{new GGBApplet(p,true).inject('ggb')}catch(e){window.__err=String(e)}
};
</script></body></html>`

async function startServer() {
  let deploy = findDeployScript()
  if (!deploy) {
    const r = await fetch('https://www.geogebra.org/apps/deployggb.js', { signal: AbortSignal.timeout(20000) })
    deploy = await r.text()
  }
  const server = http.createServer((req, res) => {
    const name = (req.url || '/').split('?')[0]
    if (name === '/deployggb.js') {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
      res.end(deploy)
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(HOST_HTML)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}

// ───────────────────────── 向量工具 ─────────────────────────
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a) => Math.hypot(a[0], a[1], a[2])
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

/**
 * GGBStyleSchema —— 全员统一的高级教具配色（特级教师手工标准）
 * 任何 GGB 图都必须走这套 schema，不允许各图各自调色。
 */
export const GGBStyleSchema = {
  edge: '#333333',        // 主体棱
  edgeWidth: 3,
  hidden: '#999999',      // 被遮挡棱
  hiddenWidth: 2,
  point: '#1F2937',
  pointSize: 4,
  label: '#111827',
  sectionFill: '#2563EB', // 截面填充（30% 透明）
  sectionFillOpacity: 0.3,
  sectionBorder: '#1E3A8A',
  sectionBorderWidth: 5,
  aux: '#FF0000',         // 辅助线（高、垂线、中线）
  auxWidth: 3,
  auxDashed: true,
  canvas: '#FFFFFF',
}


/**
 * 相机基向量。GeoGebra 3D 的 coordSystem(xAngle,zAngle)：
 *   视线方向 e = (cosX cosZ, cosX sinZ, sinX)，屏幕上方 u = (-sinX cosZ, -sinX sinZ, cosX)，
 *   屏幕右方 r = (-sinZ, cosZ, 0)。三者正交，用于把 3D 点投到屏幕坐标做遮挡判定。
 */
export function cameraBasis({ xAngle = 32, zAngle = -55 } = {}) {
  const X = (xAngle * Math.PI) / 180
  const Z = (zAngle * Math.PI) / 180
  const eye = unit([Math.cos(X) * Math.cos(Z), Math.cos(X) * Math.sin(Z), Math.sin(X)])
  const up = unit([-Math.sin(X) * Math.cos(Z), -Math.sin(X) * Math.sin(Z), Math.cos(X)])
  const right = unit([-Math.sin(Z), Math.cos(Z), 0])
  return { eye, up, right }
}

/** Möller–Trumbore：射线 o+td 与三角形 abc 求交，返回 t（无交返回 null） */
export function rayHit(o, d, a, b, c) {
  const e1 = sub(b, a), e2 = sub(c, a)
  const h = cross(d, e2)
  const det = dot(e1, h)
  if (Math.abs(det) < 1e-12) return null
  const inv = 1 / det
  const s = sub(o, a)
  const u = dot(s, h) * inv
  if (u < -1e-9 || u > 1 + 1e-9) return null
  const q = cross(s, e1)
  const v = dot(d, q) * inv
  if (v < -1e-9 || u + v > 1 + 1e-9) return null
  return dot(e2, q) * inv
}

/**
 * 隐藏线判定：对每条边采样，视线外推若被遮挡面挡住 → 隐藏。
 * @param {{a:string,b:string}[]} segments
 * @param {Record<string,number[]>} pts 顶点坐标表
 * @param {string[][]} faces 遮挡面（顶点名数组）
 * @param {{eye:number[]}} basis
 * @param {number} samples 采样数
 */
export function classifyHidden(segments, pts, faces, basis, samples = 21) {
  const out = []
  const N = Math.max(3, samples)
  for (const s of segments) {
    const A = pts[s.a], B = pts[s.b]
    if (!A || !B) { out.push({ ...s, hidden: false, flags: [] }); continue }
    const flags = []
    for (let k = 0; k < N; k++) {
      const t = k / (N - 1)
      const Q = add(A, mul(sub(B, A), t))
      let blocked = false
      for (const f of faces) {
        const P0 = pts[f[0]], P1 = pts[f[1]]
        if (!P0 || !P1) continue
        const onFace = [s.a, s.b].every((n) => f.includes(n))
        if (onFace) continue
        for (let kk = 1; kk + 1 < f.length; kk++) {
          const Pa = pts[f[kk]], Pb = pts[f[kk + 1]]
          if (!Pa || !Pb) continue
          const t1 = rayHit(Q, basis.eye, P0, Pa, Pb)
          if (t1 !== null && t1 > 1e-4) { blocked = true; break }
        }
        if (blocked) break
      }
      flags.push(blocked)
    }
    const hid = flags.filter(Boolean).length
    out.push({ ...s, hidden: hid / N >= 0.55, hiddenRatio: hid / N, flags })
  }
  return out
}

const fmt = (n) => (Math.abs(n) < 1e-10 ? 0 : Number(n.toFixed(6)))
const ptExpr = (p) => `(${fmt(p[0])},${fmt(p[1])},${fmt(p[2])})`

/**
 * 编译场景 → GGB 命令数组
 * spec = {
 *   points: [{ name, at:[x,y,z] | expr, caption?, showLabel?, color?, size?, fixed? }],
 *   segments: [{ a,b, style:'solid'|'dashed'|'auto', thickness?, color? }],
 *   polygons: [{ pts:[...], color?, opacity?, edges?, thickness? }],
 *   raw: ['D_1=Midpoint(P,D)'],
 *   axes: { origin:'A', x:'B', y:'C', z?:[..], length?:.., labels?:bool },
 *   occluders: [['A','B','C'], ...],
 *   dashAuto: bool (默认 true),
 *   sliders: [{ name, min, max, step, default }],
 *   view: { xAngle, zAngle, scale, axes:false }
 * }
 */
export function compileScene(rawSpec = {}, camera = {}) {
  // 自动居中：把场景形心平移到原点，保证 GGB 取景不会裁掉最高/最远顶点
  const spec = { ...rawSpec }
  const coordPts = (rawSpec.points || []).filter((p) => p.at)
  if (rawSpec.recenter !== false && coordPts.length >= 2) {
    const ctr = coordPts.reduce((a, p) => add(a, p.at), [0, 0, 0]).map((v) => v / coordPts.length)
    spec.points = (rawSpec.points || []).map((p) => (p.at ? { ...p, at: sub(p.at, ctr) } : p))
  }
  const build = []
  const style = []
  const pts = {}
  const diag = { hiddenEdges: [], visibleEdges: [], unknownPoints: [] }

  const hex2rgb = (c) => {
    const m = String(c || '#334155').replace('#', '')
    const v = m.length === 3 ? m.split('').map((x) => x + x).join('') : m
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]
  }

  // 1) 点
  for (const p of spec.points || []) {
    if (p.at) {
      pts[p.name] = p.at
      build.push(`${p.name}=${ptExpr(p.at)}`)
    } else if (p.expr) {
      build.push(`${p.name}=${p.expr}`)
    } else { diag.unknownPoints.push(p.name); continue }
    style.push({ op: 'fixed', n: p.name, v: true })
    style.push({ op: 'pointsize', n: p.name, v: p.size ?? 5 })
    style.push({ op: 'pointstyle', n: p.name, v: 0 })
    style.push({ op: 'color', n: p.name, c: hex2rgb(p.color || '#1f4e79') })
    if (p.showLabel === false) style.push({ op: 'label', n: p.name, v: false })
    else {
      style.push({ op: 'label', n: p.name, v: true, caption: String(p.caption || p.name) })
    }
  }

  // 1b) 自动标签布局：沿"底面径向 + 竖直向上"外推，模拟课本标注习惯（不压线、不互相重叠）
  if (spec.autoLabels !== false && (spec.points || []).some((q) => q.showLabel !== false)) {
    const named = (spec.points || []).filter((q) => q.at && q.showLabel !== false)
    if (named.length >= 2) {
      const ctr = named.reduce((acc, q) => add(acc, q.at), [0, 0, 0]).map((v) => v / named.length)
      const diag = Math.max(...named.map((q) => len(sub(q.at, ctr)))) || 1
      let li = 0
      const bs = cameraBasis(camera)
      for (const q of named) {
        const d = sub(q.at, ctr)
        const rad = Math.hypot(d[0], d[1]) || 1
        let at
        if (Array.isArray(q.lplace)) {
          // 屏幕空间偏移（单位：形心半径的倍数），右为正 x、上为正 y，课本式精调
          at = add(q.at, add(mul(bs.right, q.lplace[0] * diag * 0.12), mul(bs.up, q.lplace[1] * diag * 0.12)))
        } else {
          at = add(q.at, [
            (d[0] / rad) * diag * 0.085,
            (d[1] / rad) * diag * 0.085,
            diag * 0.05,
          ])
        }
        const anchorName = `Lb${++li}`
        build.push(`${anchorName}=${ptExpr(at)}`)
        style.push({ op: 'visible', n: anchorName, v: false })
        build.push(`Tx${anchorName}=Text("${String(q.caption || q.name).replace(/"/g, '\\"')}",${anchorName})`)
        style.push({ op: 'color', n: `Tx${anchorName}`, c: [17, 24, 39] })
      }
      for (const q of named) style.push({ op: 'label', n: q.name, v: false })
    }
  }

  // 2) 先建滑动条（参数点依赖它，顺序不能反），再执行构造命令
  for (const s of spec.sliders || []) {
    build.push(`${s.name}=${s.default ?? s.min ?? 1}`)
    build.push(`Slider(${s.name},${s.min},${s.max},${s.step})`)
    style.push({ op: 'caption', n: s.name, caption: String(s.caption || s.name) })
  }
  // 2a) 派生点（Midpoint/Rotate/参数点）用 caption 模式显示正确下标，避免 "D1" 这种会计写法
  const nativeLabelNames = []
  for (const [nm, cap] of Object.entries(spec.pointCaptions || {})) {
    style.push({ op: 'caption', n: nm, caption: cap })
    nativeLabelNames.push(nm)
  }

  // 2b) 原始构造命令（中点/垂线/交点/参数点，全部走几何约束）
  for (const c of spec.raw || []) {
    if (typeof c === 'string') { build.push(c); continue }
    if (c && c.cmd) {
      build.push(c.cmd)
      for (const st of c.style || []) style.push(st)
    }
  }

  // 3) 线段：隐藏线判定 → 样式
  const S = { ...GGBStyleSchema, ...(spec.style || {}) }
  const faces = spec.occluders || []
  const basis = cameraBasis(camera)
  const rawSegs = (spec.segments || []).map((s) => ({
    a: s.a, b: s.b, style: s.style || 'auto',
    thickness: s.thickness ?? S.edgeWidth,
    color: s.color || (s.style === 'dashed' ? S.hidden : S.edge),
  }))
  const autoList = rawSegs.filter((s) => s.style === 'auto')
  const decided = spec.dashAuto === false
    ? autoList.map((s) => ({ ...s, hidden: false, flags: [] }))
    : classifyHidden(autoList, pts, faces, basis)
  const fixedList = rawSegs.filter((s) => s.style !== 'auto')

  const runtimeEdges = []
  let si = 0
  let qi = 0

  const emitSegment = (a, b, thickness, color, hidden, autoColor = true) => {
    const name = `s${++si}`
    build.push(`${name}=Segment(${a},${b})`)
    style.push({ op: 'thickness', n: name, v: hidden && autoColor ? Math.max(2, thickness - 1) : thickness })
    style.push({ op: 'color', n: name, c: hex2rgb(hidden && autoColor ? S.hidden : color) })
    style.push({ op: 'linestyle', n: name, v: hidden ? 1 : 0 })
    style.push({ op: 'label', n: name, v: false })
    if (hidden) diag.hiddenEdges.push(`${a}-${b}`)
    else diag.visibleEdges.push(`${a}-${b}`)
    return name
  }

  // 实时模式：每条棱预切成 K 段（GGB 表达式点，随滑块自动跟随），
  // 线型由浏览器端 updateScript 每帧重算 → 真正做到"拖动即变虚实"。
  const splitK = spec.splitEdges ? (Number(spec.splitEdges) || 8) : 0

  for (const s of [...decided, ...fixedList]) {
    if (s.style !== 'auto' && s.style !== 'solid' && s.style !== 'dashed') continue
    if (splitK) {
      const chain = [s.a]
      for (let k = 1; k < splitK; k++) {
        const nm = `Qp${++qi}`
        build.push(`${nm}=${s.a} + ${(k / splitK).toFixed(4)} * (${s.b} - ${s.a})`)
        style.push({ op: 'visible', n: nm, v: false })
        chain.push(nm)
      }
      chain.push(s.b)
      const rec = { u: s.a, v: s.b, segs: [] }
      for (let k = 0; k < splitK; k++) {
        const nm = emitSegment(chain[k], chain[k + 1], s.thickness, s.color, false)
        rec.segs.push({ n: nm, a: chain[k], b: chain[k + 1] })
      }
      runtimeEdges.push(rec)
      continue
    }
    if (s.style === 'solid' || s.style === 'dashed') {
      emitSegment(s.a, s.b, s.thickness, s.color, s.style === 'dashed', false)
      continue
    }
    const flags = s.flags || []
    const N = flags.length
    if (N < 3) { emitSegment(s.a, s.b, s.thickness, s.color, s.hidden); continue }
    const runs = []
    let st = 0
    for (let k = 1; k <= N; k++) {
      if (k === N || flags[k] !== flags[st]) { runs.push([st, k - 1, flags[st]]); st = k }
    }
    if (runs.length === 1) { emitSegment(s.a, s.b, s.thickness, s.color, runs[0][2]); continue }
    let ri = 0
    for (const [k1, k2, hid] of runs) {
      if (k2 <= k1) continue
      const t1 = k1 / (N - 1), t2 = k2 / (N - 1)
      const V1 = pts[s.a], V2 = pts[s.b]
      const q1 = add(V1, mul(sub(V2, V1), t1))
      const q2 = add(V1, mul(sub(V2, V1), t2))
      const p1 = `Hq${++ri}a`, p2 = `Hq${ri}b`
      const aName = t1 === 0 ? s.a : p1
      const bName = t2 === 1 ? s.b : p2
      if (aName === p1) { build.push(`${p1}=${ptExpr(q1)}`); style.push({ op: 'visible', n: p1, v: false }) }
      if (bName === p2) { build.push(`${p2}=${ptExpr(q2)}`); style.push({ op: 'visible', n: p2, v: false }) }
      emitSegment(aName, bName, s.thickness, s.color, hid)
    }
  }

  // 4) 多边形（截面填充）
  let pi = 0
  for (const poly of spec.polygons || []) {
    const name = `p${++pi}`
    build.push(`${name}=Polygon(${poly.pts.join(',')})`)
    style.push({ op: 'color', n: name, c: hex2rgb(poly.color || S.sectionFill) })
    style.push({ op: 'filling', n: name, v: poly.opacity ?? S.sectionFillOpacity })
    style.push({ op: 'thickness', n: name, v: poly.thickness ?? 4 })
    style.push({ op: 'label', n: name, v: false })
  }

  // 5) 直角标记：几何画法（不依赖 SetAngleSize，出版级可控）
  let ri = 0
  for (const r of spec.rightAngles || []) {
    const V = pts[r.at], U1 = pts[r.from], U2 = pts[r.to]
    if (!V || !U1 || !U2) continue
    const s2 = r.size ?? 0.32
    const u1 = unit(sub(U1, V)), u2 = unit(sub(U2, V))
    const q1 = add(V, mul(u1, s2))
    const q2 = add(V, mul(add(u1, u2), s2))
    const q3 = add(V, mul(u2, s2))
    const id = ++ri
    const n1 = `Rq${id}a`, n2 = `Rq${id}b`, n3 = `Rq${id}c`
    for (const [nm, q] of [[n1, q1], [n2, q2], [n3, q3]]) {
      build.push(`${nm}=${ptExpr(q)}`)
      style.push({ op: 'visible', n: nm, v: false })
    }
    // 直角标记用两条短线段画（比 Polygon 稳，且可独立控线型）
    for (const [snm, a1, b1] of [[`Rs${id}a`, n1, n2], [`Rs${id}b`, n2, n3]]) {
      build.push(`${snm}=Segment(${a1},${b1})`)
      style.push({ op: 'thickness', n: snm, v: 2 })
      style.push({ op: 'color', n: snm, c: [180, 83, 9] })
      style.push({ op: 'linestyle', n: snm, v: 0 })
      style.push({ op: 'label', n: snm, v: false })
    }
  }

  // 6) 教科书式坐标轴
  if (spec.axes) {
    const ax = spec.axes
    const O = ax.origin && pts[ax.origin] ? pts[ax.origin] : [0, 0, 0]
    const L = ax.length || 2
    const dirs = { x: unit(ax.xDir || [1, 0, 0]), y: unit(ax.yDir || [0, 1, 0]), z: unit(ax.zDir || [0, 0, 1]) }
    build.push(`AxO=${ptExpr(O)}`)
    style.push({ op: 'visible', n: 'AxO', v: false })
    for (const k of ['x', 'y', 'z']) {
      const tip = add(O, mul(dirs[k], L))
      build.push(`AxT${k}=${ptExpr(tip)}`)
      style.push({ op: 'visible', n: `AxT${k}`, v: false })
      build.push(`AxS${k}=Segment(AxO,AxT${k})`)
      style.push({ op: 'thickness', n: `AxS${k}`, v: 3 })
      style.push({ op: 'color', n: `AxS${k}`, c: [154, 164, 178] })
      style.push({ op: 'linestyle', n: `AxS${k}`, v: 0 })
      style.push({ op: 'label', n: `AxS${k}`, v: false })
      build.push(`tL${k}=Text("${k}",${ptExpr(add(O, mul(dirs[k], L + 0.28)))})`)
      style.push({ op: 'color', n: `tL${k}`, c: [107, 114, 128] })
    }
  }

  // 运行时可见性数据（供浏览器端 updateScript 重算）
  const runtimeNames = Array.from(new Set([
    ...runtimeEdges.flatMap((e) => e.segs.flatMap((x) => [x.a, x.b])),
    ...faces.flat(),
  ]))
  const runtime = runtimeEdges.length
    ? { eye: basis.eye, faces, edges: runtimeEdges, points: runtimeNames, style: { edge: hex2rgb(S.edge), hidden: hex2rgb(S.hidden), edgeWidth: S.edgeWidth, hiddenWidth: S.hiddenWidth } }
    : null

  return { cmds: build, build, style, pts, diag, runtime, nativeLabelNames }
}

/**
 * 生成浏览器端"实时虚实重算"脚本：滑块每次更新，重读坐标 → 重算遮挡 → 逐段改线型。
 * 这是真正的动态虚线，不是初始化时写死。
 */
export function buildRuntimeScript(runtime) {
  if (!runtime) return ''
  const data = JSON.stringify(runtime)
  return `window.__GGB_VIS=${data};
window.__ggbRecompute=function(){
  var api=window.api||window.gg||window.ggbApplet; if(!api) return;
  var D=window.__GGB_VIS, m={}, i, k;
  for(i=0;i<D.points.length;i++){var n=D.points[i];
    try{ m[n]=[api.getXcoord(n),api.getYcoord(n),api.getZcoord(n)]; }catch(e){}
  }
  function sub(a,b){return [a[0]-b[0],a[1]-b[1],a[2]-b[2]];}
  function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
  function dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
  function hit(o,d,a,b,c){
    var e1=sub(b,a),e2=sub(c,a),h=cross(d,e2),det=dot(e1,h);
    if(Math.abs(det)<1e-12) return null;
    var inv=1/det,s=sub(o,a),u=dot(s,h)*inv;
    if(u<-1e-9||u>1+1e-9) return null;
    var q=cross(s,e1),v=dot(d,q)*inv;
    if(v<-1e-9||u+v>1+1e-9) return null;
    return dot(e2,q)*inv;
  }
  // 视线方向从"当前相机"实时推算（不用渲染时写死的值）——转视角也能立刻重排虚实
  var eye=D.eye;
  try{
    var xml=api.getXML()||'';
    var i3=xml.indexOf('<euclidianView3D');
    var seg=i3>=0? xml.slice(i3, xml.indexOf('</euclidianView3D>', i3)) : xml;
    function attr(name, s){ var i=s.indexOf(name); if(i<0) return null; i=s.indexOf('"',i); var j=s.indexOf('"',i+1); var v=parseFloat(s.slice(i+1,j)); return isFinite(v)?v:null; }
    var xa=attr('xAngle=',seg), za=attr('zAngle=',seg);
    if(xa!==null && za!==null){
      var X=xa*Math.PI/180, Z=za*Math.PI/180;
      eye=[Math.cos(X)*Math.cos(Z), Math.cos(X)*Math.sin(Z), Math.sin(X)];
    }
  }catch(e){}
  for(i=0;i<D.edges.length;i++){
    var e=D.edges[i];
    for(k=0;k<e.segs.length;k++){
      var sg=e.segs[k], A=m[sg.a], B=m[sg.b];
      if(!A||!B) continue;
      var mid=[(A[0]+B[0])/2,(A[1]+B[1])/2,(A[2]+B[2])/2];
      var blocked=false;
      for(var f=0;f<D.faces.length;f++){
        var fc=D.faces[f];
        if(fc.indexOf(e.u)>=0 && fc.indexOf(e.v)>=0) continue;
        var P0=m[fc[0]];
        for(var t=1;t+1<fc.length;t++){
          var Pa=m[fc[t]], Pb=m[fc[t+1]];
          if(!P0||!Pa||!Pb) continue;
          var tt=hit(mid,eye,P0,Pa,Pb);
          if(tt!==null&&tt>1e-4){blocked=true;break;}
        }
        if(blocked) break;
      }
      try{
        api.setLineStyle(sg.n, blocked?1:0);
        api.setLineThickness(sg.n, blocked?D.style.hiddenWidth:D.style.edgeWidth);
        var c=blocked?D.style.hidden:D.style.edge;
        api.setColor(sg.n, c[0], c[1], c[2]);
      }catch(err){}
    }
  }
};`
}

function makePreviewHtml(ggbBuffer, { title = '动态几何 3D 演示', slider = null, note = '', deployUrl = '', runtimeScript = '' } = {}) {
  const b64 = ggbBuffer.toString('base64')
  const deploy = findDeployScript()
  const script = deployUrl ? `<script src="${deployUrl}"></script>` : (deploy ? `<script>${deploy}</script>` : '<script src="https://www.geogebra.org/apps/deployggb.js"></script>')
  const ctrl = slider
    ? `<div class="ctrl">
         <div class="ctrl-label">${slider.caption || slider.name}</div>
         <input id="sl" type="range" min="${slider.min}" max="${slider.max}" step="${slider.step}" value="${slider.default ?? slider.min}"/>
         <div class="ctrl-val" id="slv">${slider.default ?? slider.min}</div>
         <button id="play">▶ 自动演示</button>
       </div>`
    : ''
  const wire = `<script>
var gg=null,tm=null,S='${slider ? slider.name : ''}';
window.__onAppletReady=function(api){
  gg=api;
  // 代数区封杀：T 保留 3D 画板（G 会切到 2D 并清空画布），并二次强制隐藏代数面板
  try{ api.setPerspective('T'); }catch(e){}
  try{ api.setAlgebraViewVisible && api.setAlgebraViewVisible(false); }catch(e){}
  try{ setTimeout(function(){ try{ api.setPerspective('T') }catch(e){} }, 250) }catch(e){}
  try{ api.setUpdateScript(S,'window.__ggbRecompute();'); }catch(e){}
  try{ window.__ggbRecompute(); }catch(e){}
  if(!window.__ggbTimer) window.__ggbTimer=setInterval(function(){ try{ window.__ggbRecompute&&window.__ggbRecompute(); }catch(e){} }, 900);
};
new GGBApplet({appName:'3d',width:880,height:680,showToolBar:false,showMenuBar:false,showAlgebraInput:false,
showAlgebraView:false,showSpreadsheetView:false,showPropertiesView:false,showResetIcon:false,
showZoomButtons:false,showAxes:false,showGrid:false,language:'zh',enableRightClick:false,
ggbBase64:'${b64}',appletOnLoad:window.__onAppletReady},true).inject('ggb');
${slider ? `function setV(v){
  try{ gg && gg.evalCommand(S+'='+v); document.getElementById('slv').textContent=v; }catch(e){}
  try{ window.__ggbRecompute(); }catch(e){}
}
document.getElementById('sl').addEventListener('input',function(e){ if(tm){clearInterval(tm);tm=null} setV(e.target.value); });
document.getElementById('play').addEventListener('click',function(){
  if(tm){clearInterval(tm);tm=null;this.textContent='▶ 自动演示';return}
  this.textContent='‖ 暂停'; var r=document.getElementById('sl');
  tm=setInterval(function(){ var v=parseFloat(r.value)+${Number(slider.step) || 0.01};
    if(v>${slider.max}) v=${slider.min}; r.value=v; setV(v.toFixed(2)); },160);
});` : ''}
</script>`
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>
  :root{ --ink:#111827; --sub:#6B7280; --line:#E5E7EB; --brand:#1E3A8A; }
  *{box-sizing:border-box}
  body{margin:0;background:#F7F8FA;color:var(--ink);
       font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;}
  header{padding:18px 24px 14px;background:#fff;border-bottom:1px solid var(--line)}
  h1{font-size:17px;margin:0;font-weight:600;letter-spacing:.2px}
  header p{margin:6px 0 0;font-size:12.5px;color:var(--sub)}
  .stage{max-width:920px;margin:18px auto;background:#fff;border:1px solid var(--line);
         border-radius:12px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.06);overflow:hidden}
  #ggb{width:100%;height:680px;background:#fff}
  /* 代数区 DOM 兜底封杀：无论 GGB 版本怎么命名，都不显示代码块/变量列表 */
  #ggb .AlgebraView,#ggb .algebraView,#ggb [class*="AlgebraView"],#ggb [id*="algebraView"],
  #ggb [class*="algebra-input"],#ggb [id*="algebraInput"]{display:none!important;visibility:hidden!important;width:0!important}
  .ctrl{display:flex;align-items:center;gap:14px;padding:12px 18px;border-top:1px solid var(--line);background:#FCFCFD}
  .ctrl-label{font-size:12.5px;color:var(--sub);white-space:nowrap}
  .ctrl input[type=range]{flex:1;accent-color:#1E3A8A;height:4px}
  .ctrl-val{font-variant-numeric:tabular-nums;font-weight:600;color:var(--brand);min-width:56px;text-align:right}
  .ctrl button{border:0;border-radius:8px;background:var(--brand);color:#fff;padding:7px 14px;
               font-size:12.5px;cursor:pointer}
  .ctrl button:hover{background:#1E40AF}
  footer{max-width:920px;margin:0 auto 28px;font-size:12px;color:var(--sub);padding:0 4px}
</style></head>
<body>
<header><h1>${title}</h1><p>${note || '拖动滑块观察连续变化；可旋转、缩放视角。虚线由遮挡关系实时重算。'}</p></header>
<div class="stage"><div id="ggb"></div>${ctrl}</div>
<footer>提示：鼠标左键拖动旋转，右键拖动平移，滚轮缩放。</footer>
${runtimeScript ? `<script>${runtimeScript}</script>` : ''}
${script}${wire}
</body></html>`
}

/**
 * 渲染场景：出关键帧 PNG + .ggb 工程 + 交互预览 HTML
 * @param {{spec:object, camera?:object, frames?:number[], size?:{w,h}, dpi?:number,
 *          slider?:{name,min,max,step,default,caption}, previewTitle?:string, previewNote?:string}} opts
 */
export async function renderScene({
  spec = {}, camera = {}, frames = [null], size = { w: 900, h: 760 }, dpi = 300,
  slider = null, previewTitle = '动态几何 3D 演示', previewNote = '', deployUrl = '',
} = {}) {
  const cam = { xAngle: 32, zAngle: -55, scale: 150, ...(camera || {}) }
  const { build, style, diag, runtime, nativeLabelNames } = compileScene(spec, cam)
  const runtimeScript = buildRuntimeScript(runtime)
  const { server, url } = await startServer()
  let browser
  try {
    browser = await puppeteer.launch({
      executablePath: EXEC,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle',
        '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
    })
    const page = await browser.newPage()
    await page.setViewport({ width: size.w, height: size.h, deviceScaleFactor: 1 })
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.evaluate(async (cfg) => {
      window.boot(cfg)
      const t0 = Date.now()
      while (!window.__ready && !window.__err && Date.now() - t0 < 90000) await new Promise((r) => setTimeout(r, 150))
    }, { width: size.w, height: size.h })

    if (runtimeScript) {
      await page.evaluate((code) => {
        const el = document.createElement('script')
        el.textContent = code
        document.head.appendChild(el)
      }, runtimeScript)
      await page.evaluate(({ name }) => {
        try { api.setUpdateScript(name, 'window.__ggbRecompute();') } catch (e) { /* 版本差异 */ }
        try { window.__ggbRecompute() } catch (e) { /* ignore */ }
        if (!window.__ggbTimer) {
          window.__ggbTimer = setInterval(function () {
            try { window.__ggbRecompute && window.__ggbRecompute() } catch (e) { /* ignore */ }
          }, 900)
        }
      }, { name: (slider && slider.name) || '' })
    }

    const built = await page.evaluate(({ build, style, nativeLabels }) => {
      const fails = []
      const styleFails = []
      for (const c of build) {
        try { if (api.evalCommand(c) === false) fails.push(c) } catch (e) { fails.push(`${c} :: ${e}`) }
      }
      for (const op of style) {
        try {
          if (!(api.exists ? api.exists(op.n) : true)) { continue }
          if (op.op === 'color') api.setColor(op.n, op.c[0], op.c[1], op.c[2])
          else if (op.op === 'thickness') api.setLineThickness(op.n, op.v)
          else if (op.op === 'linestyle') api.setLineStyle(op.n, op.v)
          else if (op.op === 'pointsize') api.setPointSize(op.n, op.v)
          else if (op.op === 'pointstyle') api.setPointStyle(op.n, op.v)
          else if (op.op === 'filling') api.setFilling(op.n, op.v)
          else if (op.op === 'fixed') api.setFixed(op.n, op.v, false)
          else if (op.op === 'visible') api.setVisible(op.n, op.v)
          else if (op.op === 'caption') { api.setCaption(op.n, op.caption); api.setLabelStyle(op.n, 3); api.setLabelVisible(op.n, true) }
          else if (op.op === 'label') {
            if (op.caption) { api.setCaption(op.n, op.caption); api.setLabelStyle(op.n, 3) }
            api.setLabelVisible(op.n, op.v)
          }
        } catch (e) { styleFails.push(`${op.op}:${op.n} ${e}`) }
      }
      // 标签净化：只保留白名单点的标签 + 所有 Text 对象，杜绝 s1/auxFoot/Qp3 这类机械名上屏
      {
        const keep = new Set(nativeLabels || [])
        for (const n of api.getAllObjectNames()) {
          try {
            const ty = String(api.getObjectType(n) || '')
            if (ty === 'text') continue
            const isPoint = ty.indexOf('point') === 0
            api.setLabelVisible(n, isPoint && keep.has(n))
          } catch (e) { /* 单个对象失败不影响其他 */ }
        }
      }

      // 校验：从 XML 读回线型，确认虚线真的落地
      let dashed = 0
      try {
        const xml = api.getXML()
        dashed = (xml.match(/lineStyle="1"/g) || []).length
      } catch { /* ignore */ }
      return { fails, styleFails, objects: api.getAllObjectNames().length, dashedInXml: dashed }
    }, { build, style, nativeLabels: nativeLabelNames })

    // 相机：SetViewDirection 优先，XML 兜底（3D 版本差异大，双保险）
    const camApplied = await page.evaluate(({ cam }) => {
      const out = {}
      try {
        const v = [Math.cos((cam.xAngle * Math.PI) / 180) * Math.cos((cam.zAngle * Math.PI) / 180),
          Math.cos((cam.xAngle * Math.PI) / 180) * Math.sin((cam.zAngle * Math.PI) / 180),
          Math.sin((cam.xAngle * Math.PI) / 180)]
        out.setViewDirection = api.evalCommand(`SetViewDirection((${v.map((n) => n.toFixed(4)).join(',')}))`)
      } catch (e) { out.setViewDirection = String(e) }
      try {
        let xml = api.getXML()
        xml = xml.replace(/<euclidianView3D\b[^>]*>([\s\S]*?)<\/euclidianView3D>/i, (block) => block
          .replace(/<coordSystem\b[^>]*\/>/i,
            `<coordSystem xZero="0" yZero="0" zZero="0" scale="${cam.scale}" xAngle="${cam.xAngle}" zAngle="${cam.zAngle}"/>`)
          .replace(/<evSettings\b([^>]*)axes="true"/i, '<evSettings$1axes="false"')
          .replace(/<axis\b([^>]*)show="true"/gi, '<axis$1show="false"')
          .replace(/<plate show="true"/i, '<plate show="false"')
          .replace(/<grid show="true"/i, '<grid show="false"'))
        api.setXML(xml)
        out.coordSystem = (api.getXML().match(/<coordSystem\b[^>]*>/i) || [''])[0]
      } catch (e) { out.xml = String(e) }
      return out
    }, { cam })

    const shots = []
    for (const f of frames) {
      const png = await page.evaluate(async ({ slider, value, dpi }) => {
        if (slider && value !== null && value !== undefined) {
          api.evalCommand(`${slider.name}=${value}`)
          await new Promise((r) => setTimeout(r, 120))
          try { window.__ggbRecompute() } catch (e) { /* ignore */ }
          await new Promise((r) => setTimeout(r, 200))
        }
        return api.getPNGBase64(1, false, dpi)
      }, { slider, value: f, dpi })
      shots.push({ angle: f, pngBase64: png })
    }

    const xml = await page.evaluate(() => api.getXML())
    const zip = new JSZip()
    zip.file('mimetype', 'application/vnd.geogebra.file')
    zip.file('geogebra.xml', xml)
    const ggbBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

    return {
      frames: shots,
      ggbBuffer,
      previewHtml: makePreviewHtml(ggbBuffer, { title: previewTitle, slider, note: previewNote, deployUrl, runtimeScript }),
      commands: build,
      runtimeScript,
      diagnostics: {
        objectCount: built.objects,
        fails: built.fails,
        styleFails: built.styleFails,
        dashedInXml: built.dashedInXml,
        camera: camApplied,
        hiddenEdges: diag.hiddenEdges,
        visibleEdges: diag.visibleEdges,
      },
    }
  } finally {
    if (browser) await browser.close().catch(() => {})
    server.close()
  }
}

/**
 * 确定性拓扑校验（不可被视觉模型"看错"所左右）
 * spec.topology = [{ point:'B1', on:['P','B'] }, …]
 * spec.expectVertexCount / expectEdgeCount 可选
 */
export function assertSceneTopology(spec = {}) {
  const P = {}
  for (const q of spec.points || []) if (q.at) P[q.name] = q.at
  const checks = []
  for (const t of spec.topology || []) {
    const A = P[t.on[0]], B = P[t.on[1]], X = P[t.point]
    if (!A || !B || !X) { checks.push({ name: `${t.point}∈${t.on.join('')}`, ok: false, detail: '缺少坐标' }); continue }
    const AB = sub(B, A), AX = sub(X, A)
    const den = dot(AB, AB) || 1
    const tt = dot(AX, AB) / den
    const proj = add(A, mul(AB, Math.min(1, Math.max(0, tt))))
    const d = len(sub(X, proj))
    checks.push({
      name: `${t.point} 严格落在 ${t.on.join('')} 上`,
      ok: d < 1e-6 && tt >= -1e-9 && tt <= 1 + 1e-9,
      detail: `偏离 ${d.toExponential(2)}，参数 t=${tt.toFixed(4)}`,
    })
  }
  const named = (spec.points || []).filter((q) => q.at)
  if (spec.expectVertexCount) {
    checks.push({ name: `顶点数 = ${spec.expectVertexCount}`, ok: named.length === spec.expectVertexCount, detail: `实际 ${named.length}` })
  }
  if (spec.expectEdgeCount) {
    const n = (spec.segments || []).length
    checks.push({ name: `棱/线数 = ${spec.expectEdgeCount}`, ok: n >= spec.expectEdgeCount, detail: `实际 ${n}` })
  }
  return { ok: checks.every((c) => c.ok), checks }
}

export default { renderScene, compileScene, classifyHidden, cameraBasis }
