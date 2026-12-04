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
console.log('READY')

const report = await page.evaluate(async () => {
  const log = []
  const tryIt = (label, fn) => {
    try {
      const r = fn()
      log.push({ label, ok: true, ret: typeof r === 'undefined' ? 'undefined' : String(r).slice(0, 60) })
    } catch (e) {
      log.push({ label, ok: false, err: String(e).slice(0, 120) })
    }
  }

  api.newConstruction()
  await new Promise((r) => setTimeout(r, 150))
  api.evalCommand('A=(0,0,0)')
  api.evalCommand('B=(2,0,0)')
  api.evalCommand('C=(2,2,0)')
  api.evalCommand('Polygon(A,B,C)')

  log.push({ label: 'API_LIST', ok: true, ret: Object.keys(api).filter((k) => /axes|grid|style|point|visible/i.test(k)).join(',').slice(0, 300) })

  tryIt('setAxesVisible(false,false,false)', () => api.setAxesVisible(false, false, false))
  tryIt('setGridVisible(false)', () => api.setGridVisible(false))
  tryIt('ShowAxes(false)', () => api.evalCommand('ShowAxes(false)'))
  tryIt('ShowGrid(false)', () => api.evalCommand('ShowGrid(false)'))
  tryIt('SetPointStyle(A,0)', () => api.evalCommand('SetPointStyle(A,0)'))
  tryIt('SetPointSize(A,1)', () => api.evalCommand('SetPointSize(A,1)'))
  tryIt('SetVisibleInView(A,1,false)', () => api.evalCommand('SetVisibleInView(A,1,false)'))
  tryIt('typeOf A', () => api.getObjectType('A'))

  api.setRepaintingActive(true)
  await new Promise((r) => setTimeout(r, 400))
  return log
})

for (const r of report) console.log(JSON.stringify(r))

const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
const fs = await import('node:fs')
fs.writeFileSync('/tmp/ggb_style_probe.png', Buffer.from(b64, 'base64'))
console.log('PNG', Buffer.from(b64, 'base64').length)
await browser.close()
