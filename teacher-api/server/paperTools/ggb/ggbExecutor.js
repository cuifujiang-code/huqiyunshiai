/**
 * 节点 4：GGB 执行器（求解 + 出图 + 打包）
 *
 * 为什么要拆成两段：
 *   本部署的 GeoGebra 3D applet **无法用 API 控制相机**（SetViewDirection / SetProjection /
 *   ZoomIn / setAxesVisible 全部无效，坐标轴与灰色底平面无法关闭 —— 见 _reports 标定证据）。
 *   因此 3D applet 只承担「几何约束求解器」：跑约束命令、读回真实坐标，绝不截图。
 *   出图交给 2D classic applet + 平行斜二测投影（斜二测是平行投影，非透视，
 *   相机由固定投影常量决定，物理上不存在视角漂移。
 *
 * 契约：
 *   executeGgbScript({ commands, pointNames, segments, dashed, auxiliary, labels, view })
 *     → { pngBase64, xml, ggbBuffer, scriptText, fails, diag, pts3d, pts2d }
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import puppeteer from 'puppeteer'

const require = createRequire(import.meta.url)
const JSZip = require('jszip')

const HOST_URL = process.env.GGB_HOST_URL || 'https://huqiyunshiai.online/ggb_host.html'
const CHROME = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'

/** 平行斜二测：x 不变；y 沿 45° 缩短一半；z 竖直不变 */
export const OBLIQUE = { k: Math.SQRT1_2 / 2 * 1.0 } // 0.5 压缩 × cos45° = 0.3536

/**
 * 投影常量（写入脚本，禁止漂移）
 *   ux = x + KY * y
 *   uy = KY * y + z
 * KY = 0.5 × cos45° = 0.35355
 */
export const KY = 0.35355339059327373

let _browser = null
let _page3d = null
let _page2d = null

async function getBrowser() {
  if (_browser && _browser.connected) return _browser
  _browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'shell',
    args: [
      '--no-sandbox', '--disable-dev-shm-usage',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--font-render-hinting=none',
    ],
  })
  return _browser
}

