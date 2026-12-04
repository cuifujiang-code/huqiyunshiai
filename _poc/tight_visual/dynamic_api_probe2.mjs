/** 探测 GGB API：动画/标签/相机相关方法名与实际效果 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const server = http.createServer((q, r) => {
  const n = (q.url || '/').split('?')[0]
  const f = path.join(__dirname, n === '/' ? 'probe.html' : n.replace(/^\//, ''))
  fs.readFile(f, (e, b) => { if (e) { r.statusCode = 404; r.end('nf'); return } r.setHeader('Content-Type', n.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8'); r.end(b) })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage(); await page.setViewport({ width: 820, height: 620 })
await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.evaluate(async () => { window.boot({ appName: '3d' }); const t0 = Date.now(); while (!window.__ready && Date.now() - t0 < 90000) await new Promise((r) => setTimeout(r, 200)) })
const r = await page.evaluate(() => {
  const keys = Object.keys(api).filter((k) => /anim|label|visible|coord|view|zoom|projection|axis|axes/i.test(k)).sort()
  const checks = {}
  const names = ['A', 'B', 'C']
  for (const c of ['A=(0,0,0)', 'B=(1,0,0)', 'C=(0,1,0)', 'theta=0°', 'Slider(theta,0°,90°,1°)']) api.evalCommand(c)
  for (const fn of ['setAnimating', 'setLabelVisible', 'setVisible', 'setCoords', 'setCoordSystem', 'setViewDirection', 'setProjection', 'showAxes', 'setAxesVisible']) {
    checks[fn] = typeof api[fn]
  }
  let animResult = null
  try { animResult = api.getAllObjectNames().map(n=>{try{api.setAnimating(n,true);return [n,String(api.isAnimating(n))]}catch(e){return [n,'err']}}) } catch (e) { animResult = String(e) }
  let labelResult = null
  try { labelResult = String(api.setLabelVisible('A', true)) } catch (e) { labelResult = String(e) }
  let coordResult = null
  try { coordResult = String(api.setCoordSystem(0, 0, 0, 140)) } catch (e) { coordResult = String(e) }
  let axesResult = null
  try { axesResult = String(api.setAxesVisible(false)) } catch (e) { axesResult = String(e) }
  const animState = { running: String(api.isAnimationRunning?.()) }
  const xml = api.getXML()
  return { keys, checks, animResult, labelResult, coordResult, axesResult, animState,
    coordTag: xml.match(/<coordSystem\b[^>]*>/i)?.[0] || '',
    sliderTag: (xml.match(/<slider[^>]*>/gi) || []).slice(0, 3),
    animTag: (xml.match(/<animation\b[^>]*>/gi) || []).slice(0, 3) }
})
console.log(JSON.stringify(r, null, 2).slice(0, 8000))
await browser.close(); server.close()
