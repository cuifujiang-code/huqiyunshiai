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

const dbg = await page.evaluate(async () => {
  const info = {}
  api.newConstruction()
  await new Promise((r) => setTimeout(r, 150))
  for (const c of ['A=(0,0,0)', 'B=(2,0,0)', 'C=(3,1.7,0)', 'D=(1,1.7,0)', 'P=(0.6,0.6,2.2)',
                   'Polygon(A,B,C,D)', 'Segment(P,A)', 'Segment(P,B)', 'Segment(P,C)', 'Segment(P,D)']) {
    api.evalCommand(c)
  }
  // 1) 先设对象样式
  for (const nm of api.getAllObjectNames()) {
    const ty = api.getObjectType(nm)
    try {
      if (ty === 'point') { api.setPointStyle(nm, 0) }
      else if (ty === 'segment' || ty === 'polygon') {
        api.setColor(nm, 0, 0, 0)
        api.setLineThickness(nm, 3)
      }
    } catch (e) { /* ignore */ }
  }
  // 2) 最后关轴与网格
  api.setAxesVisible(false, false, false)
  api.setGridVisible(false)
  // 3) 尝试各种隐藏坐标平面的写法
  const tries = {}
  for (const expr of [
    'SetVisibleInView(xOyPlane,1,false)',
    'SetVisibleInView(xOyPlane,0,false)',
    'ShowAxes(false)',
    'ShowGrid(false)',
    'SetPlaneVisible(false)',
  ]) {
    try { tries[expr] = api.evalCommand(expr) } catch (e) { tries[expr] = 'ERR' }
  }
  info.tries = tries
  info.names = api.getAllObjectNames()

  api.setRepaintingActive(true)
  await new Promise((r) => setTimeout(r, 600))
  return info
})
console.log('NAMES', JSON.stringify(dbg.names))
console.log('TRIES', JSON.stringify(dbg.tries))

const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
fs.writeFileSync('/tmp/probe4.png', Buffer.from(b64, 'base64'))
console.log('PNG', Buffer.from(b64, 'base64').length)
await browser.close()
