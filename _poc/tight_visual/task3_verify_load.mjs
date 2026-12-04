/** 验证三种 GGB 3D 附件加载方式，找出可交付的自包含方案 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const OUT = path.join(__dirname, 'out')

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.ggb': 'application/octet-stream' }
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

const zipB64 = fs.readFileSync(path.join(OUT, 'task3_interactive_prism_zip.b64.txt'), 'utf8')
const candidates = [
  { tag: 'zip_base64', cfg: { appName: '3d', ggbBase64: zipB64 } },
  { tag: 'zip_filename', cfg: { appName: '3d', filename: '/out/task3_interactive_prism_zip.ggb' } },
  { tag: 'rawxml_filename', cfg: { appName: '3d', filename: '/out/task3_interactive_prism.ggb' } },
]
for (const c of candidates) {
  await page.goto(HOST + '/probe.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const r = await page.evaluate(async (cfg) => {
    window.boot(cfg)
    const t0 = Date.now()
    while (!window.__ready && !window.__err && Date.now() - t0 < 45000) await new Promise((r) => setTimeout(r, 200))
    const names = window.__ready ? (api.getAllObjectNames?.() || []) : []
    const png = window.__ready ? api.getPNGBase64(2, false, 300) : null
    return { ready: window.__ready, err: window.__err, ms: Date.now() - t0, names, png }
  }, c.cfg)
  console.log(`[${c.tag}] ready=${r.ready} ms=${r.ms} err=${r.err} objects=${r.names.length} names=${r.names.slice(0, 12).join(',')}`)
  if (r.ready) fs.writeFileSync(path.join(OUT, `task3_verify_${c.tag}.png`), Buffer.from(r.png, 'base64'))
}
await browser.close(); server.close()
