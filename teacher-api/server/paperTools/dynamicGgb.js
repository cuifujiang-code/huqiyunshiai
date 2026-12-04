/**
 * dynamicGgb.js —— 【动静双轨几何引擎 · 动态轨】
 * ------------------------------------------------------------------
 * 输入几何约束 + 动态参数 → GGB 3D 滑动条模型（ZIP .ggb）+ 关键帧 PNG + 自包含预览 HTML。
 * 真实调用 GeoGebra，不伪造动画。滑动条驱动 Rotate(point, theta, hingeLine)。
 *
 * 契约：makeDynamicGgb({geometry_constraints, dynamic_params, keyframes})
 *   → { ggbBuffer, frames:[{angle,pngBase64}], previewHtml, commands, diagnostics }
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer'
import JSZip from 'jszip'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const EDGE = process.env.PUPPETEER_EXECUTABLE_PATH
  || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : undefined)

function findDeployScript() {
  const candidates = [
    process.env.GGB_DEPLOY_PATH,
    path.resolve(__dirname, '../../public/ggb/deployggb.js'),
    path.resolve(__dirname, '../../../public/ggb/deployggb.js'),
    path.resolve(__dirname, '../../../_poc/tight_visual/deployggb.js'),
  ].filter(Boolean)
  for (const p of candidates) if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8')
  return null
}

const HOST_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#fff}#ggb{width:100%;height:100%}
/* 代数区三层封杀之一：任何 GGB 代数面板 DOM 都不允许显示 */
#ggb .AlgebraView,#ggb .algebraView,#ggb [class*="AlgebraView"],#ggb [id*="algebraView"],
#ggb [class*="algebra-input"],#ggb [id*="algebraInput"]{display:none!important;visibility:hidden!important;width:0!important}
</style></head>
<body><div id="ggb"></div><script src="/deployggb.js"></script><script>
window.__ready=false; window.__err=''; window.api=null;
window.hideGgbAlgebra=function(api){
  try{ api.setPerspective('T') }catch(e){}
  try{ api.setAlgebraViewVisible && api.setAlgebraViewVisible(false) }catch(e){}
};
window.boot=function(cfg){
  window.__ready=false; window.__err=''; window.api=null;
  var p={appName:'3d',width:800,height:600,showToolBar:false,showMenuBar:false,
    showAlgebraInput:false,showAlgebraView:false,showSpreadsheetView:false,showPropertiesView:false,
    showResetIcon:false,showZoomButtons:false,showAxes:true,language:'zh',
    appletOnLoad:function(api){window.api=api;window.hideGgbAlgebra(api);window.__ready=true;}};
  Object.keys(cfg||{}).forEach(function(k){p[k]=cfg[k]});
  try{new GGBApplet(p,true).inject('ggb')}catch(e){window.__err=String(e)}
};
</script></body></html>`

async function startLocalServer() {
  let deploy = findDeployScript()
  if (!deploy) {
    const r = await fetch('https://www.geogebra.org/apps/deployggb.js', { signal: AbortSignal.timeout(20000) })
    deploy = await r.text()
  }
  const server = http.createServer((req, res) => {
    const name = (req.url || '/').split('?')[0]
    if (name === '/deployggb.js') {
      res.statusCode = 200; res.setHeader('Content-Type', 'application/javascript; charset=utf-8'); res.end(deploy); return
    }
    res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(HOST_HTML)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}

const DEFAULT_GEOMETRY = {
  vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
  hinge: ['A', 'C'],
  moving_points: ['D'],
  faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
}
const DEFAULT_DYNAMIC = { name: 'theta', min: 0, max: 90, step: 1, default: 0 }

function buildCommands(geometry, dyn) {
  const v = geometry.vertices || DEFAULT_GEOMETRY.vertices
  const hinge = geometry.hinge || DEFAULT_GEOMETRY.hinge
  const moving = geometry.moving_points || DEFAULT_GEOMETRY.moving_points
  const faces = geometry.faces || DEFAULT_GEOMETRY.faces
  const alias = Object.fromEntries(moving.map((p) => [p, `${p}Rot`]))
  // 动点显示名：默认沿用原名（避免图上出现 "DRot" 这类机械命名被视觉审查判为多余顶点）；
  // 可通过 geometry.moving_labels 指定翻折后的新名（如 { D: "D'" }）。
  const movingLabels = geometry.moving_labels || {}
  const cmds = []
  for (const [name, p] of Object.entries(v)) cmds.push(`${name}=(${p.map((x) => Number(x)).join(',')})`)
  cmds.push(`h=Line(${hinge[0]},${hinge[1]})`)
  cmds.push(`${dyn.name}=${dyn.default}°`)
  cmds.push(`Slider(${dyn.name},${dyn.min}°,${dyn.max}°,${dyn.step}°)`)
  for (const p of moving) {
    cmds.push(`${alias[p]}=Rotate(${p},${dyn.name},h)`)
    const label = movingLabels[p] !== undefined ? String(movingLabels[p]) : ''
    if (label) {
      // 3 = CAPTION：把对象显示名改成指定标签，机械名 DRot 不再出现在画面上
      cmds.push(`SetCaption(${alias[p]},"${label.replace(/"/g, '\\"')}")`)
      cmds.push(`SetLabelMode(${alias[p]},3)`)
    } else {
      // 未指定则直接隐藏动点标签，避免出现 DRot
      cmds.push(`SetLabelMode(${alias[p]},0)`)
    }
  }
  const fixedFaces = faces.fixed || []
  const movingFaces = (faces.moving || []).map((f) => f.map((n) => alias[n] || n))
  for (const f of fixedFaces) cmds.push(`Polygon(${f.join(',')})`)
  for (const f of movingFaces) cmds.push(`Polygon(${f.join(',')})`)
  const edges = new Set()
  for (const f of [...fixedFaces, ...movingFaces]) {
    for (let i = 0; i < f.length; i++) edges.add([f[i], f[(i + 1) % f.length]].sort().join('-'))
  }
  for (const p of moving) edges.add([p, alias[p]].sort().join('-'))
  for (const e of edges) { const [a, b] = e.split('-'); cmds.push(`s_${a}_${b}=Segment(${a},${b})`) }
  return { cmds, alias }
}

