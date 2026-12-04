import path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const puppeteer = require('E:/华祺云师AI/teacher-api/node_modules/puppeteer')

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1200, height: 1000, deviceScaleFactor: 1 })
await page.goto('file:///E:/华祺云师AI/_poc/lossless_rebuild/acceptance.html', { waitUntil: 'networkidle2', timeout: 60000 })
await new Promise((r) => setTimeout(r, 2500))
const info = await page.evaluate(() => ({
  title: document.title,
  katex: document.querySelectorAll('.katex').length,
  math: document.querySelectorAll('.math').length,
  images: document.querySelectorAll('figure img').length,
  examples: document.querySelectorAll('.example').length,
  bodyLen: document.body.innerText.length,
  // 首个例题文本
  firstEx: document.querySelector('.example')?.innerText?.slice(0, 260),
}))
console.log(JSON.stringify(info, null, 2))
await page.screenshot({ path: 'E:/华祺云师AI/_poc/lossless_rebuild/acceptance_shot_top.png' })
// 滚到第一道例题截图
await page.evaluate(() => document.querySelector('.example')?.scrollIntoView({ block: 'start' }))
await new Promise((r) => setTimeout(r, 500))
await page.screenshot({ path: 'E:/华祺云师AI/_poc/lossless_rebuild/acceptance_shot_example.png' })
await browser.close()
