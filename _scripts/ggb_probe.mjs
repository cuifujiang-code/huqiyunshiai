/**
 * GeoGebra Web 可行性验证（线上执行）
 * Puppeteer 加载 deployggb.js → 3D applet → evalCommand → 导出 PNG
 */
import fs from 'node:fs'
import puppeteer from 'puppeteer'

const OUT = process.argv[2] || '/tmp/ggb_probe.png'
const t0 = Date.now()

const EXEC = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'
console.log('EXEC', EXEC)
const browser = await puppeteer.launch({
  executablePath: EXEC,
  headless: 'shell',
  args: [
    '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--allow-file-access-from-files',
  ],
})
const page = await browser.newPage()
page.on('console', (m) => {
  const t = m.text()
  if (/error|fail/i.test(t)) console.log('[page]', t.slice(0, 160))
})

await page.setContent(
  `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
   <div id="ggb"></div>
   <script src="https://www.geogebra.org/apps/deployggb.js"></script>
   <script>
     window.__ready = false;
     window.__err = '';
     const params = {
       appName: '3d',
       width: 800, height: 600,
       showToolBar: false, showMenuBar: false, showAlgebraInput: false,
       showResetIcon: false, enableLabelDrags: false, enableShiftDragZoom: false,
       showZoomButtons: false, capturingThreshold: 1,
       appletOnLoad: function (api) { window.api = api; window.__ready = true; }
     };
     try { new GGBApplet(params, true).inject('ggb'); } catch (e) { window.__err = String(e); }
   </script></body></html>`,
  { waitUntil: 'networkidle0', timeout: 180000 },
)

const loadMs = Date.now() - t0
let ready = false
try {
  await page.waitForFunction('window.__ready === true || window.__err !== ""', { timeout: 180000 })
  ready = await page.evaluate(() => window.__ready === true)
} catch {
  ready = false
}
console.log('APPLET_READY', ready, 'load_ms', loadMs)
if (!ready) {
  const err = await page.evaluate(() => window.__err || 'timeout')
  console.log('LOAD_FAIL', err)
  await browser.close()
  process.exit(2)
}

const result = await page.evaluate(() => {
  try {
    const cmds = [
      'A=(0,0,0)', 'B=(2,0,0)', 'C=(2,2,0)', 'D=(0,2,0)', 'P=(0,0,2)',
      'Polygon(A,B,C,D)',
      'Segment(P,A)', 'Segment(P,B)', 'Segment(P,C)', 'Segment(P,D)',
      'SetColor(Segment(P,A), 0, 0, 0)',
      'ShowLabel(A,true)', 'ShowLabel(B,true)', 'ShowLabel(C,true)',
      'ShowLabel(D,true)', 'ShowLabel(P,true)',
      'SetViewDirection((1,1,1))',
    ]
    for (const c of cmds) api.evalCommand(c)
    return { ok: true, n: api.getObjectNumber() }
  } catch (e) {
    return { ok: false, err: String(e).slice(0, 200) }
  }
})
console.log('EVAL', JSON.stringify(result))
if (!result.ok) {
  await browser.close()
  process.exit(3)
}

let png = null
try {
  png = await page.evaluate(() => api.getPNGBase64(2, false, 300))
} catch (e) {
  console.log('PNG_FAIL', String(e).slice(0, 160))
}
if (png) {
  fs.writeFileSync(OUT, Buffer.from(png, 'base64'))
  console.log('PNG_WRITTEN', OUT, fs.statSync(OUT).size, 'total_ms', Date.now() - t0)
} else {
  console.log('PNG_EMPTY')
}
await browser.close()
