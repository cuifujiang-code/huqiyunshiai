/** 探针：GGB 3D 中 Slider + Rotate(点, 角, 轴) 是否可用 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' }
const server = http.createServer((q, r) => {
  const n = (q.url || '/').split('?')[0]
  const f = path.join(__dirname, n === '/' ? 'probe.html' : n.replace(/^\//, ''))
  fs.readFile(f, (e, b) => { if (e) { r.statusCode = 404; r.end('nf'); return } r.setHeader('Content-Type', MIME[path.extname(f)] || 'application/octet-stream'); r.end(b) })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage(); await page.setViewport({ width: 820, height: 620 })
await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
const boot = await page.evaluate(async () => { window.boot({ appName: '3d' }); const t0 = Date.now(); while (!window.__ready && Date.now() - t0 < 90000) await new Promise((r) => setTimeout(r, 200)); return { ready: window.__ready, ms: Date.now() - t0 } })
console.log('BOOT', JSON.stringify(boot))
const r = await page.evaluate(() => {
  const cmds = [
    'A=(-1,-1,0)', 'C=(1,1,0)', 'D=(-1,1,0)',
    'h=Line(A,C)',
    'theta=45°',
    'Slider(theta,0°,90°,1°)',
    'Dp=Rotate(D,theta,h)',
    'Segment(A,C)', 'Segment(A,D)', 'Segment(C,D)', 'Segment(A,Dp)', 'Segment(C,Dp)', 'Segment(D,Dp)',
  ]
  const out = []
  for (const c of cmds) {
    let ok = false, err = ''
    try { ok = api.evalCommand(c) !== false } catch (e) { err = String(e) }
    out.push({ cmd: c, ok, err })
  }
  const names = api.getAllObjectNames()
  const info = {}
  for (const k of ['theta', 'h', 'Dp', 'D']) {
    try { info[k] = { type: api.getObjectType(k), value: api.getValueString(k), visible: api.isVisible(k) } } catch (e) { info[k] = { err: String(e) } }
  }
  const xml = api.getXML()
  return { out, names, info, sliderTags: (xml.match(/<slider[^>]*>/gi) || []).slice(0, 5), angleTag: (xml.match(/<command[^>]*theta[^>]*>/gi) || []).slice(0, 5) }
})
console.log(JSON.stringify(r, null, 2).slice(0, 6000))
for (const deg of [0, 45, 90]) {
  const v = await page.evaluate((d) => {
    api.evalCommand(`theta=${d}°`)
    return { theta: api.getValueString('theta'), Dp: api.getValueString('Dp') }
  }, deg)
  console.log('ANGLE', deg, JSON.stringify(v))
}
await browser.close(); server.close()
