import puppeteer from 'puppeteer'
import fs from 'node:fs'

const APP = process.argv[2] || 'classic'
const EXEC = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'

const browser = await puppeteer.launch({
  executablePath: EXEC,
  headless: 'shell',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
         '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
page.on('pageerror', (e) => console.log('[pageerror]', String(e.message).slice(0, 200)))
page.on('requestfailed', (r) => console.log('[reqfail]', r.url().slice(0, 90), r.failure()?.errorText))
page.on('console', (m) => {
  const t = m.text()
  if (m.type() === 'error') console.log('[console.error]', t.slice(0, 160))
})

const t0 = Date.now()
await page.setContent(
  `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
   <div id="ggb"></div>
   <script src="https://www.geogebra.org/apps/deployggb.js"></script>
   <script>
     window.__ready=false; window.__err=''; window.__hasLib = (typeof GGBApplet !== 'undefined');
     const params = {
       appName: '${APP}', width: 700, height: 500,
       showToolBar:false, showMenuBar:false, showAlgebraInput:false,
       showResetIcon:false, enableShiftDragZoom:false, showZoomButtons:false,
       appletOnLoad: function(api){ window.api=api; window.__ready=true; }
     };
     try {
       if (window.__hasLib) new GGBApplet(params, true).inject('ggb');
       else window.__err = 'GGBApplet undefined';
     } catch(e){ window.__err = String(e); }
   </script></body></html>`,
  { waitUntil: 'domcontentloaded', timeout: 120000 },
)

console.log('SETCONTENT_ms', Date.now() - t0)
const hasLib = await page.evaluate(() => typeof GGBApplet !== 'undefined')
console.log('HAS_GGBAPPLE', hasLib)

let ready = false
try {
  await page.waitForFunction('window.__ready === true || window.__err !== ""', { timeout: 90000 })
  ready = await page.evaluate(() => window.__ready === true)
} catch { ready = false }
console.log('READY', ready, 'total_ms', Date.now() - t0)
if (!ready) {
  console.log('ERR', await page.evaluate(() => window.__err || 'timeout'))
  const hasGgbDiv = await page.evaluate(() => document.getElementById('ggb')?.innerHTML.length || 0)
  console.log('GGB_DIV_HTML_LEN', hasGgbDiv)
  await browser.close()
  process.exit(2)
}

const r = await page.evaluate(() => {
  try {
    api.evalCommand('A=(0,0)')
    api.evalCommand('B=(2,0)')
    api.evalCommand('C=(2,2)')
    api.evalCommand('Polygon(A,B,C)')
    return { ok: true, n: api.getObjectNumber() }
  } catch (e) { return { ok: false, err: String(e).slice(0, 150) } }
})
console.log('EVAL', JSON.stringify(r))
const png = await page.evaluate(() => api.getPNGBase64(2, false, 300))
if (png) {
  fs.writeFileSync('/tmp/ggb_diag.png', Buffer.from(png, 'base64'))
  console.log('PNG_OK', fs.statSync('/tmp/ggb_diag.png').size)
}
await browser.close()
