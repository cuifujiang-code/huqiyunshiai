/** 验收：动态 GGB 自包含预览 HTML 是否真的可加载并带滑动条动画 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const OUT = path.join(__dirname, 'out')
const server = http.createServer((q, r) => {
  const name = (q.url || '/').split('?')[0]
  const file = path.join(OUT, name === '/' ? 'dynamic_fold_preview.html' : name.replace(/^\//, ''))
  fs.readFile(file, (e, b) => { if (e) { r.statusCode = 404; r.end('nf'); return } r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.end(b) })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const HOST = `http://127.0.0.1:${server.address().port}`
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage()
await page.setViewport({ width: 920, height: 760, deviceScaleFactor: 1 })
await page.goto(HOST + '/dynamic_fold_preview.html', { waitUntil: 'domcontentloaded', timeout: 60000 })
await new Promise((r) => setTimeout(r, 15000))
const info = await page.evaluate(() => {
  const api = window.ggbApplet
  let theta = null, animating = null, objects = 0, running = null
  try {
    theta = api.getValueString?.('theta') || api.getValueString?.('α') || null
    animating = api.isAnimating?.('α') ?? null
    objects = api.getObjectNumber?.() || 0
    running = api.isAnimationRunning?.() ?? null
  } catch { /* noop */ }
  return { title: document.title, canvases: document.querySelectorAll('canvas').length,
    hasApplet: !!api, theta, animating, objects, running }
})
console.log('DYNAMIC_PREVIEW', JSON.stringify(info))
await page.screenshot({ path: path.join(OUT, 'dynamic_fold_preview_screenshot.png'), fullPage: true })
await browser.close(); server.close()
