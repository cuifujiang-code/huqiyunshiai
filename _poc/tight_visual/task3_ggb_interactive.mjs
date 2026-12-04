/**
 * 【任务三 · GGB 3D 降维应用】
 * 用第 2 步反求出的 3D 参数，生成一个【可交互的 GGB 3D 附件】（网页旋转查看），
 * 不再塞进 PDF。导出GEOGEBRA工程文件(.ggb) + 自包含预览HTML，并实际加载验证。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const OUT = path.join(__dirname, 'out')
fs.mkdirSync(OUT, { recursive: true })

const rec = JSON.parse(fs.readFileSync(path.join(OUT, 'task3_reconstruction.json'), 'utf8'))
const P = rec.pts3d
const n = (v) => Number(v).toFixed(4)
const h = [P.A1[0] - P.A[0], P.A1[1] - P.A[1], P.A1[2] - P.A[2]]

// 边去重：同一条边不能同时属于实线/虚线（上一轮发现的 AI 绑定瑕疵）
const solid = new Set(rec.topology.solid_edges.map((e) => e.slice().sort().join('-')))
const dashedRaw = rec.topology.dashed_edges.map((e) => e.slice().sort().join('-'))
const dashed = new Set(dashedRaw)
for (const e of dashed) solid.delete(e)
const edges = [...solid].map((e) => ({ e: e.split('-'), dashed: false }))
  .concat([...dashed].map((e) => ({ e: e.split('-'), dashed: true })))
console.log('[edges] solid=', solid.size, ' dashed=', dashed.size,
  ' (deduped BB1 conflict)')

// ---------- 同源静态服务 ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.ggb': 'application/octet-stream' }
const server = http.createServer((req, res) => {
  const name = (req.url || '/').split('?')[0]
  const file = path.join(__dirname, name === '/' ? 'probe.html' : name.replace(/^\//, ''))
  fs.readFile(file, (err, buf) => {
    if (err) { res.statusCode = 404; res.end('nf'); return }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream')
    res.end(buf)
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
})
const page = await browser.newPage()
await page.setViewport({ width: 820, height: 620, deviceScaleFactor: 1 })

async function boot(cfg) {
  return await page.evaluate(async (c) => {
    window.boot(Object.assign({ appName: '3d' }, c))
    const t0 = Date.now()
    while (!window.__ready && !window.__err && Date.now() - t0 < 90000) {
      await new Promise((r) => setTimeout(r, 200))
    }
    return { ready: window.__ready, err: window.__err, ms: Date.now() - t0,
      objects: window.__ready ? api.getAllObjectNames?.() : [] }
  }, cfg)
}

await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
let b = await boot({})
console.log('[boot fresh]', JSON.stringify({ ready: b.ready, ms: b.ms, err: b.err }))
if (!b.ready) { console.log('BOOT_FAIL'); await browser.close(); server.close(); process.exit(2) }

// ---------- 用反求参数建模（顶底共享同一平移向量 h -> 真棱柱，可拖动编辑） ----------
const built = await page.evaluate(({ P, h, edges }) => {
  const n = (v) => Number(v).toFixed(4)
  const cmds = [
    `A=(${n(P.A[0])},${n(P.A[1])},${n(P.A[2])})`,
    `B=(${n(P.B[0])},${n(P.B[1])},${n(P.B[2])})`,
    `C=(${n(P.C[0])},${n(P.C[1])},${n(P.C[2])})`,
    `A1=A+(${n(h[0])},${n(h[1])},${n(h[2])})`,
    `B1=B+(${n(h[0])},${n(h[1])},${n(h[2])})`,
    `C1=C+(${n(h[0])},${n(h[1])},${n(h[2])})`,
  ]
  for (const [i, ed] of edges.entries()) {
    cmds.push(`s${i}=Segment(${ed.e[0]},${ed.e[1]})`)
    cmds.push(`ShowLabel(s${i},false)`)
    if (ed.dashed) cmds.push(`SetLineStyle(s${i},3)`)  // 3 = dashed in GGB
  }
  for (const name of ['A', 'B', 'C', 'A1', 'B1', 'C1']) cmds.push(`ShowLabel(${name},true)`)
  const fails = []
  for (const c of cmds) { try { api.evalCommand(c) } catch (e) { fails.push(c + ' :: ' + e) } }
  return { count: api.getObjectNumber(), names: api.getAllObjectNames(), fails }
}, { P, h, edges })
console.log('[build] objects=', built.count, ' names=', built.names.join(','))
if (built.fails.length) console.log('[build] failed cmds:', built.fails.slice(0, 8))

// ---------- 注入相机角（仅用于预览观感；保存的工程不写入角，避免启动超时） ----------
const cam = rec.camera
const injected = await page.evaluate(({ xAngle, zAngle }) => {
  let xml = api.getXML()
  xml = xml.replace(/(<coordSystem\b[^>]*\bxAngle=")([^"]*)("[^>]*\bzAngle=")([^"]*)(")/i,
    (m, a, _x, b, _z, c) => a + xAngle + b + zAngle + c)
  api.setXML(xml)
  return api.getXML().match(/<coordSystem\b[^>]*>/i)?.[0] || ''
}, { xAngle: cam.xAngle_deg, zAngle: cam.zAngle_deg })
console.log('[camera injected]', injected)

// 预览截图（带相机角的观感）
const previewPng = await page.evaluate(() => api.getPNGBase64(2, false, 300))
fs.writeFileSync(path.join(OUT, 'task3_ggb3d_preview.png'), Buffer.from(previewPng, 'base64'))

// ---------- 导出 GGB 工程（不含相机角，保证可加载/可旋转） ----------
const xmlSaved = await page.evaluate(() => api.getXML())
const ggbPath = path.join(OUT, 'task3_interactive_prism.ggb')
fs.writeFileSync(ggbPath, xmlSaved, 'utf8')
const b64 = Buffer.from(xmlSaved, 'utf8').toString('base64')
console.log('[saved] ggb bytes=', Buffer.byteLength(xmlSaved), ' base64=', b64.length)

// 自包含预览 HTML：内联 deployggb.js + 工程 base64，老师双击即可旋转查看
const deploy = fs.readFileSync(path.join(__dirname, 'deployggb.js'), 'utf8')
const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>斜三棱柱 · 可交互 3D 讲义附件</title>
<style>body{margin:0;font-family:system-ui,"Microsoft YaHei",sans-serif;background:#f6f8fa}header{padding:14px 20px;background:#fff;border-bottom:1px solid #e3e8ee}h1{font-size:17px;margin:0;color:#1f2937}p{font-size:13px;color:#6b7280;margin:6px 0 0}#ggb{margin:16px auto;width:800px;max-width:96vw;background:#fff;border:1px solid #e3e8ee;border-radius:8px;overflow:hidden}</style></head>
<body><header><h1>斜三棱柱 · 可交互 3D 模型（讲义增强附件）</h1><p>鼠标拖拽旋转 · 滚轮缩放 · 不使用 PDF 卷面图 · 点 A/B/C/A₁/B₁/C₁ 可拖动编辑</p></header>
<div id="ggb"></div><script>${deploy}</script><script>
new GGBApplet({appName:'3d',width:800,height:600,showToolBar:false,showMenuBar:false,
showAlgebraInput:false,showResetIcon:false,enableLabelDrags:true,enableShiftDragZoom:true,
showZoomButtons:true,showAxes:true,ggbBase64:'${b64}'},true).inject('ggb');
</script></body></html>`
fs.writeFileSync(path.join(OUT, 'task3_ggb3d_preview.html'), html, 'utf8')

// ---------- 实际加载验证：用 ggbBase64 重新启动一个 applet ----------
await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
const reloaded = await boot({ ggbBase64: b64 })
console.log('[reload saved ggb]', JSON.stringify({ ready: reloaded.ready, ms: reloaded.ms,
  err: reloaded.err, objects: (reloaded.objects || []).slice(0, 20) }))
if (reloaded.ready) {
  const shot = await page.evaluate(() => api.getPNGBase64(2, false, 300))
  fs.writeFileSync(path.join(OUT, 'task3_ggb3d_reloaded.png'), Buffer.from(shot, 'base64'))
  const ok = ['A', 'B', 'C', 'A1', 'B1', 'C1'].every((k) => reloaded.objects.includes(k))
  console.log('[VERIFY] all 6 vertices present =', ok)
}
await browser.close()
server.close()
