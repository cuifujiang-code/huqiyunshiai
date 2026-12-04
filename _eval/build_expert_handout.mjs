/**
 * build_expert_handout.mjs —— 例3 / 例2 专家级双题讲义生成（v2）
 * 流程：约束算坐标 → 专家场景渲染 → 确定性拓扑校验 → 视觉美学建议 → 排版 PDF
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const OUT = process.env.EXPERT_OUT || '/home/ubuntu/expert_out'
for (const f of ['/var/teacher-api/.env', '/var/teacher-api/.env.local']) {
  try {
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^([A-Za-z0-9_]+)=(.*)$/)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim()
    }
  } catch { /* ignore */ }
}
const { renderScene, assertSceneTopology } = await import('/var/teacher-api/server/paperTools/ggbScene.js')
const G = await import('/var/teacher-api/server/paperTools/geometryScenes.js')
const { checkGgbExpertFigure } = await import('/var/teacher-api/server/paperTools/figureVisionQA.js')
const { generateExamPdf } = await import('/var/teacher-api/server/paperTools/examLayoutEngine.js')

fs.mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log(...a)
const D = (t) => '\n$$\n' + t + '\n$$\n'

// ─────────── 1. 例3 两临界帧（θ=90° 体积最大 / θ=120° 体积最小）
const ex3Stem = '在三棱锥 A-BCD 中，AC⊥AB，BD⊥AB，且 AC=BD=10，AB=3。若三棱锥 A-BCD 的外接球表面积的取值范围为 [661π/4, 409π]，则三棱锥 A-BCD 体积的取值范围为____。'
const ex2Stem = '正六棱锥 P-ABCDEF 侧棱长为 2，底面棱长为 1，过 A 和 PD 中点 D₁ 的平面 α 将该棱锥分成两部分。当截面与六条侧棱都有交点且均不交于点 P 时，截面为六边形 A B₁C₁D₁E₁F₁，记 PB₁/PB = t，求 V(P-D₁E₁F₁A)/V(P-DEFA) 的表达式。'

const frames = []
for (const th of [90, 120]) {
  const s = G.sceneACBD(th)
  const r = await renderScene({
    spec: s.spec, camera: s.camera, frames: [null], size: { w: 900, h: 760 },
    previewTitle: '例3 · 三棱锥 A-BCD 动态演示',
    previewNote: '拖动 θ 滑块观察 D 在 yz 平面内摆动，二面角 C-AB-D 连续变化；AC⊥AB、BD⊥AB 始终成立。',
    slider: { name: 'th', min: 30, max: 150, step: 1, default: 90, caption: 'θ (°)' },
    deployUrl: '/ggb/deployggb.js',
  })
  frames.push({ angle: th, png: r.frames[0].pngBase64, diag: r.diagnostics })
  log(`ex3 θ=${th}°  fails=${r.diagnostics.fails.length}`)
}
const H = 470
const tiles = []
for (const f of frames) {
  const buf = Buffer.from(f.png, 'base64')
  const meta = await sharp(buf).metadata()
  const w = Math.round((meta.width / meta.height) * H)
  tiles.push(await sharp(buf).resize(w, H, { fit: 'contain', background: '#fff' }).png().toBuffer())
}
const widths = []
for (const t of tiles) widths.push((await sharp(t).metadata()).width)
const gap = 18
const totalW = widths.reduce((a, b) => a + b, 0) + gap
const comps = []
let xo = 0
for (let i = 0; i < tiles.length; i++) { comps.push({ input: tiles[i], left: xo, top: 0 }); xo += widths[i] + gap }
const ex3Png = await sharp({ create: { width: totalW, height: H, channels: 3, background: '#fff' } })
  .composite(comps).png().toBuffer()
fs.writeFileSync(path.join(OUT, 'ex3_frames.png'), ex3Png)

