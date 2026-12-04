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
  const t = (label, fn) => {
    try { out.push({ label, ret: String(fn()).slice(0, 80) }) }
    catch (e) { out.push({ label, err: String(e).slice(0, 100) }) }
  }

  api.newConstruction()
  await new Promise((r) => setTimeout(r, 150))
  for (const c of ['A=(0,0,0)', 'B=(2,0,0)', 'C=(2,2,0)', 'D=(0,2,0)', 'P=(0,0,2)',
                   'Polygon(A,B,C,D)', 'Segment(P,A)', 'Segment(P,B)', 'Segment(P,C)', 'Segment(P,D)']) {
    api.evalCommand(c)
  }

  // 关轴（已验证有效）
  t('setAxesVisible', () => api.setAxesVisible(false, false, false))
  t('setGridVisible', () => api.setGridVisible(false))

  // 点：改用 API 方法
  for (const nm of ['A', 'B', 'C', 'D', 'P']) {
    t('setPointStyle ' + nm, () => api.setPointStyle(nm, 0))
    t('evalCommand SetPointStyle ' + nm, () => api.evalCommand(`SetPointStyle(${nm},0)`))
    t('evalCommand SetColor ' + nm, () => api.evalCommand(`SetColor(${nm},0,0,0)`))
  }
  // 线：颜色 + 粗细
  for (const nm of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    t('line ' + nm, () => api.evalCommand(`SetColor(${nm},0,0,0)`))
  }
  // 尝试隐藏坐标平面
  t('SetVisibleInView xOyPlane', () => api.evalCommand('SetVisibleInView(xOyPlane,1,false)'))
  t('setVisible xOyPlane', () => api.setVisible?.('xOyPlane', false) ?? 'no-api')
  t('setLayerVisible 0', () => api.setLayerVisible?.(0, false) ?? 'no-api')

  api.setRepaintingActive(true)
  await new Promise((r) => setTimeout(r, 400))
  return out
})
for (const l of log) console.log(JSON.stringify(l))

const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
fs.writeFileSync('/tmp/ggb_style_probe2.png', Buffer.from(b64, 'base64'))
console.log('PNG', Buffer.from(b64, 'base64').length)
await browser.close()
