/** 旧讲义全链路跑批：静态题走原图清洗，动态题走生产 GGB 三帧 + 二维码 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(__dirname, 'out')
process.env.CV_PYTHON = path.join(__dirname, '.venv/Scripts/python.exe')
process.env.PUPPETEER_EXECUTABLE_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const TOKEN = process.env.LIVE_TOKEN || ''
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }

const { classifyGeometryMode } = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/agent/geometryMode.js')).href)
const { runCvFigureTool } = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/agent/figureAgentTools.js')).href)
const { generateHandoutPdf } = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/paperTools/handoutStudioPdf.js')).href)

const manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'batch_questions.json'), 'utf8'))
const esc = (s) => String(s || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

const parts = []
parts.push('<h1>立体几何从中档到培优 · 静动双轨跑批版</h1>')
parts.push('<p>源：《立体几何中档及培优.docx》 · 静态题：原图无损清洗；动态题：GGB 3D 三关键帧 + 二维码</p>')

// ── 静态轨：真实 DOCX 题目 + 原生配图清洗 ──
parts.push('<h2>一、静态题 · 原图清洗轨</h2>')
let staticCount = 0
for (const q of manifest.slice(0, 4)) {
  const mode = classifyGeometryMode({ stem: q.stem })
  if (mode.mode === 'dynamic' || !q.images.length) continue
  const imgPath = q.images[0]
  const b64 = fs.readFileSync(imgPath).toString('base64')
  const r = runCvFigureTool('clean_overlay', {
    subject_image: 'data:image/png;base64,' + b64,
    auxiliary_lines: [],
  })
  const clean = r.cleaned_image_base64 || ''
  parts.push(`<p><strong>${esc(q.stem.slice(0, 160))}</strong></p>`)
  if (clean) parts.push(`<img src="data:image/png;base64,${clean}" alt="原图清洗配图" style="max-width:62%;max-height:58mm" />`)
  parts.push(`<p style="font-size:9pt;color:#666">路由：static · 原图拓扑保持 · CV 清洗</p>`)
  staticCount++
}
console.log('STATIC_PROCESSED =', staticCount)

// ── 动态轨：真实翻折题 → 生产 Agent Tool ──
const dyn = manifest.find((q) => classifyGeometryMode({ stem: q.stem }).mode === 'dynamic') || manifest[7]
console.log('DYNAMIC_STEM =', dyn.stem.slice(0, 100))
const res = await fetch('https://huqiyunshiai.online/api/teacher/handout/dynamic-3d', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify({ stem: dyn.stem.slice(0, 800), title: '翻折题 · 动态 3D 演示' }),
})
const j = await res.json()
if (!res.ok || !j.success) throw new Error('生产动态接口失败：' + JSON.stringify(j))
console.log('PROD_DYNAMIC =', j.mode, j.frames?.length, 'preview=', j.preview?.url?.slice(0, 80))

// 帧图取回（签名 URL 免鉴权）
const frameImgs = []
for (const f of j.frames || []) {
  const buf = Buffer.from(await (await fetch('https://huqiyunshiai.online' + f.url)).arrayBuffer())
  frameImgs.push({ angle: f.angle, data: 'data:image/png;base64,' + buf.toString('base64') })
}

// 二维码指向真实交互预览
const qrPath = path.join(OUT, 'batch_qr.png')
execFileSync(process.env.CV_PYTHON, ['-c',
  `import qrcode; qrcode.make(${JSON.stringify('https://huqiyunshiai.online' + j.preview.url)}).save(${JSON.stringify(qrPath)})`], { stdio: 'ignore' })
const qrData = 'data:image/png;base64,' + fs.readFileSync(qrPath).toString('base64')

parts.push('<h2>二、动态题 · GGB 3D 三关键帧 + 交互附件</h2>')
parts.push(`<p><strong>${esc(dyn.stem.slice(0, 240))}</strong></p>`)
parts.push('<figure class="dynamic-3d-card">')
parts.push('<div class="d3d-head"><span class="d3d-badge">动态 3D</span><span class="d3d-title">翻折过程关键帧（θ = 0° / 45° / 90°）</span></div>')
parts.push('<div class="d3d-frames">')
for (const f of frameImgs) {
  parts.push(`<div class="d3d-frame"><img src="${f.data}" alt="${f.angle}°" /><span>θ = ${f.angle}°</span></div>`)
}
parts.push('</div>')
parts.push(`<div class="d3d-foot"><span class="d3d-play">▶ 点击体验 3D 动态</span><span class="d3d-hint">扫描二维码或点击链接查看动态 3D 演示</span><img src="${qrData}" style="width:22mm;height:22mm;margin:0 0 0 auto" alt="动态演示二维码" /></div>`)
parts.push('<blockquote><p>沿折痕建立空间直角坐标系，设翻折角为 θ。两平面法向量夹角随 θ 连续变化；由 θ=45° 的中间态可读出二面角的单调区间，θ=90° 时两半平面垂直。</p></blockquote>')
parts.push('</figure>')

const html = parts.join('\n')
fs.writeFileSync(path.join(OUT, 'batch_body.html'), html, 'utf8')
const pdf = await generateHandoutPdf({ html, title: '立体几何从中档到培优 · 静动双轨跑批版', template: 'handout' })
const pdfPath = path.join(OUT, '立体几何讲义_静动双轨跑批.pdf')
fs.writeFileSync(pdfPath, pdf)
console.log('PDF_SAVED =', pdfPath, pdf.length, 'bytes')
