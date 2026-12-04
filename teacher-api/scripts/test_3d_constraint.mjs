import puppeteer from 'puppeteer'
const browser = await puppeteer.launch({
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH
    || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell',
  headless: 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.goto('https://huqiyunshiai.online/ggb_host.html', { waitUntil: 'domcontentloaded' })
const r = await page.evaluate(async () => {
  await new Promise((res) => {
    window.createGGB({ appName: '3d', width: 600, height: 600, showAxes: false }, res)
  })
  const log = []
  const cmd = (c) => { const ok = api.evalCommand(c); if (!ok) log.push('FAIL: ' + c); return ok }

  // 19 浙江三棱柱：∠ABC=90°, ∠BAC=30°, A₁A=A₁C=AC, 平面 A₁ACC₁⊥底面
  cmd('A=(0,0,0)')
  cmd('AB=2')
  cmd('B=(AB,0,0)')
  // 直角在 B：BC ⊥ BA，∠BAC=30° → BC = AB*tan30°
  cmd('C=(AB, AB*tan(pi/6), 0)')
  // A₁ 在 AC 中垂面上且 A₁A=AC，高度 = AC*sin60°
  cmd('M=Midpoint(A,C)')
  cmd('AC=Distance(A,C)')
  cmd('A1=(x(M), y(M), AC*sin(pi/3))')
  cmd('B1=B+(A1-A)')
  cmd('C1=C+(A1-A)')

  const pts = {}
  for (const n of ['A', 'B', 'C', 'A1', 'B1', 'C1', 'M']) {
    try {
      pts[n] = [
        Number(api.getXcoord(n).toFixed(4)),
        Number(api.getYcoord(n).toFixed(4)),
        Number(api.getZcoord(n).toFixed(4)),
      ]
    } catch (e) { pts[n] = 'ERR' }
  }
  const d = {
    AB: api.getValue ? api.getValue('AB') : null,
    AC: api.getValue ? api.getValue('AC') : null,
  }
  return { log, pts, d, objs: api.getAllObjectNames().slice(0, 20) }
})
console.log(JSON.stringify(r, null, 1))
await browser.close()