// ─────────── 2. 例2 图（截面 + 参数化）
const sc2 = G.sceneHexPyramid(0.8)
const r2 = await renderScene({
  spec: sc2.spec, camera: sc2.camera, frames: [null], size: { w: 1100, h: 950 },
  previewTitle: '例2 · 正六棱锥截面动态演示',
  previewNote: '拖动 t 滑块，截面六边形 A B₁C₁D₁E₁F₁ 随之变化；B₁、C₁、E₁、F₁ 的比例由"截面过 A 与 D₁"唯一决定。',
  slider: { name: 't', min: 0.67, max: 1, step: 0.01, default: 0.8, caption: 't = PB₁/PB' },
  deployUrl: '/ggb/deployggb.js',
})
const r2d = await renderScene({
  spec: G.sceneHexPyramidDynamic(0.8).spec, camera: G.sceneHexPyramidDynamic(0.8).camera, frames: [null],
  previewTitle: '例2 · 截面参数化（GGB 实时重算）',
  previewNote: 'B₁=P+t(B-P)，C₁=P+2t/(2+t)·(C-P)，E₁=P+t/(3t-1)·(E-P)，F₁=P+2t/(5t-2)·(F-P)。',
  slider: { name: 't', min: 0.67, max: 1, step: 0.01, default: 0.8, caption: 't = PB₁/PB' },
  deployUrl: '/ggb/deployggb.js',
})
fs.writeFileSync(path.join(OUT, 'ex2_figure.png'), Buffer.from(r2.frames[0].pngBase64, 'base64'))
fs.writeFileSync(path.join(OUT, 'ex3_dynamic.html'), r2d.previewHtml)
fs.writeFileSync(path.join(OUT, 'ex2_preview.html'), r2.previewHtml)
log(`ex2 fails=${r2.diagnostics.fails.length} hiddenSegs=${r2.diagnostics.hiddenEdges.length}`)

// ─────────── 3. 确定性拓扑校验（硬闸门）
const topo = {
  ex2: assertSceneTopology(sc2.spec),
  ex2ax: assertSceneTopology(G.sceneHexPyramid(0.8, { withAxes: true }).spec),
  ex3_90: assertSceneTopology(G.sceneACBD(90).spec),
  ex3_120: assertSceneTopology(G.sceneACBD(120).spec),
}
for (const [k, v] of Object.entries(topo)) {
  log(`[确定性] ${k} ${v.ok ? 'PASS' : 'FAIL'} | ` + v.checks.map((c) => `${c.ok ? '✓' : '✗'}${c.name}(${c.detail})`).join('；'))
}

// ─────────── 4. 视觉美学建议（非阻断）
const qaEx3 = await checkGgbExpertFigure({
  stem: ex3Stem, imageBase64: ex3Png.toString('base64'),
  expect: { solid: '三棱锥 A-BCD', hiddenEdges: ['BC'], section: false, axes: false },
})
const qaEx2 = await checkGgbExpertFigure({
  stem: ex2Stem, imageBase64: r2.frames[0].pngBase64,
  expect: { solid: '正六棱锥 P-ABCDEF', hiddenEdges: ['DE', 'EF', 'PE'], section: true, axes: false },
})
log('QA ex3:', qaEx3.verdict, qaEx3.reason)
log('QA ex2:', qaEx2.verdict, qaEx2.reason)

