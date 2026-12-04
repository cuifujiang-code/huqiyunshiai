/**
 * 【Tight Visual PoC · 第一步 · 生死关】
 * 验证：修改 GGB 3D 工程 XML 的 <coordSystem xAngle/zAngle> 与 <projection type>，
 *       经 api.setXML() 回灌后，视角是否真的改变。
 *
 * 三种注入姿态都测：
 *   A) baseline     xAngle=20  zAngle=-60  proj=0
 *   B) tilt         xAngle=55  zAngle=-25  proj=0
 *   C) perspective  xAngle=20  zAngle=-60  proj=1
 * 输出：三张 PNG + 逐像素差异统计 + 回读 XML 确认参数落地。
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

const OUT = path.join(__dirname, 'out')
fs.mkdirSync(OUT, { recursive: true })

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' }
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
console.log('HOST', HOST)

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await puppeteer.launch({
  executablePath: EDGE, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader',
         '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
})
const page = await browser.newPage()
await page.setViewport({ width: 820, height: 620, deviceScaleFactor: 1 })
page.on('console', (m) => { const t = m.text(); if (/error|fail/i.test(t)) console.log('[page]', t.slice(0, 180)) })
await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })

const boot = await page.evaluate(async () => {
  window.boot({ appName: '3d' })
  const t0 = Date.now()
  while (!window.__ready && !window.__err && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 200))
  return { ready: window.__ready, err: window.__err, ms: Date.now() - t0 }
})
console.log('BOOT', JSON.stringify(boot))
if (!boot.ready) { console.log('BOOT_FAIL', boot.err); await browser.close(); server.close(); process.exit(2) }

// 建构造 + 拿原始 XML
const origXml = await page.evaluate(() => {
  const cmds = [
    'A=(0,0,0)', 'B=(2,0,0)', 'C=(0.6,1.4,0)',
    'A1=A+(0,0,1.6)', 'B1=B+(0,0,1.6)', 'C1=C+(0,0,1.6)',
    'Segment(A,B)', 'Segment(B,C)', 'Segment(C,A)',
    'Segment(A,A1)', 'Segment(B,B1)', 'Segment(C,C1)',
    'Segment(A1,B1)', 'Segment(B1,C1)', 'Segment(C1,A1)',
  ]
  for (const c of cmds) { try { api.evalCommand(c) } catch (e) {} }
  return api.getXML()
})

function mutateXml(xml, { xAngle, zAngle, projection }) {
  let out = xml
  const coordRe = /(<coordSystem\b[^>]*\bxAngle=")([^"]*)("[^>]*\bzAngle=")([^"]*)(")/i
  const coordRe2 = /(<coordSystem\b[^>]*\bzAngle=")([^"]*)("[^>]*\bxAngle=")([^"]*)(")/i
  if (xAngle != null || zAngle != null) {
    let hit = false
    out = out.replace(coordRe, (m, a, oldX, b, oldZ, c) => {
      hit = true
      return a + (xAngle ?? oldX) + b + (zAngle ?? oldZ) + c
    })
    if (!hit) out = out.replace(coordRe2, (m, a, oldZ, b, oldX, c) => {
      hit = true
      return a + (zAngle ?? oldZ) + b + (xAngle ?? oldX) + c
    })
    if (!hit) console.log('WARN: coordSystem xAngle/zAngle 未命中')
  }
  if (projection != null) {
    const projRe = /(<projection\b[^>]*\btype=")([^"]*)(")/i
    let hit = false
    out = out.replace(projRe, (m, a, _old, c) => { hit = true; return a + projection + c })
    if (!hit) console.log('WARN: projection type 未命中')
  }
  return out
}

function readBack(xml) {
  const c = xml.match(/<coordSystem\b[^>]*>/i)?.[0] || ''
  const p = xml.match(/<projection\b[^>]*>/i)?.[0] || ''
  return { coord: c, proj: p }
}
console.log('ORIG', JSON.stringify(readBack(origXml)))

const vars = [
  { tag: 'A_baseline', xAngle: 20, zAngle: -60, projection: 0 },
  { tag: 'B_tilt',     xAngle: 55, zAngle: -25, projection: 0 },
  { tag: 'C_persp',    xAngle: 20, zAngle: -60, projection: 1 },
]

async function capture(tag, xml) {
  const r = await page.evaluate(async (xml) => {
    try { api.setXML(xml) } catch (e) { return { err: String(e) } }
    await new Promise((res) => setTimeout(res, 800))
    let back = ''
    try { back = api.getXML() } catch (e) { back = 'ERR ' + String(e) }
    const png = api.getPNGBase64(2, false, 300)
    return { png, back }
  }, xml)
  if (r.err) { console.log(tag, 'SETXML_ERR', r.err); return null }
  const buf = Buffer.from(r.png, 'base64')
  fs.writeFileSync(path.join(OUT, `step1_${tag}.png`), buf)
  console.log(tag, 'PNG bytes', buf.length, '| back', JSON.stringify(readBack(r.back)))
  return buf
}

const shots = {}
for (const v of vars) {
  const xml = mutateXml(origXml, v)
  shots[v.tag] = await capture(v.tag, xml)
}

// 逐像素差异（A vs B, A vs C）
async function diff(tagA, tagB) {
  const a = shots[tagA], b = shots[tagB]
  if (!a || !b) return null
  if (!sharp) return { note: 'sharp 缺失，跳过像素统计' }
  const [ra, rb] = await Promise.all([
    sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ])
  if (ra.info.width !== rb.info.width || ra.info.height !== rb.info.height) return { note: '尺寸不同' }
  let changed = 0, sum = 0, n = ra.data.length / ra.info.channels
  const ch = ra.info.channels
  for (let i = 0; i < n; i++) {
    let d = 0
    for (let c = 0; c < ch; c++) d += Math.abs(ra.data[i * ch + c] - rb.data[i * ch + c])
    sum += d
    if (d > 24) changed++
  }
  return { changedPixels: changed, totalPixels: n, changedPct: +(100 * changed / n).toFixed(2), meanAbsDiff: +(sum / n).toFixed(2) }
}
console.log('DIFF A_vs_B(tilt)    ', JSON.stringify(await diff('A_baseline', 'B_tilt')))
console.log('DIFF A_vs_C(persp)   ', JSON.stringify(await diff('A_baseline', 'C_persp')))

await browser.close()
server.close()
console.log('DONE ->', OUT)
