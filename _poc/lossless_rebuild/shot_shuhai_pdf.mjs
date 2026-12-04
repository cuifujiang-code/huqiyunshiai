import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const require = createRequire(import.meta.url)
const OUT = path.join(process.cwd(), 'out_shuhai')
const puppeteer = require(path.join(process.cwd(), '../../teacher-api/node_modules/puppeteer'))

// 直接用 HTML 截图（PDF 用 puppeteer 同源渲染，效果一致且便于查看）
const b = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const p = await b.newPage()
await p.setViewport({ width: 900, height: 1300, deviceScaleFactor: 1.5 })
await p.goto(pathToFileURL(path.join(OUT, 'shuhai_model.html')).href, { waitUntil: 'networkidle2', timeout: 60000 })
await p.evaluate(() => window.scrollTo(0, 0))
await p.screenshot({ path: path.join(OUT, 'shuhai_model_full.png'), fullPage: true })
const stat = await p.evaluate(() => ({
  katex: document.querySelectorAll('.katex').length,
  aux: document.querySelectorAll('.aux-figure img').length,
  answer: document.querySelectorAll('.answer-line').length,
  comment: document.querySelectorAll('.comment-box').length,
  h: document.body.scrollHeight,
}))
console.log('SHUHAI_SHOT', JSON.stringify(stat))
await b.close()