async function getPage(kind) {
  const browser = await getBrowser()
  const slot = kind === '3d' ? '_page3d' : '_page2d'
  const cached = kind === '3d' ? _page3d : _page2d
  if (cached && !cached.isClosed()) return cached
  const page = await browser.newPage()
  // 视口必须显著大于画布，否则 applet 会被容器挤窄，导出 PNG 变成长方形，
  // setCoordSystem 的等比视图就会被拉伸 —— 图会「变瘦」。
  await page.setViewport({ width: 980, height: 980, deviceScaleFactor: 1 })
  await page.goto(HOST_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.evaluate(() => {
    document.documentElement.style.margin = '0'
    document.body.style.margin = '0'
    document.body.style.overflow = 'hidden'
  })
  const W = 760
  const ready = await page.evaluate(async ({ app, W }) => {
    try {
      const api = await window.createGGB({ appName: app, width: W, height: W, showAxes: false })
      try { api.setSize(W, W) } catch (e) { /* noop */ }
      return true
    } catch (e) { return String(e) }
  }, { app: kind === '3d' ? '3d' : 'classic', W })
  if (ready !== true) throw new Error(`GGB ${kind} applet 初始化失败：${ready}`)
  if (slot === '_page3d') _page3d = page; else _page2d = page
  return page
}

export async function closeExecutor() {
  for (const p of [_page3d, _page2d]) { try { await p?.close() } catch { /* noop */ } }
  _page3d = null; _page2d = null
  if (_browser) { try { await _browser.close() } catch { /* noop */ } }
  _browser = null
}

/** 斜二测投影：3D 点 → 2D 点 */
export function project(p) {
  const [x = 0, y = 0, z = 0] = p
  return [x + KY * y, KY * y + z]
}

/**
 * ① 3D 约束求解：只算坐标，不截图。
 */
export async function solve3D(commands, pointNames = []) {
  const page = await getPage('3d')
  return page.evaluate(async ({ commands, pointNames }) => {
    try { api.newConstruction() } catch (e) { /* noop */ }
    const fails = []
    for (const c of commands) {
      try { api.evalCommand(c) } catch (e) { fails.push(`${c} :: ${e.message}`) }
    }
    const pts = {}
    const missing = []
    for (const n of pointNames) {
      try {
        const x = Number(api.getXcoord(n)); const y = Number(api.getYcoord(n)); const z = Number(api.getZcoord(n))
        if ([x, y, z].every(Number.isFinite)) pts[n] = [x, y, z]
        else missing.push(n)
      } catch (e) { missing.push(n) }
    }
    return { fails, pts, missing }
  }, { commands, pointNames })
}

/**
 * ② 2D 出图：接收已投影的 2D 点，显式画线，导出 PNG + XML。
 */
export async function render2D({
  pts2d, segments = [], dashed = [], auxiliary = [], labels = [],
  view = null, width = 660, height = 660, thickness = 5, pointSize = 3,
}) {
  const page = await getPage('2d')
  return page.evaluate(async (args) => {
    const { pts2d, segments, dashed, auxiliary, labels, view, width, height, thickness, pointSize } = args
    try { api.newConstruction() } catch (e) { /* noop */ }
    try { api.setAxesVisible(false, false) } catch (e) { /* noop */ }
    try { api.setGridVisible(false) } catch (e) { /* noop */ }

    const r4 = (v) => Math.round(v * 10000) / 10000
    const names = Object.keys(pts2d)
    const fails = []
    for (const n of names) {
      const [x, y] = pts2d[n]
      if (!Number.isFinite(x) || !Number.isFinite(y)) { fails.push(`point ${n} 非法坐标`); continue }
      try { if (api.evalCommand(`${n}=(${r4(x)},${r4(y)})`) === false) fails.push(`point ${n}`) } catch (e) { fails.push(`point ${n}`) }
    }

    // 显式线段：实线 s*，虚线 h*（同一条边以虚线为准，实线剔除，避免叠画填满虚线空隙）
    const key = (a, b) => [a, b].sort().join('|')
    const dashSet = new Set((dashed || []).map((e) => key(e[0], e[1])))
    const solidSet = new Set((segments || []).map((e) => key(e[0], e[1])))
    let si = 0
    for (const [a, b] of segments || []) {
      if (!pts2d[a] || !pts2d[b]) continue
      if (dashSet.has(key(a, b))) continue
      try { api.evalCommand(`s${++si}=Segment(${a},${b})`) } catch (e) { fails.push(`seg ${a}${b}`) }
    }
    let hi = 0
    for (const [a, b] of dashed || []) {
      if (!pts2d[a] || !pts2d[b]) continue
      if (solidSet.has(key(a, b)) && !dashSet.has(key(a, b))) continue
      try { api.evalCommand(`h${++hi}=Segment(${a},${b})`) } catch (e) { fails.push(`dash ${a}${b}`) }
    }
    let xi = 0
    const auxDashed = new Set()
    for (const it of auxiliary || []) {
      const f = it.from || it[0]; const t = it.to || it[1]
      if (!pts2d[f] || !pts2d[t]) continue
      const idx = ++xi
      try {
        api.evalCommand(`x${idx}=Segment(${f},${t})`)
        if (it.dashed) auxDashed.add(idx)
      } catch (e) { fails.push(`aux ${f}${t}`) }
    }

    // 视图：先按画布真实宽高比扩展较短的一边，再写入坐标系。
    // （宿主容器的 canvas 往往不是正方形，直接 setCoordSystem 会把图形拉伸变形）
    let usedView = view
    try {
      // 宿主页有多个 canvas（含隐藏小画布），必须取面积最大的那个才是绘图区
      const cvs = Array.from(document.querySelectorAll('canvas'))
        .map((c) => ({ w: c.width || c.clientWidth, h: c.height || c.clientHeight }))
        .filter((c) => c.w > 0 && c.h > 0)
        .sort((a, b) => b.w * b.h - a.w * a.h)
      const cv = cvs[0]
      if (cv && view) {
        const ratio = cv.w / Math.max(1, cv.h)
        const w = view.xmax - view.xmin
        const h = view.ymax - view.ymin
        const cur = w / h
        if (ratio > cur * 1.02) {
          const need = h * ratio
          const cx = (view.xmin + view.xmax) / 2
          usedView = { xmin: cx - need / 2, xmax: cx + need / 2, ymin: view.ymin, ymax: view.ymax }
        } else if (ratio < cur * 0.98) {
          const need = w / ratio
          const cy = (view.ymin + view.ymax) / 2
          usedView = { xmin: view.xmin, xmax: view.xmax, ymin: cy - need / 2, ymax: cy + need / 2 }
        }
      }
    } catch (e) { /* 拿不到 canvas 就用原 view */ }
    try {
      if (usedView) api.setCoordSystem(usedView.xmin, usedView.xmax, usedView.ymin, usedView.ymax)
    } catch (e) { /* noop */ }

    // 样式：纯黑、线宽统一、无填充、点小圆、标签衬线斜体
    for (let i = 1; i <= si; i++) {
      try {
        api.setColor(`s${i}`, 0, 0, 0)
        api.setLineThickness(`s${i}`, thickness)
        api.setLabelVisible(`s${i}`, false)
        api.setLabelStyle(`s${i}`, 0)
      } catch (e) { /* noop */ }
    }
    for (let i = 1; i <= hi; i++) {
      try {
        api.setColor(`h${i}`, 0, 0, 0)
        api.setLineThickness(`h${i}`, Math.max(2, thickness - 1))
        api.setLineStyle(`h${i}`, 1)
        api.setLabelVisible(`h${i}`, false)
        api.setLabelStyle(`h${i}`, 0)
      } catch (e) { /* noop */ }
    }
    for (let i = 1; i <= xi; i++) {
      try {
        api.setColor(`x${i}`, 0, 0, 0)
        api.setLineThickness(`x${i}`, Math.max(2, thickness - 1))
        if (auxDashed.has(i)) api.setLineStyle(`x${i}`, 1)
        api.setLabelVisible(`x${i}`, false)
        api.setLabelStyle(`x${i}`, 0)
      } catch (e) { /* noop */ }
    }
    for (const n of names) {
      try {
        api.setColor(n, 0, 0, 0)
        api.setPointSize(n, pointSize)
        api.setPointStyle(n, 0)
        // ★ setLabelStyle 是「标签内容模式」：0=名称 1=名称+数值 2=数值 3=标题
        api.setLabelStyle(n, 0)
        api.setLabelVisible(n, labels.length ? labels.includes(n) : true)
      } catch (e) { /* noop */ }
    }

    await new Promise((r) => setTimeout(r, 350))
    return { png: api.getPNGBase64(2, false, 300), xml: api.getXML(), fails, solid: si, dashed: hi, aux: xi, view: usedView }
  }, { pts2d, segments, dashed, auxiliary, labels, view, width, height, thickness, pointSize })
}

export async function packGgb(xml) {
  const zip = new JSZip()
  zip.file('geogebra.xml', xml)
  zip.file('geogebra_javascript.js', '')
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/** 由 2D 点集算带留白的视图 bbox（等比，避免拉伸失真） */
export function computeView(pts2d, padRatio = 0.14) {
  const xs = Object.values(pts2d).map((p) => p[0]).filter(Number.isFinite)
  const ys = Object.values(pts2d).map((p) => p[1]).filter(Number.isFinite)
  if (!xs.length || !ys.length) return null
  let xmin = Math.min(...xs); let xmax = Math.max(...xs)
  let ymin = Math.min(...ys); let ymax = Math.max(...ys)
  let w = Math.max(xmax - xmin, 1e-6); let h = Math.max(ymax - ymin, 1e-6)
  // 正方形视口：取长边，保证 660×660 画布内不变形
  const side = Math.max(w, h) * (1 + padRatio * 2)
  const cx = (xmin + xmax) / 2; const cy = (ymin + ymax) / 2
  return { xmin: cx - side / 2, xmax: cx + side / 2, ymin: cy - side / 2, ymax: cy + side / 2 }
}

/**
 * 统一入口：3D 求解 → 斜二测投影 → 2D 出图 → 打包
 */
export async function executeGgbScript({
  commands = [], pointNames = [], segments = [], dashed = [], auxiliary = [],
  labels = [], view = null, thickness = 5, fileName = '',
}) {
  // 若 commands 里含 3D 约束，先求解
  const solved = pointNames.length ? await solve3D(commands, pointNames) : { fails: [], pts: {}, missing: [] }
  const pts3d = solved.pts
  if (!Object.keys(pts3d).length) {
    return { ok: false, stage: 'solve', fails: solved.fails, missing: solved.missing }
  }
  const pts2d = Object.fromEntries(Object.entries(pts3d).map(([n, p]) => [n, project(p)]))
  const v = view || computeView(pts2d)
  const rendered = await render2D({ pts2d, segments, dashed, auxiliary, labels, view: v, thickness })

  const ggbBuffer = rendered.xml ? await packGgb(rendered.xml) : null
  const scriptText = [
    '// ===== 华祺云师 AI · 立体几何复刻脚本 =====',
    '// 投影：平行斜二测（Oblique Cavalier，平行投影，非透视）',
    `// 投影常量（固定，禁止漂移）：ux = x + ${KY.toFixed(6)}*y ; uy = ${KY.toFixed(6)}*y + z`,
    `// 视图窗口（固定）：x∈[${v.xmin.toFixed(3)}, ${v.xmax.toFixed(3)}]  y∈[${v.ymin.toFixed(3)}, ${v.ymax.toFixed(3)}]`,
    '// 虚实线：显式 Segment + SetLineStyle(name,1)，未启用任何自动消隐',
    '',
    '// ── 3D 约束求解（GGB 内部算坐标，非人工猜） ──',
    ...commands.map((c) => `// ${c}`),
    '// 求解结果（3D → 斜二测 2D）',
    ...Object.entries(pts2d).map(([n, p]) => `${n}=(${p[0].toFixed(4)},${p[1].toFixed(4)})`),
    '',
    `Execute({${[
      ...Object.entries(pts2d).map(([n, p]) => `${n}=(${p[0].toFixed(4)},${p[1].toFixed(4)})`),
      ...segments.filter(([a, b]) => pts2d[a] && pts2d[b] && !dashed.some(([c, d]) => (c === a && d === b) || (c === b && d === a))).map(([a, b], i) => `s${i + 1}=Segment(${a},${b})`),
      ...dashed.filter(([a, b]) => pts2d[a] && pts2d[b]).map(([a, b], i) => `h${i + 1}=Segment(${a},${b})`),
    ].map((c) => JSON.stringify(c)).join(',\n         ')}})`,
  ].join('\n')

  return {
    ok: true,
    pngBase64: rendered.png,
    xml: rendered.xml,
    ggbBuffer,
    scriptText,
    fails: [...solved.fails, ...rendered.fails],
    missing: solved.missing,
    pts3d, pts2d, view: v,
    counts: { solid: rendered.solid, dashed: rendered.dashed, aux: rendered.aux },
    renderer: 'ggb2d-oblique',
    fileName,
  }
}

export function saveArtifacts(out, dir, tag) {
  fs.mkdirSync(dir, { recursive: true })
  const pngPath = path.join(dir, `${tag}.png`)
  const ggbPath = path.join(dir, `${tag}.ggb`)
  const jsPath = path.join(dir, `${tag}.js`)
  if (out.pngBase64) fs.writeFileSync(pngPath, Buffer.from(out.pngBase64, 'base64'))
  if (out.ggbBuffer) fs.writeFileSync(ggbPath, out.ggbBuffer)
  if (out.scriptText) fs.writeFileSync(jsPath, out.scriptText, 'utf8')
  return { pngPath, ggbPath, jsPath }
}
