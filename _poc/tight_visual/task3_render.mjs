/**
 * 【任务三 · 渲染验证】用 GGB 2D classic 把 CV提点+AI拓扑 渲染成复刻图，
 * 与优化器投影对齐校验。GGB 走本地同源 server（规避 opaque origin + 中文路径坑）。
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

const rec = JSON.parse(fs.readFileSync(path.join(OUT, 'task3_reconstruction.json'), 'utf8'))
// 优化器像素坐标 y 向下；GGB 坐标系 y 向上 -> 翻转 y 使复刻图与原图同向
const raw = rec.pts2d
const pts = Object.fromEntries(Object.entries(raw).map(([n, p]) => [n, [p[0], -p[1]]]))

// 用投影点算视图 bbox
const xs = Object.values(pts).map(p => p[0]), ys = Object.values(pts).map(p => p[1])
const xmin = Math.min(...xs), xmax = Math.max(...xs), ymin = Math.min(...ys), ymax = Math.max(...ys)
const side = Math.max(xmax - xmin, ymax - ymin) * 1.36
const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2
const view = { xmin: cx - side / 2, xmax: cx + side / 2, ymin: cy - side / 2, ymax: cy + side / 2 }

const solid = rec.topology.solid_edges.map(e => [e[0], e[1]])
const dashed = rec.topology.dashed_edges.map(e => [e[0], e[1]])

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' }
const server = http.createServer((req, res) => {
  const name = (req.url || '/').split('?')[0]
  if (name === '/') {
    res.setHeader('Content-Type', MIME['.html'])
    res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
      <div id="ggb"></div><script src="/deployggb.js"></script><script>
      window.__ready=false; window.api=null;
      window.boot=function(){ new GGBApplet({
        appName:'classic', width:660, height:660, showToolBar:false, showMenuBar:false,
        showAlgebraInput:false, showAxes:false, showGrid:false,
        appletOnLoad:function(api){ window.api=api; window.__ready=true; }
      },true).inject('ggb'); };
      </script></body></html>`)
    return
  }
  const file = path.join(__dirname, name.replace(/^\//, ''))
  fs.readFile(file, (e, b) => {
    if (e) { res.statusCode = 404; res.end('nf'); return }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream'); res.end(b)
  })
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']
})
const page = await browser.newPage()
await page.setViewport({ width: 700, height: 700 })
await page.goto(HOST, { waitUntil: 'domcontentloaded', timeout: 60000 })

const result = await page.evaluate(async ({ pts, solid, dashed, view }) => {
  window.boot()
  const t0 = Date.now()
  while (!window.__ready && Date.now() - t0 < 120000) await new Promise(r => setTimeout(r, 200))
  if (!window.api) return { err: 'applet fail' }
  const api = window.api
  api.setAxesVisible(false, false)
  api.setGridVisible(false)
  const r4 = v => Math.round(v * 10000) / 10000
  for (const [n, p] of Object.entries(pts)) api.evalCommand(`${n}=(${r4(p[0])},${r4(p[1])})`)
  const key = (a,b) => [a,b].sort().join('|')
  const dashSet = new Set(dashed.map(e => key(e[0],e[1])))
  let si = 0
  for (const [a,b] of solid) {
    if (!pts[a] || !pts[b] || dashSet.has(key(a,b))) continue
    api.evalCommand(`s${++si}=Segment(${a},${b})`)
    api.setColor(`s${si}`,0,0,0); api.setLineThickness(`s${si}`,5)
    api.setLabelVisible(`s${si}`,false); api.setLabelStyle(`s${si}`,0)
  }
  let hi = 0
  for (const [a,b] of dashed) {
    if (!pts[a] || !pts[b]) continue
    api.evalCommand(`h${++hi}=Segment(${a},${b})`)
    api.setColor(`h${hi}`,0,0,0); api.setLineThickness(`h${hi}`,4)
    api.setLineStyle(`h${hi}`,1); api.setLabelVisible(`h${hi}`,false); api.setLabelStyle(`h${hi}`,0)
  }
  for (const n of Object.keys(pts)) {
    api.setColor(n,0,0,0); api.setPointSize(n,4); api.setPointStyle(n,0)
    api.setLabelStyle(n,0); api.setLabelVisible(n,true)
  }
  api.setCoordSystem(view.xmin, view.xmax, view.ymin, view.ymax)
  await new Promise(r => setTimeout(r, 500))
  return { png: api.getPNGBase64(2, false, 300), xml: api.getXML(), si, hi }
}, { pts, solid, dashed, view })

if (result.err) { console.log('ERR', result.err); await browser.close(); server.close(); process.exit(2) }
fs.writeFileSync(path.join(OUT, 'task3_ggb_render.png'), Buffer.from(result.png, 'base64'))
fs.writeFileSync(path.join(OUT, 'task3_ggb_render.ggb'), Buffer.from(''), 'utf8')
console.log('rendered: solid=' + result.si + ' dashed=' + result.hi)
console.log('PNG bytes', fs.statSync(path.join(OUT, 'task3_ggb_render.png')).size)
console.log('DONE')
await browser.close()
server.close()