function makePreviewHtml(ggbBuffer) {
  const b64 = ggbBuffer.toString('base64')
  let deploy = findDeployScript()
  const script = deploy
    ? `<script>${deploy}</script>`
    : `<script src="https://www.geogebra.org/apps/deployggb.js"></script>`
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>动态几何 3D 演示</title>
<style>body{margin:0;background:#f5f7fa;font-family:system-ui,"Microsoft YaHei",sans-serif}
header{padding:14px 20px;background:#fff;border-bottom:1px solid #e3e8ee}
h1{font-size:17px;margin:0}p{font-size:13px;color:#6b7280;margin:6px 0 0}
#ggb{width:800px;max-width:96vw;height:600px;margin:16px auto;background:#fff;border:1px solid #e3e8ee;border-radius:8px;overflow:hidden}
.ctrl{max-width:800px;margin:12px auto 0;background:#fff;border:1px solid #e3e8ee;border-radius:8px;padding:12px 16px;display:flex;align-items:center;gap:12px}
.ctrl input[type=range]{flex:1}.ctrl button{padding:6px 14px;border:0;border-radius:5px;background:#2563eb;color:#fff;cursor:pointer}
#thetaVal{font-weight:bold;min-width:48px;color:#2563eb}
/* 代数区三层封杀之二：预览页内不出现任何代码块/变量名列表 */
#ggb .AlgebraView,#ggb .algebraView,#ggb [class*="AlgebraView"],#ggb [id*="algebraView"],
#ggb [class*="algebra-input"],#ggb [id*="algebraInput"]{display:none!important;visibility:hidden!important;width:0!important}
</style></head>
<body><header><h1>动态几何 · 可交互 3D 演示</h1><p>拖动下方 θ 滑动条观察连续翻折；可旋转、缩放；点击顶点可拖动编辑。</p></header>
<div class="ctrl"><span>翻折角 θ</span><input id="thetaRange" type="range" min="0" max="90" step="1" value="0"/><span id="thetaVal">0°</span><button id="playBtn">自动播放</button></div>
<div id="ggb"></div>${script}<script>
var gg=null, timer=null;
function setTheta(v){ try{ gg && gg.evalCommand('theta='+v+'°'); document.getElementById('thetaVal').textContent=v+'°' }catch(e){} }
function hideAlgebra(api){
  try{ api.setPerspective('T') }catch(e){}
  try{ api.setAlgebraViewVisible && api.setAlgebraViewVisible(false) }catch(e){}
}
new GGBApplet({appName:'3d',width:800,height:600,showToolBar:false,showMenuBar:false,
showAlgebraInput:false,showAlgebraView:false,showSpreadsheetView:false,showPropertiesView:false,
showResetIcon:false,showZoomButtons:true,showAxes:true,language:'zh',ggbBase64:'${b64}',
appletOnLoad:function(api){gg=api;hideAlgebra(api);setTimeout(function(){hideAlgebra(api)},300);setTheta(0)}},true).inject('ggb');
document.getElementById('thetaRange').addEventListener('input',function(e){ if(timer){clearInterval(timer);timer=null} setTheta(e.target.value) });
document.getElementById('playBtn').addEventListener('click',function(){
  if(timer){clearInterval(timer);timer=null;this.textContent='自动播放';return}
  this.textContent='暂停'; var r=document.getElementById('thetaRange');
  timer=setInterval(function(){var v=parseInt(r.value,10)+1;if(v>90)v=0;r.value=v;setTheta(v)},90);
});
</script></body></html>`
}

/** 生成动态 GGB 工程 + 关键帧 + 预览 HTML */
export async function makeDynamicGgb({
  geometry_constraints = DEFAULT_GEOMETRY,
  dynamic_params = DEFAULT_DYNAMIC,
  keyframes = [0, 45, 90],
  camera = { xAngle: 38, zAngle: -62, scale: 145 },
  include_preview = true,
} = {}) {
  const dyn = { ...DEFAULT_DYNAMIC, ...(dynamic_params || {}) }
  const geo = { ...DEFAULT_GEOMETRY, ...(geometry_constraints || {}) }
  const { cmds, alias } = buildCommands(geo, dyn)
  const { server, url } = await startLocalServer()
  let browser
  try {
    browser = await puppeteer.launch({
      executablePath: EDGE, headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle',
        '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
    })
    const page = await browser.newPage()
    await page.setViewport({ width: 900, height: 720, deviceScaleFactor: 1 })
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    const boot = await page.evaluate(async (cfg) => {
      window.boot(cfg)
      const t0 = Date.now()
      while (!window.__ready && !window.__err && Date.now() - t0 < 90000) await new Promise((r) => setTimeout(r, 200))
      return { ready: window.__ready, err: window.__err, ms: Date.now() - t0 }
    }, {})
    if (!boot.ready) throw new Error(`GGB 3D applet 初始化失败：${boot.err || 'timeout'}`)

    const built = await page.evaluate(({ cmds, alias }) => {
      const fails = []
      for (const c of cmds) {
        // ShowLabel 命令在部分 3D 版本返回 false，但 setLabelVisible 可用；不算致命失败
        try { if (api.evalCommand(c) === false && !c.startsWith('ShowLabel(')) fails.push(c) } catch (e) { if (!c.startsWith('ShowLabel(')) fails.push(`${c} :: ${e}`) }
      }
      const labelNames = new Set(['A', 'B', 'C', 'D', ...Object.values(alias)])
      for (const n of api.getAllObjectNames()) {
        try { api.setLabelVisible(n, labelNames.has(n)) } catch { /* noop */ }
      }
      // Slider(theta,...) 实际生成的可动画对象名可能是 α 而不是 theta，自动探测
      let sliderLabel = null
      for (const n of api.getAllObjectNames()) {
        try {
          api.setAnimating(n, true)
          if (api.isAnimating(n)) { sliderLabel = n; break }
          api.setAnimating(n, false)
        } catch { /* noop */ }
      }
      if (sliderLabel) { api.setAnimating(sliderLabel, false); api.setAnimating(sliderLabel, true) }
      const animation = sliderLabel ? `enabled:${sliderLabel}` : 'unsupported'
      return { objects: api.getAllObjectNames(), fails, animation, sliderLabel }
    }, { cmds, alias })

    // 相机与坐标轴：setViewDirection 在 3D 不可用，只能走 XML coordSystem 注入
    const camApplied = await page.evaluate(({ cam, labelNames }) => {
      try {
        let xml = api.getXML()
        // 只改 <euclidianView3D> 内部的 3D 相机；外层 2D coordSystem 不能动
        xml = xml.replace(/<euclidianView3D\b[^>]*>([\s\S]*?)<\/euclidianView3D>/i, (block) => {
          return block
            .replace(/<coordSystem\b[^>]*\/>/i,
              `<coordSystem xZero="0" yZero="0" zZero="0" scale="${cam.scale}" xAngle="${cam.xAngle}" zAngle="${cam.zAngle}"/>`)
            .replace(/<evSettings\b([^>]*)axes="true"/i, '<evSettings$1axes="false"')
            .replace(/<axis\b([^>]*)show="true"/gi, '<axis$1show="false"')
            .replace(/<plate show="true"/i, '<plate show="false"')
        })
        api.setXML(xml)
        // 代数区三层封杀之三：3D 应用用 T 视角保留画板（G 会切到 2D 并清空画布），并隐藏代数面板
        try { api.setPerspective('T') } catch (e) {}
        try { api.setAlgebraViewVisible && api.setAlgebraViewVisible(false) } catch (e) {}
        const keep = new Set(labelNames)
        for (const n of api.getAllObjectNames()) {
          try { api.setLabelVisible(n, keep.has(n)) } catch { /* noop */ }
        }
        return (api.getXML().match(/<euclidianView3D\b[^>]*>([\s\S]*?)<\/euclidianView3D>/i) || [''])[0]
          .match(/<coordSystem\b[^>]*>/i)?.[0] || ''
      } catch (e) { return String(e) }
    }, { cam: camera, labelNames: ['A', 'B', 'C', 'D', ...Object.values(alias)] })

    const frames = []
    for (const angle of keyframes) {
      const pngBase64 = await page.evaluate(async ({ name, angle }) => {
        try { api.stopAnimation() } catch { /* noop */ }
        api.evalCommand(`${name}=${angle}°`)
        await new Promise((r) => setTimeout(r, 260))
        return api.getPNGBase64(2, false, 300)
      }, { name: dyn.name, angle: Number(angle) })
      frames.push({ angle: Number(angle), pngBase64 })
    }

    await page.evaluate(({ name, angle }) => { api.evalCommand(`${name}=${angle}°`) },
      { name: dyn.name, angle: Number(dyn.default) })
    const xml = await page.evaluate(() => api.getXML())
    const zip = new JSZip()
    zip.file('mimetype', 'application/vnd.geogebra.file')
    zip.file('geogebra.xml', xml)
    const ggbBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

    return {
      ggbBuffer,
      frames,
      previewHtml: include_preview ? makePreviewHtml(ggbBuffer) : null,
      commands: cmds,
      diagnostics: { boot, built, alias, objects: built.objects.length, slider: true, camera: camApplied },
    }
  } finally {
    if (browser) await browser.close()
    server.close()
  }
}

/** 讲义 HTML：三关键帧 + 动态演示说明（二维码由调用方注入 data URL） */
export function makeDynamicHandoutHtml({ title, stem, frames, previewUrl = '#', qrDataUrl = '' } = {}) {
  const figs = (frames || []).map((f) => `<figure>
    <img src="data:image/png;base64,${f.pngBase64}" alt="翻折角 ${f.angle}°"/>
    <figcaption>θ = ${f.angle}°</figcaption></figure>`).join('')
  const qr = qrDataUrl ? `<img class="qr" src="${qrDataUrl}" alt="动态演示二维码"/>` : ''
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  body{font-family:"Microsoft YaHei",serif;max-width:860px;margin:32px auto;color:#111;line-height:1.75}
  h1{font-size:24px;border-bottom:2px solid #2563eb;padding-bottom:10px}
  .stem{background:#f6f8fb;padding:14px 18px;border-radius:6px}
  .frames{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:22px 0}
  figure{margin:0;border:1px solid #e3e8ee;border-radius:6px;background:#fff;text-align:center}
  figure img{width:100%;display:block}
  figcaption{font-size:14px;padding:8px;color:#374151;font-weight:bold}
  .cta{background:#eff6ff;padding:12px 16px;border-radius:6px;display:flex;align-items:center;gap:14px}
  .qr{width:78px;height:78px}
  </style></head><body><h1>${title || '动态几何讲义'}</h1>
  <div class="stem">${stem || ''}</div>
  <div class="frames">${figs}</div>
  <div class="cta">${qr}<div><b>扫描二维码或点击链接查看动态 3D 演示</b><br/>
  <a href="${previewUrl}">${previewUrl}</a></div></div>
  </body></html>`
}

export default { makeDynamicGgb, makeDynamicHandoutHtml }
