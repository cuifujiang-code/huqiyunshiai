/**
 * GeoGebra 资源本地化：拦截 2D / 3D 实际请求，落盘镜像
 * 输出：/tmp/ggb_mirror/<相对路径>
 */
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer'

const EXEC = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'
const ROOT = '/tmp/ggb_mirror'
const BASE = 'https://www.geogebra.org/apps/'

fs.rmSync(ROOT, { recursive: true, force: true })
fs.mkdirSync(ROOT, { recursive: true })

const saved = new Map()

async function captureFor(appName) {
  const browser = await puppeteer.launch({
    executablePath: EXEC,
    headless: 'shell',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
           '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1000, height: 800 })

  page.on('response', async (res) => {
    const url = res.url()
    if (!url.startsWith(BASE)) return
    const rel = url.slice(BASE.length).split('?')[0]
    if (!rel || rel.endsWith('/')) return
    const target = path.join(ROOT, rel)
    if (saved.has(target)) return
    try {
      const buf = await res.buffer()
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, buf)
      saved.set(target, buf.length)
    } catch { /* ignore */ }
  })

  await page.goto('https://huqiyunshiai.online/ggb_host.html', { waitUntil: 'domcontentloaded', timeout: 120000 })
  try {
    await page.evaluate((opts) => window.createGGB(opts).then(() => true).catch(() => false),
      { appName, width: 900, height: 700 })
  } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 4000))
  await browser.close()
  console.log('CAPTURED_AFTER', appName, 'files', saved.size)
}

await captureFor('classic')
await captureFor('3d')

let total = 0
for (const n of saved.values()) total += n
console.log('FILES', saved.size, 'BYTES', total, 'MB', (total / 1048576).toFixed(1))
