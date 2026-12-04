import crypto from 'node:crypto'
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
await page.evaluate((o) => window.createGGB(o), { appName: '3d', width: 900, height: 700 })
console.log('READY')

const A = ['A=(0,0,0)', 'B=(2,0,0)', 'C=(2,2,0)', 'Polygon(A,B,C)']
const B = ['P=(0,0,0)', 'Q=(3,0,0)', 'R=(3,3,0)', 'S=(0,3,0)', 'Polygon(P,Q,R,S)']

async function render(lines, label) {
  const t = Date.now()
  const info = await page.evaluate(async (lines) => {
    api.newConstruction()
    await new Promise((r) => setTimeout(r, 200))
    for (const l of lines) api.evalCommand(l)
    api.setRepaintingActive(true)
    await new Promise((r) => setTimeout(r, 400))
    return { names: api.getAllObjectNames(), n: api.getObjectNumber() }
  }, lines)
  const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
  const buf = Buffer.from(b64, 'base64')
  const md5 = crypto.createHash('md5').update(buf).digest('hex').slice(0, 10)
  console.log(label, 'objects', info.objects ?? info.n, 'names', JSON.stringify(info.names).slice(0, 120), 'md5', md5, 'bytes', buf.length, 'ms', Date.now() - t)
  return md5
}

const m1 = await render(A, 'FIRST ')
const m2 = await render(B, 'SECOND')
console.log('DISTINCT', m1 !== m2)
await browser.close()
