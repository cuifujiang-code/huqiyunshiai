import puppeteer from 'puppeteer'
import fs from 'node:fs'

const APP = process.argv[2] || 'classic'
const OUT = process.argv[3] || '/tmp/ggb_probe2.png'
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
page.on('pageerror', (e) => console.log('[pageerror]', String(e.message).slice(0, 160)))

const t0 = Date.now()
await page.goto('https://huqiyunshiai.online/ggb_host.html', { waitUntil: 'domcontentloaded', timeout: 120000 })
console.log('PAGE_LOADED', Date.now() - t0)

let ready = false
try {
  ready = await page.evaluate(
    (opts) => window.createGGB(opts).then(() => true).catch((e) => String(e)),
    { appName: APP, width: 900, height: 700, showAxes: true },
  )
} catch (e) {
  ready = String(e)
}
console.log('CREATE_RESULT', JSON.stringify(ready), 'ms', Date.now() - t0)
if (ready !== true) {
  await browser.close()
  process.exit(2)
}

const r = await page.evaluate(() => {
  try {
    const cmds = [
      'A=(0,0,0)', 'B=(2,0,0)', 'C=(2,2,0)', 'D=(0,2,0)', 'P=(0,0,2)',
      'Polygon(A,B,C,D)',
      'Segment(P,A)', 'Segment(P,B)', 'Segment(P,C)', 'Segment(P,D)',
      'SetViewDirection((1,1,1))',
    ]
    for (const c of cmds) api.evalCommand(c)
    return { ok: true, n: api.getObjectNumber() }
  } catch (e) {
    return { ok: false, err: String(e).slice(0, 180) }
  }
})
console.log('EVAL', JSON.stringify(r))

const png = await page.evaluate(() => api.getPNGBase64(2, false, 300))
if (png) {
  fs.writeFileSync(OUT, Buffer.from(png, 'base64'))
  console.log('PNG_OK', OUT, fs.statSync(OUT).size, 'total_ms', Date.now() - t0)
} else {
  console.log('PNG_EMPTY')
}
await browser.close()
