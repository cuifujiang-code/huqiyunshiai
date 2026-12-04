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
await page.evaluate((o) => window.createGGB(o), { appName: 'classic', width: 900, height: 700, showAxes: false })

const t0 = Date.now()
const r = await page.evaluate(async () => {
  api.newConstruction()
  await new Promise((r) => setTimeout(r, 120))
  // 斜二测投影（教辅标准画法）：x 水平，y 斜 45° 压缩 0.5，z 竖直
  const K = 0.5, C = Math.SQRT1_2
  const P3 = { A: [0, 0, 0], B: [2, 0, 0], C: [2, 2, 0], D: [0, 2, 0], P: [0, 0, 2.2] }
  const proj = ([x, y, z]) => [x + y * K * C, y * K * C + z]
  for (const [n, v] of Object.entries(P3)) {
    const [px, py] = proj(v)
    api.evalCommand(`${n}=(${px.toFixed(4)},${py.toFixed(4)})`)
  }
  // 可见棱实线
  // 不命名，避免线段名被当作标签显示
  for (const s of ['A,B', 'B,C', 'P,A', 'P,B', 'P,C', 'C,D', 'D,A', 'P,D']) {
    const [a, b] = s.split(',')
    api.evalCommand(`Segment(${a},${b})`)
  }
  // 不可见棱改虚线：取最后创建的三个线段对象
  const segs = api.getAllObjectNames().filter((n) => api.getObjectType(n) === 'segment')
  const hidden = segs.slice(-3)
  for (const nm of hidden) { try { api.setLineStyle(nm, 1) } catch (e) {} }
  // 视图收紧，让图形充满画面
  api.setCoordSystem(-0.8, 3.6, -0.8, 3.2)

  for (const nm of api.getAllObjectNames()) {
    const t = api.getObjectType(nm)
    if (t === 'point') {
      // 点缩到 1px（几乎不可见）但保留标签——隐藏对象会连字母一起消失
      try { api.setPointSize(nm, 1) } catch (e) {}
      try { api.setColor(nm, 0, 0, 0) } catch (e) {}
      try { api.setLabelVisible(nm, true) } catch (e) {}
    }
    else if (t === 'segment') {
      api.setLineThickness(nm, 4); api.setColor(nm, 0, 0, 0)
      try { api.setLabelVisible(nm, false) } catch (e) {}
    }
  }
  api.setAxesVisible(false, false)
  api.setGridVisible(false)
  api.setRepaintingActive(true)
  await new Promise((r) => setTimeout(r, 350))
  return { names: api.getAllObjectNames() }
})
console.log('NAMES', JSON.stringify(r.names), 'ms', Date.now() - t0)
const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
fs.writeFileSync('/tmp/ggb_2d_solid.png', Buffer.from(b64, 'base64'))
console.log('PNG', Buffer.from(b64, 'base64').length)
await browser.close()
