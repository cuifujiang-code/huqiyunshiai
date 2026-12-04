/** 用项目已有 puppeteer 给 20 题灰度验收页截真机截图。 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', 'teacher-api')
const puppeteer = await import(pathToFileURL(path.join(ROOT, 'node_modules/puppeteer/lib/esm/puppeteer/puppeteer.js')).href)

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const browser = await puppeteer.launch({
  headless: true,
  executablePath: EDGE,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1480, height: 1100, deviceScaleFactor: 1.5 })
const htmlUrl = pathToFileURL(path.join(HERE, 'gray_out/gray_report.html')).href
await page.goto(htmlUrl, { waitUntil: 'networkidle0', timeout: 60000 })
await page.screenshot({ path: path.join(HERE, 'gray_out/gray_report_full.png'), fullPage: true })
// 首屏特写
await page.screenshot({ path: path.join(HERE, 'gray_out/gray_report_top.png') })
console.log('[SHOT] saved gray_report_full.png / gray_report_top.png')
await browser.close()
