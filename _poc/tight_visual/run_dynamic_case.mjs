/** 任务四：真实翻折题 → 自动识别 → 动态GGB → 三关键帧讲义 → 网页交互截图 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const puppeteer = require(path.join(__dirname, '../../teacher-api/node_modules/puppeteer'))
const OUT = path.join(__dirname, 'out')

async function main() {
  const { classifyGeometryMode } = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/agent/geometryMode.js')).href)
  const { makeDynamicGgb, makeDynamicHandoutHtml } = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/paperTools/dynamicGgb.js')).href)

  const question = {
    stem: '如图，将正方形 ABCD 沿对角线 AC 翻折，使点 D 离开原平面，设翻折角为 θ（0°≤θ≤90°）。当 θ=45° 时，求异面直线 BD 与 AC 所成的角，并说明翻折过程中 BD 的变化规律。',
    analysis: '翻折过程中点 D 绕折痕 AC 连续旋转，属于动态几何问题。',
  }

  // 1) 自动识别
  const route = classifyGeometryMode(question)
  console.log('[任务一 模式识别]', JSON.stringify({ mode: route.mode, dynamic: route.dynamic, score: route.score, signals: route.signals.map((s) => s.keyword) }))
  if (route.mode !== 'dynamic') { console.error('路由失败：应识别为动态题'); process.exit(2) }

  // 2) 动态 GGB + 三关键帧
  const result = await makeDynamicGgb({
    geometry_constraints: {
      vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
      hinge: ['A', 'C'],
      moving_points: ['D'],
      faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
    },
    dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
    keyframes: [0, 45, 90],
  })
  console.log('[任务二 GGB]', JSON.stringify({ ggbBytes: result.ggbBuffer.length,
    frames: result.frames.map((f) => `${f.angle}°:${Math.round(f.pngBase64.length / 1024)}KB`),
    objects: result.diagnostics.objects, animation: result.diagnostics.built.animation,
    fails: result.diagnostics.built.fails }))

  fs.writeFileSync(path.join(OUT, 'dynamic_fold.ggb'), result.ggbBuffer)
  fs.writeFileSync(path.join(OUT, 'dynamic_fold_preview.html'), result.previewHtml, 'utf8')
  for (const f of result.frames) fs.writeFileSync(path.join(OUT, `dynamic_fold_${f.angle}.png`), Buffer.from(f.pngBase64, 'base64'))

  // 3) 二维码（本地相对链接，PoC 演示用）
  const PY = path.join(__dirname, '.venv/Scripts/python.exe')
  const previewUrl = './dynamic_fold_preview.html'
  let qrDataUrl = ''
  try {
    const b64 = execFileSync(PY, ['-c', `import qrcode,io,base64,sys
img=qrcode.make(sys.argv[1]); buf=io.BytesIO(); img.save(buf,format='PNG')
print(base64.b64encode(buf.getvalue()).decode())`, previewUrl], { encoding: 'utf8' }).trim()
    qrDataUrl = `data:image/png;base64,${b64}`
    console.log('[二维码] generated', b64.length, 'chars')
  } catch (e) { console.log('[二维码] skip:', String(e).slice(0, 160)) }

  const handoutHtml = makeDynamicHandoutHtml({
    title: '动态几何专题：正方形沿对角线的翻折',
    stem: question.stem,
    frames: result.frames,
    previewUrl,
    qrDataUrl,
  })
  const handoutPath = path.join(OUT, 'dynamic_fold_handout.html')
  fs.writeFileSync(handoutPath, handoutHtml, 'utf8')

  // 4) 讲义截图 + PDF
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
  await page.goto('file:///' + handoutPath.replace(/\\/g, '/'), { waitUntil: 'load', timeout: 60000 })
  await page.screenshot({ path: path.join(OUT, 'dynamic_fold_handout.png'), fullPage: true })
  await page.pdf({ path: path.join(OUT, 'dynamic_fold_handout.pdf'), format: 'A4', printBackground: true })
  console.log('[任务三 讲义] saved handout html/png/pdf')
  await browser.close()
  console.log('DONE')
}

main().catch((e) => { console.error('FATAL', e); process.exit(2) })
