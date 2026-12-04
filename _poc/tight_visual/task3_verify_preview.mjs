/** 最终验收：直接打开自包含预览 HTML，确认 GGB 3D 加载并截图 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.ggb': 'application/octet-stream' }
const server = http.createServer((q, r) => {
  const name = (q.url || '/').split('?')[0]
  const file = path.join(__dirname, name === '/' ? 'probe.html' : name.replace(/^\//, ''))
  fs.readFile(file, (e, b) => {
    if (e) { r.statusCode = 404; r.end('nf'); return }
    r.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream')
    r.end(b)
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
})
const page = await browser.newPage()
await page.setViewport({ width: 900, height: 720, deviceScaleFactor: 1 })
await page.goto(HOST + '/out/task3_ggb3d_preview.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
await new Promise((r) => setTimeout(r, 18000))
const info = await page.evaluate(() => ({
  title: document.title,
  canvas: document.querySelectorAll('canvas').length,
  applet: typeof window.ggbApplet !== 'undefined',
  appDiv: !!document.getElementById('ggb'),
}))
console.log('PREVIEW_HTML', JSON.stringify(info))
await page.screenshot({ path: path.join(__dirname, 'out/task3_preview_html_screenshot.png') })
await browser.close(); server.close()