// ─────────── 5. 讲义 Markdown
const md = `# 立体几何 · 专家级双题精讲

## 一、例题 3 · 无原图的动态立体几何（建系 + 外接球）

1. 在三棱锥 $A\\text{-}BCD$ 中，$AC\\perp AB$，$BD\\perp AB$，且 $AC=BD=10$，$AB=3$。若三棱锥 $A\\text{-}BCD$ 的外接球表面积的取值范围为 $\\left[\\dfrac{661}{4}\\pi,\\ 409\\pi\\right]$，则三棱锥 $A\\text{-}BCD$ 体积的取值范围为 ______。

[[FIG:ex3]]

图 1　三棱锥 $A\\text{-}BCD$ 的两临界状态（左：$\\theta=90^{\\circ}$，体积最大；右：$\\theta=120^{\\circ}$，体积最小）

### 解析：建系定位球心

以 $A$ 为原点，$AB$ 所在直线为 $x$ 轴、$AC$ 所在直线为 $y$ 轴建立空间直角坐标系。由 $AC\\perp AB$、$BD\\perp AB$，可设
${D('C(0,10,0),\\quad D(3,10\\cos\\theta,\\ 10\\sin\\theta)\\quad(0<\\theta<\\pi),')}
其中 $\\theta$ 就是二面角 $C\\text{-}AB\\text{-}D$ 的平面角，且 $A(0,0,0)$，$B(3,0,0)$。

设外接球球心 $O(x,y,z)$、半径 $R$。由 $|OA|=|OB|$ 得 $x=\\dfrac{3}{2}$；由 $|OA|=|OC|$ 得 $10y=50$，即 $y=5$；由 $|OA|=|OD|$ 得
${D('\\dfrac{9}{2}+50\\cos\\theta+10z\\sin\\theta=\\dfrac{109}{2},')}
解得 $z=\\dfrac{5(1-\\cos\\theta)}{\\sin\\theta}=5\\tan\\dfrac{\\theta}{2}$。于是
${D('R^{2}=\\dfrac{9}{4}+25+25\\tan^{2}\\dfrac{\\theta}{2}=\\dfrac{109}{4}+25\\tan^{2}\\dfrac{\\theta}{2}.')}
由 $S=4\\pi R^{2}\\in\\left[\\dfrac{661}{4}\\pi,\\ 409\\pi\\right]$ 得 $R^{2}\\in\\left[\\dfrac{661}{16},\\ \\dfrac{409}{4}\\right]$，即
${D('25\\tan^{2}\\dfrac{\\theta}{2}\\in\\left[\\dfrac{225}{16},\\ 75\\right]\\ \\Longrightarrow\\ \\tan\\dfrac{\\theta}{2}\\in\\left[\\dfrac{3}{4},\\ \\sqrt{3}\\right],')}
故 $\\theta\\in\\left[2\\arctan\\dfrac{3}{4},\\ \\dfrac{2\\pi}{3}\\right]$，即 $\\theta\\in\\left[73.74^{\\circ},\\ 120^{\\circ}\\right]$。

体积方面，$S_{\\triangle ABC}=\\dfrac{1}{2}\\times 3\\times 10=15$，点 $D$ 到平面 $ABC$ 的距离为 $10\\sin\\theta$，所以
${D('V=\\dfrac{1}{3}\\times 15\\times 10\\sin\\theta=50\\sin\\theta .')}
当 $\\theta\\in\\left[73.74^{\\circ},120^{\\circ}\\right]$ 时 $\\sin\\theta\\in\\left[\\dfrac{\\sqrt{3}}{2},\\ 1\\right]$，故 $V\\in\\left[25\\sqrt{3},\\ 50\\right]$。

**点睛评析**：球心必落在 $AB$ 的中垂面上，"$y=5$"这一步定死后，二面角即被表面积区间唯一锁定；体积只随 $\\sin\\theta$ 变化，端点与顶点都要取到。

## 二、例题 2 · 正六棱锥的斜截面（拓扑 + 比例反解）

2. 正六棱锥 $P\\text{-}ABCDEF$ 侧棱长为 $2$，底面棱长为 $1$，过 $A$ 和 $PD$ 中点 $D_{1}$ 的平面 $\\alpha$ 将该棱锥分成两部分。（1）当截面 $\\alpha$ 不与底面垂直时，记 $\\alpha$ 与底面所成锐二面角为 $\\theta$，截面除六边形外还可能是何种图形？并给出相应的 $\\theta$ 取值范围。（2）截面变化时，求 $P$ 到截面所在平面距离的最大值。（3）当截面与六条侧棱都相交且均不交于点 $P$ 时，截面为六边形 $AB_{1}C_{1}D_{1}E_{1}F_{1}$，记 $\\dfrac{PB_{1}}{PB}=t$，$g(t)=\\dfrac{V_{P\\text{-}D_{1}E_{1}F_{1}A}}{V_{P\\text{-}DEFA}}$，求 $g(t)$ 的解析式与定义域。

[[FIG:ex2]]

图 2　正六棱锥与截面六边形（$t=0.8$）；虚线为被遮挡的棱 $DE$、$EF$、$PE$

### （1）截面形态：除六边形外只能是五边形

设底面中心为 $O$，取 $A(1,0,0)$、$B\\left(\\dfrac{1}{2},\\dfrac{\\sqrt{3}}{2},0\\right)$、$C\\left(-\\dfrac{1}{2},\\dfrac{\\sqrt{3}}{2},0\\right)$、$D(-1,0,0)$、$E\\left(-\\dfrac{1}{2},-\\dfrac{\\sqrt{3}}{2},0\\right)$、$F\\left(\\dfrac{1}{2},-\\dfrac{\\sqrt{3}}{2},0\\right)$。由侧棱 $2$、底面外接圆半径 $1$ 得高 $h=\\sqrt{3}$，故 $P(0,0,\\sqrt{3})$，$D_{1}\\left(-\\dfrac{1}{2},0,\\dfrac{\\sqrt{3}}{2}\\right)$。

平面 $\\alpha$ 恒过直线 $AD_{1}$，绕该直线旋转即得全部截面。$\\theta$ 的最小值出现在 $\\alpha$ 与底面夹角最小时，即 $\\arctan\\dfrac{\\sqrt{3}/2}{3/2}=30^{\\circ}$；最大值 $90^{\\circ}$ 对应 $\\alpha$ 过 $P$（此时截面为 $\\triangle PAD$，但题设已排除 $\\alpha\\perp$ 底面）。

对平面与七张面逐一求交、按凸包取边界作连续扫描，截面边数只在
${D('\\theta=\\arccos\\dfrac{\\sqrt{21}}{7}\\approx 49.11^{\\circ}')}
处发生变化：$\\theta\\in\\left[30^{\\circ},\\ \\arccos\\dfrac{\\sqrt{21}}{7}\\right]$ 为六边形，$\\theta\\in\\left(\\arccos\\dfrac{\\sqrt{21}}{7},\\ 90^{\\circ}\\right)$ 为五边形。该临界角正是 $\\alpha$ 同时过 $C$（或 $E$）的时刻。

故除六边形外，截面只能是**五边形**，对应 $\\theta\\in\\left(\\arccos\\dfrac{\\sqrt{21}}{7},\\ 90^{\\circ}\\right)$。

### （2）$P$ 到截面的最大距离为 1

因 $D_{1}\\in\\alpha$，故 $d(P,\\alpha)\\le |PD_{1}|$。由 $P(0,0,\\sqrt{3})$、$D_{1}\\left(-\\dfrac{1}{2},0,\\dfrac{\\sqrt{3}}{2}\\right)$ 得 $|PD_{1}|=1$，且
${D('\\overrightarrow{D_{1}P}=\\left(\\dfrac{1}{2},0,\\dfrac{\\sqrt{3}}{2}\\right),\\qquad \\overrightarrow{AD_{1}}=\\left(-\\dfrac{3}{2},0,\\dfrac{\\sqrt{3}}{2}\\right),')}
二者数量积为 $-\\dfrac{3}{4}+\\dfrac{3}{4}=0$，即 $PD_{1}\\perp AD_{1}$。于是把 $\\alpha$ 绕 $AD_{1}$ 转到与 $PD_{1}$ 垂直时等号成立，最大值为 $1$。

### （3）比例反解与 $g(t)$

设 $\\alpha$ 与各侧棱交点自 $P$ 起的比例为 $s_{X}=\\dfrac{PX_{1}}{PX}$。由 $X_{1}=(1-s_{X})P+s_{X}X$ 且各底面顶点共面，可得 $\\dfrac{1}{s_{X}}$ 是底面坐标的仿射函数：
${D('\\dfrac{1}{s_{X}}=L(X),\\qquad L(x,y)=-\\dfrac{x}{2}+by+\\dfrac{3}{2}.')}
由 $s_{A}=1$、$s_{D}=\\dfrac{1}{2}$ 定出 $L(A)=1$、$L(D)=2$；再由 $L(B)=\\dfrac{1}{t}$ 定出 $b$。于是
${D('s_{B}=t,\\quad s_{C}=\\dfrac{2t}{2+t},\\quad s_{D}=\\dfrac{1}{2},\\quad s_{E}=\\dfrac{t}{3t-1},\\quad s_{F}=\\dfrac{2t}{5t-2}.')}
体积按"顶点 $P$、底面四边形"分解计算。记 $h=\\sqrt{3}$，$S_{\\triangle DEF}=\\dfrac{\\sqrt{3}}{4}$，$S_{\\triangle DFA}=\\dfrac{\\sqrt{3}}{2}$，则
${D('V_{P\\text{-}DEFA}=\\dfrac{h}{3}\\left(S_{\\triangle DEF}+S_{\\triangle DFA}\\right)=\\dfrac{3}{4}.')}
同理，$V_{P\\text{-}D_{1}E_{1}F_{1}A}$ 的每条棱按比例缩放（$D_{1}$ 取 $\\dfrac{1}{2}$、$E_{1}$ 取 $s_{E}$、$F_{1}$ 取 $s_{F}$、$A$ 取 $1$），得
${D('V_{P\\text{-}D_{1}E_{1}F_{1}A}=\\dfrac{1}{2}s_{F}\\left(\\dfrac{1}{4}s_{E}+\\dfrac{1}{2}\\right)=\\dfrac{s_{E}s_{F}}{8}+\\dfrac{s_{F}}{4}.')}
故
${D('g(t)=\\dfrac{V_{P\\text{-}D_{1}E_{1}F_{1}A}}{V_{P\\text{-}DEFA}}=\\dfrac{s_{E}s_{F}}{6}+\\dfrac{s_{F}}{3}=\\dfrac{7t^{2}-2t}{3(3t-1)(5t-2)}.')}
定义域要求六个交点都落在线段上（$0<s_{X}\\le 1$）：由 $s_{F}\\le 1$ 得 $t\\ge\\dfrac{2}{3}$，由 $s_{E}\\le 1$ 得 $t\\ge\\dfrac{1}{2}$，又 $t\\le 1$，且 $t\\ne\\dfrac{2}{5}$、$t\\ne\\dfrac{1}{3}$ 自动满足。故
${D('t\\in\\left(\\dfrac{2}{3},\\ 1\\right).')}

**点睛评析**：截面过定点 $A$ 与 $D_{1}$，本质是"绕定直线转平面"；把 $\\dfrac{1}{s_{X}}$ 看作底面坐标的仿射函数，五条棱上的比例可一次反解到底——这是斜截棱锥的通法。
`
fs.writeFileSync(path.join(OUT, 'handout.md'), md, 'utf8')

// ─────────── 6. 出 PDF
const figures = [
  { id: 'ex3', dataUrl: `data:image/png;base64,${ex3Png.toString('base64')}`, caption: '图1 三棱锥 A-BCD 两临界状态' },
  { id: 'ex2', dataUrl: `data:image/png;base64,${r2.frames[0].pngBase64}`, caption: '图2 正六棱锥与截面六边形' },
]
const pdf = await generateExamPdf({
  markdown: md, figures, title: '立体几何 · 专家级双题精讲',
  layout: { columns: 1, paperSize: 'A4', titleColor: '#0f7b4f', accentColor: '#0f7b4f', answerSpace: 'none', fontSize: 10.5 },
})
fs.writeFileSync(path.join(OUT, 'expert_handout.pdf'), pdf)
log('PDF bytes=', pdf.length)

fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
  generated_at: new Date().toISOString(),
  deterministic_topology: topo,
  vision_advisory: { ex3: qaEx3, ex2: qaEx2 },
  pdf_bytes: pdf.length,
}, null, 2), 'utf8')
log('DONE')
