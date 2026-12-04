/** 生产前端真机验收：工作台 → 插入动态 3D 演示 → 生成 → 插入卡片 → 交互弹窗 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))

const TOKEN = process.env.LIVE_TOKEN || ''
if (!TOKEN) { console.error('LIVE_TOKEN required'); process.exit(1) }
const BASE = 'https://huqiyunshiai.online'
const OUT = path.join(__dirname, 'out')
const USER = {
  id: 'a0000000-0000-4000-8000-000000009999',
  phone: '+8613800009999', email: '',
  app_metadata: { provider: 'phone', providers: ['phone'] },
  user_metadata: { role: 'teacher', phone: '+8613800009999' },
}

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
await page.setViewport({ width: 1600, height: 1000 })
page.on('console', (m) => { if (m.type() === 'error') console.log('[browser-error]', m.text().slice(0, 200)) })
page.on('response', (r) => {
  if (r.url().includes('/api/agent/artifacts')) {
    const u = new URL(r.url())
    console.log('[artifact-response]', r.status(), 'exp=' + u.searchParams.get('exp'), 'sig=' + String(u.searchParams.get('sig')).slice(0, 12), 'hasAuth=' + (r.request().headers().authorization ? 'yes' : 'no'))
  }
})

try {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.evaluate(({ token, user }) => {
    localStorage.setItem('huaqi.auth.token', token)
    localStorage.setItem('huaqi.auth.user', JSON.stringify(user))
  }, { token: TOKEN, user: USER })

  await page.goto(BASE + '/teacher/handout-studio', { waitUntil: 'networkidle2', timeout: 90000 })
  await new Promise((r) => setTimeout(r, 2500))
  await page.screenshot({ path: path.join(OUT, 'prod_ui_01_toolbar.png') })
  console.log('SHOT toolbar')

  const found = await clickByText(page, '插入动态 3D 演示')
  console.log('button found =', found)
  if (!found) throw new Error('工具栏按钮不存在')
  await page.waitForSelector('textarea', { timeout: 15000 })
  await page.type('textarea', '将正方形ABCD沿对角线AC翻折，观察翻折角θ从0°到90°的变化，求动点D的轨迹。')
  await new Promise((r) => setTimeout(r, 300))
  const gen = await clickByText(page, '生成动态演示')
  console.log('generate clicked =', gen)
  await page.waitForFunction(() => document.body.innerText.includes('生成成功'), { timeout: 180000 })
  await new Promise((r) => setTimeout(r, 800))
  await page.screenshot({ path: path.join(OUT, 'prod_ui_02_generated.png') })
  console.log('SHOT generated dialog')

  const ins = await clickByText(page, '插入讲义')
  console.log('insert clicked =', ins)
  await page.waitForSelector('.dynamic-3d-card', { timeout: 20000 })
  await page.waitForFunction(() => [...document.querySelectorAll('.dynamic-3d-card img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 20000 }).catch(() => {})
  console.log('IMG_LOADED =', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.dynamic-3d-card img')].map((i) => ({ complete: i.complete, w: i.naturalWidth, h: i.naturalHeight })))))
  await page.screenshot({ path: path.join(OUT, 'prod_ui_03_card.png') })
  const imgState = await page.evaluate(async () => {
    const imgs = [...document.querySelectorAll('.dynamic-3d-card img')]
    const rs = []
    for (const im of imgs) {
      const r = await fetch(im.src)
      rs.push({ src: im.src.slice(0, 140), status: r.status, type: r.headers.get('content-type') })
    }
    return { count: imgs.length, rs }
  })
  console.log('IMG_STATE =', JSON.stringify(imgState))
  console.log('SHOT inserted card')

  await page.click('.dynamic-3d-card .d3d-play')
  await page.waitForSelector('iframe', { timeout: 15000 })
  await new Promise((r) => setTimeout(r, 9000))
  await page.screenshot({ path: path.join(OUT, 'prod_ui_04_interactive.png') })
  console.log('SHOT interactive modal')

  const state = await page.evaluate(() => ({
    card: !!document.querySelector('.dynamic-3d-card'),
    frames: document.querySelectorAll('.dynamic-3d-card .d3d-frame img').length,
    iframe: !!document.querySelector('iframe'),
    body: document.body.innerText.slice(0, 300).replace(/\n/g, ' | '),
  }))
  console.log('STATE =', JSON.stringify(state))
} catch (e) {
  console.error('UI_FAIL', e?.message || e)
  await page.screenshot({ path: path.join(OUT, 'prod_ui_error.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  await browser.close()
}
