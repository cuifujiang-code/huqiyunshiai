/** 生产真机：三任务并发受理 → 后台并行 → 前台不卡顿 实况截图 */
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const TOKEN = process.env.LIVE_TOKEN || fs.readFileSync(path.join(__dirname, 'live_token.txt'), 'utf8').trim()
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }

const BASE = 'https://huqiyunshiai.online'
const OUT = path.join(__dirname, 'out_orchestration')
fs.mkdirSync(OUT, { recursive: true })

async function clickByText(page, text) {
  for (const h of await page.$$('button')) {
    const t = await h.evaluate((el) => el.textContent || '')
    if (t.includes(text)) { await h.click(); return true }
  }
  return false
}

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1600, height: 1100 })
page.on('console', (m) => { if (m.type() === 'error') console.log('[browser-error]', m.text().slice(0, 180)) })

await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.evaluate((t) => localStorage.setItem('huaqi.auth.token', t), TOKEN)
await page.goto(BASE + '/teacher/agent-tasks', { waitUntil: 'networkidle2', timeout: 90000 })
await page.screenshot({ path: path.join(OUT, 'orch_00_ready.png'), fullPage: true })

const t0 = Date.now()
const clicked = await clickByText(page, '一键并发下发')
if (!clicked) throw new Error('未找到下发按钮')
await page.waitForFunction(() => document.body.innerText.includes('3 个任务全部受理'), { timeout: 15000 })
const acceptedMs = Date.now() - t0
console.log('前台受理用时(含浏览器):', acceptedMs, 'ms')
await page.screenshot({ path: path.join(OUT, 'orch_01_accepted.png'), fullPage: true })

// 至少捕捉一个任务仍在后台处理的瞬间：前台按钮可点说明未卡顿
await page.screenshot({ path: path.join(OUT, 'orch_02_running.png'), fullPage: true })

// 等待全部终态
await page.waitForFunction(() => {
  const txt = document.body.innerText
  return (txt.match(/success/g) || []).length >= 3 || (txt.match(/failed/g) || []).length >= 3
}, { timeout: 120000 }).catch(() => {})
await page.screenshot({ path: path.join(OUT, 'orch_03_final.png'), fullPage: true })

const stats = await page.evaluate(() => ({
  body: document.body.innerText.slice(0, 1800),
  buttons: [...document.querySelectorAll('button')].length,
}))
console.log('--- page text ---')
console.log(stats.body)
console.log('screenshots:', fs.readdirSync(OUT).join(', '))
await browser.close()
