/**
 * 【第一步补充】验证 ggbBase64 启动参数能否直接携带含相机角的 3D 工程 XML。
 * 若可行 → 架构可用「一次 inject 加载带相机工程」，无需 setXML 二次回灌。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const sharp = (() => { try { return require(path.join(__dirname, '../../teacher-api/node_modules/sharp')) } catch { return null } })()
const OUT = path.join(__dirname, 'out'); fs.mkdirSync(OUT, { recursive: true })

const origXml = fs.readFileSync(path.join(OUT, 'step1_3d_original.xml'), 'utf8')
function mutate(xml, xAngle, zAngle, projection) {
  return xml
    .replace(/(<coordSystem\b[^>]*\bxAngle=")([^"]*)("[^>]*\bzAngle=")([^"]*)(")/i,
      (m, a, _x, b, _z, c) => a + xAngle + b + zAngle + c)
    .replace(/(<projection\b[^>]*\btype=")([^"]*)(")/i, (m, a, _p, c) => a + projection + c)
}
const xmlTilt = mutate(origXml, 55, -25, 0)
const b64 = Buffer.from(xmlTilt, 'utf8').toString('base64')

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' }
const server = http.createServer((req, res) => {
  const name = (req.url || '/').split('?')[0]
  const file = path.join(__dirname, name === '/' ? 'probe.html' : name.replace(/^\//, ''))
  fs.readFile(file, (e, b) => { if (e) { res.statusCode = 404; res.end('nf'); return } res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream'); res.end(b) })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
})
const page = await browser.newPage()
await page.setViewport({ width: 820, height: 620, deviceScaleFactor: 1 })
await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })

const boot = await page.evaluate(async (b64) => {
  window.boot({ appName: '3d', ggbBase64: b64 })
  const t0 = Date.now()
  while (!window.__ready && !window.__err && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 200))
  return { ready: window.__ready, err: window.__err, ms: Date.now() - t0 }
}, b64)
console.log('BOOT_WITH_GGGBASE64', JSON.stringify(boot))
if (!boot.ready) { console.log('FAIL', boot.err); await browser.close(); server.close(); process.exit(2) }

const r = await page.evaluate(() => {
  const xml = api.getXML()
  const coord = xml.match(/<coordSystem\b[^>]*>/i)?.[0] || ''
  const n = api.getObjectNumber()
  return { png: api.getPNGBase64(2, false, 300), coord, n }
})
console.log('READBACK coord =', r.coord, '| objects =', r.n)
const buf = Buffer.from(r.png, 'base64')
fs.writeFileSync(path.join(OUT, 'step1_D_base64_tilt.png'), buf)
console.log('PNG bytes', buf.length)

if (sharp) {
  const a = fs.readFileSync(path.join(OUT, 'step1_B_tilt.png'))
  const [ra, rd] = await Promise.all([sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true }), sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true })])
  let changed = 0, sum = 0, n = ra.data.length / ra.info.channels, ch = ra.info.channels
  for (let i = 0; i < n; i++) { let d = 0; for (let c = 0; c < ch; c++) d += Math.abs(ra.data[i * ch + c] - rd.data[i * ch + c]); sum += d; if (d > 24) changed++ }
  console.log('DIFF B(setXML tilt) vs D(base64 tilt)', JSON.stringify({ changedPct: +(100 * changed / n).toFixed(2), meanAbsDiff: +(sum / n).toFixed(2) }))
}
await browser.close(); server.close()
console.log('DONE')
