import fs from 'node:fs'
import puppeteer from 'puppeteer'

const EXEC = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'

const browser = await puppeteer.launch({
  executablePath: EXEC,
  headless: 'shell',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
         '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1000, height: 800 })
await page.goto('https://huqiyunshiai.online/ggb_host.html', { waitUntil: 'domcontentloaded' })
await page.evaluate((o) => window.createGGB(o), { appName: '3d', width: 900, height: 700, showAxes: false })

const log = await page.evaluate(async () => {
  const out = []
  const t = (l, fn) => { try { out.push({ l, r: String(fn()).slice(0, 70) }) } catch (e) { out.push({ l, e: String(e).slice(0, 90) }) } }

  api.newConstruction()
  await new Promise((r) => setTimeout(r, 150))
  for (const c of ['A=(0,0,0)', 'B=(2,0,0)', 'C=(3,1.7,0)', 'D=(1,1.7,0)', 'P=(0.6,0.6,2.2)',
                   'Polygon(A,B,C,D)', 'Segment(P,A)', 'Segment(P,B)', 'Segment(P,C)', 'Segment(P,D)']) {
    api.evalCommand(c)
  }
  api.setAxesVisible(false, false, false)
  api.setGridVisible(false)
  for (const nm of ['A', 'B', 'C', 'D', 'P']) api.setPointStyle(nm, 0)
  // 用 API 方法设颜色/线宽（而非 evalCommand）
  const names = api.getAllObjectNames()
  for (const nm of names) {
    const ty = api.getObjectType(nm)
    if (ty === 'segment' || ty === 'polygon') {
      t('setColor ' + nm, () => api.setColor(nm, 0, 0, 0))
      t('setLineThickness ' + nm, () => api.setLineThickness(nm, 3))
    }
  }
  api.setRepaintingActive(true)
  await new Promise((r) => setTimeout(r, 500))
  return out
})
for (const l of log) console.log(JSON.stringify(l))

// 白底 vs 透明底
const opaque = await page.evaluate(() => api.getPNGBase64(2, false, 300))
const transp = await page.evaluate(() => api.getPNGBase64(2, true, 300))
fs.writeFileSync('/tmp/probe3_opaque.png', Buffer.from(opaque, 'base64'))
fs.writeFileSync('/tmp/probe3_transparent.png', Buffer.from(transp, 'base64'))
console.log('OPAQUE', Buffer.from(opaque, 'base64').length, 'TRANSPARENT', Buffer.from(transp, 'base64').length)
await browser.close()
