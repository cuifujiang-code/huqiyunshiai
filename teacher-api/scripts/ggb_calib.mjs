/**
 * 相机 / 投影标定：GGB 3D 的视图是 (xAngle, zAngle, scale, xZero/yZero/zZero)，
 * 不是 ViewDirection 元素。本脚本对同一立方体渲染多组参数，用于确定教材观感的组合。
 */
import fs from 'node:fs'
import puppeteer from 'puppeteer'

const CHROME = '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'
const OUT = '/tmp/ggbcalib'
fs.mkdirSync(OUT, { recursive: true })

const CMDS = [
  'A=(0,0,0)', 'B=(2,0,0)', 'C=(2,2,0)', 'D=(0,2,0)',
  'A1=(0,0,2)', 'B1=(2,0,2)', 'C1=(2,2,2)', 'D1=(0,2,2)',
  's1=Segment(A,B)', 's2=Segment(B,C)', 's3=Segment(C,D)', 's4=Segment(D,A)',
  's5=Segment(A,A1)', 's6=Segment(B,B1)', 's7=Segment(C,C1)', 's8=Segment(D,D1)',
  's9=Segment(A1,B1)', 's10=Segment(B1,C1)', 's11=Segment(C1,D1)', 's12=Segment(D1,A1)',
]

const VARIANTS = [
  { tag: 'p1_a35_z-58', proj: '1', xAngle: 35, zAngle: -58, center: true },
  { tag: 'p0_a35_z-58', proj: '0', xAngle: 35, zAngle: -58, center: true },
  { tag: 'p1_a25_z-65', proj: '1', xAngle: 25, zAngle: -65, center: true },
  { tag: 'p1_a45_z-50', proj: '1', xAngle: 45, zAngle: -50, center: true },
  { tag: 'p2_a35_z-58', proj: '2', xAngle: 35, zAngle: -58, center: true },
]

function patchView(xml, v, scale) {
  let x = xml
  x = x.replace(/<evSettings\b[^>]*\/>/, (m) => m.replace(/\baxes="[^"]*"/, 'axes="false"').replace(/\bgrid="[^"]*"/, 'grid="false"'))
  x = x.replace(/<axis\b[^>]*\/>/g, (m) => m.replace(/\bshow="[^"]*"/, 'show="false"').replace(/\bshowNumbers="[^"]*"/, 'showNumbers="false"'))
  x = x.replace(/<plate\b[^>]*\/>/g, '<plate show="false"/>')
  x = x.replace(/<projection\b[^>]*\/>/, `<projection type="${v.proj}"/>`)
  const cz = v.center ? '1' : '-1.5'
  x = x.replace(/<coordSystem\b[^>]*\/>/, v.center
    ? `<coordSystem xZero="1" yZero="1" zZero="${cz}" scale="${scale}" xAngle="${v.xAngle}" zAngle="${v.zAngle}"/>`
    : `<coordSystem xZero="0" yZero="0" zZero="${cz}" scale="${scale}" xAngle="${v.xAngle}" zAngle="${v.zAngle}"/>`)
  return x
}

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.setViewport({ width: 620, height: 620, deviceScaleFactor: 2 })
await page.goto('https://huqiyunshiai.online/ggb_host.html', { waitUntil: 'domcontentloaded' })

const base = await page.evaluate(async (cmds) => {
  const api = await window.createGGB({ appName: '3d', width: 620, height: 620, showAxes: false })
  for (const c of cmds) api.evalCommand(c)
  for (const n of ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12']) {
    api.setColor(n, 0, 0, 0); api.setLineThickness(n, 5)
  }
  await new Promise((r) => setTimeout(r, 300))
  return api.getXML()
}, CMDS)

console.log('base xml len', base.length, '| has coordSystem', /<coordSystem/.test(base))

for (const v of VARIANTS) {
  const png = await page.evaluate(async ({ xml, v, scale }) => {
    const patch = (x) => {
      let s = x
      s = s.replace(/<evSettings\b[^>]*\/>/, (m) => m.replace(/\baxes="[^"]*"/, 'axes="false"').replace(/\bgrid="[^"]*"/, 'grid="false"'))
      s = s.replace(/<axis\b[^>]*\/>/g, (m) => m.replace(/\bshow="[^"]*"/, 'show="false"'))
      s = s.replace(/<plate\b[^>]*\/>/g, '<plate show="false"/>')
      s = s.replace(/<projection\b[^>]*\/>/, `<projection type="${v.proj}"/>`)
      s = s.replace(/<coordSystem\b[^>]*\/>/, `<coordSystem xZero="1" yZero="1" zZero="1" scale="${scale}" xAngle="${v.xAngle}" zAngle="${v.zAngle}"/>`)
      return s
    }
    api.setXML(patch(xml))
    await new Promise((r) => setTimeout(r, 700))
    return api.getPNGBase64(2, false, 300)
  }, { xml: base, v, scale: 130 })
  fs.writeFileSync(`${OUT}/${v.tag}.png`, Buffer.from(png, 'base64'))
  console.log('saved', v.tag, Buffer.from(png, 'base64').length)
}

// 读回验证：setXML 后 XML 是否保留参数
const back = await page.evaluate(async () => api.getXML())
const tag = (back.match(/<coordSystem[^>]*>/) || [''])[0]
const proj = (back.match(/<projection[^>]*>/) || [''])[0]
console.log('readback coordSystem:', tag)
console.log('readback projection :', proj)
await browser.close()
