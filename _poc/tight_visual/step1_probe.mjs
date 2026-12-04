/**
 * 【Tight Visual PoC · 第一步 · 探针】
 * 目标：导出 GGB 3D 真实工程 XML，看清相机/view3d 节点结构，为 XML 注入探路。
 * 不做注入，只取证：dump XML + 截图 before。
 *
 * 本地 Edge(Chromium) + puppeteer + 同源 HTTP server，规避 setContent 的 opaque origin 坑。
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

// ---------- 1) 本地同源静态服务 ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' }
const server = http.createServer((req, res) => {
  const name = (req.url || '/').split('?')[0]
  const file = path.join(__dirname, name === '/' ? 'probe.html' : name.replace(/^\//, ''))
  fs.readFile(file, (err, buf) => {
    if (err) { res.statusCode = 404; res.end('not found: ' + name); return }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream')
    res.end(buf)
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const HOST = `http://127.0.0.1:${port}`
console.log('HOST', HOST)

// ---------- 2) 启动 Edge ----------
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: true,
  args: [
    '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
  ],
})
const page = await browser.newPage()
await page.setViewport({ width: 820, height: 620, deviceScaleFactor: 1 })
page.on('console', (m) => {
  const t = m.text()
  if (/error|fail|warn/i.test(t)) console.log('[page]', t.slice(0, 200))
})
await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })

// ---------- 3) 创建 3D applet ----------
const boot = await page.evaluate(async () => {
  window.boot({ appName: '3d' })
  const t0 = Date.now()
  while (!window.__ready && !window.__err && Date.now() - t0 < 120000) {
    await new Promise((r) => setTimeout(r, 200))
  }
  return { ready: window.__ready, err: window.__err, ms: Date.now() - t0 }
})
console.log('BOOT', JSON.stringify(boot))
if (!boot.ready) {
  console.log('BOOT_FAIL', boot.err)
  await browser.close(); server.close(); process.exit(2)
}

// ---------- 4) 建一个斜三棱柱 + 读回相机 API 状态 ----------
const built = await page.evaluate(() => {
  const cmds = [
    'A=(0,0,0)', 'B=(2,0,0)', 'C=(0.6,1.4,0)',
    'A1=A+(0,0,1.6)', 'B1=B+(0,0,1.6)', 'C1=C+(0,0,1.6)',
    'Segment(A,B)', 'Segment(B,C)', 'Segment(C,A)',
    'Segment(A,A1)', 'Segment(B,B1)', 'Segment(C,C1)',
    'Segment(A1,B1)', 'Segment(B1,C1)', 'Segment(C1,A1)',
    'ShowLabel(A,true)', 'ShowLabel(B,true)', 'ShowLabel(C,true)',
    'ShowLabel(A1,true)', 'ShowLabel(B1,true)', 'ShowLabel(C1,true)',
  ]
  const fails = []
  for (const c of cmds) {
    try { if (api.evalCommand(c) === false) fails.push(c) } catch (e) { fails.push(c + ' :: ' + e.message) }
  }
  // 探测 3D API 是否有相机读写能力
  const camApi = {}
  for (const fn of ['getViewDirection', 'getProjectionMethod', 'getCameraPosition',
                    'setViewDirection', 'setProjectionMethod', 'getXML', 'setXML']) {
    camApi[fn] = typeof api[fn]
  }
  let xml = ''
  try { xml = api.getXML() || '' } catch (e) { camApi.getXMLerr = String(e) }
  return { fails, camApi, xml }
})
console.log('BUILT fails=', JSON.stringify(built.fails))
console.log('CAM_API', JSON.stringify(built.camApi))
console.log('XML_LEN', built.xml.length)

fs.writeFileSync(path.join(OUT, 'step1_3d_original.xml'), built.xml, 'utf8')

// 截图 before
const pngBefore = await page.evaluate(() => api.getPNGBase64(2, false, 300))
fs.writeFileSync(path.join(OUT, 'step1_before.png'), Buffer.from(pngBefore, 'base64'))

// ---------- 5) 打印 XML 中所有与相机/视角相关的节点 ----------
const lines = built.xml.split('\n')
const camLines = lines.filter((l) => /camera|view3|view\b|projection|angle|perspect|ortho/i.test(l))
console.log('=== CAMERA-RELATED XML LINES (' + camLines.length + ') ===')
for (const l of camLines.slice(0, 60)) console.log(l.trim().slice(0, 400))
console.log('=== XML HEAD (first 1200 chars) ===')
console.log(built.xml.slice(0, 1200))

await browser.close()
server.close()
console.log('DONE ->', OUT)
