#!/usr/bin/env node
/**
 * run_tightvisual_eval.mjs —— 引擎 B（Tight Visual 1:1）回归评测
 * =============================================================
 * 目的：任何对 tightVisual.js / tight_visual_cv.py 的改动，都必须先过这套回归，
 *      防止「修一个样张、坏另一个样张」，也防止有人为了过样本偷偷下调门槛。
 *
 * 用法（在 teacher-api 目录下）：
 *   node --env-file=../.env --env-file=../.env.local ../_eval/run_tightvisual_eval.mjs
 *   需要：PUPPETEER_EXECUTABLE_PATH（Chrome/Edge）、GGB_HOST_URL、DOUBAO_* 环境变量
 *        以及 PV_PYTHON（Python 解释器，需含 cv2）
 *
 * 判据（与 tightVisual.js 顶部常量一致，README/DECISIONS D-002）：
 *   F1 >= 0.75 且 SSIM >= 0.85 且 chamferPx <= 2.0 且 aspectDelta <= 0.06 且 accepted === true
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(__dirname, '..')
const OUT = path.join(REPO, '_eval', 'round3_acceptance', 'tightvisual_eval')
const TH = { f1: 0.75, ssim: 0.85, chamfer: 2.0, aspect: 0.06 }

const CASES = [
  { name: 'fig18_fold', file: path.join(REPO, '_eval', 'round3_fixtures', 'fig18_fold.png'), kind: 'figure',
    stem: '如图，在面积为3√3的梯形ABCD中，AD=2AB=2BC，BC∥AD，E为AD的中点。将△ABE沿BE翻折至△A1BE。' },
  { name: 'poc_prism', file: path.join(REPO, '_poc', 'tight_visual', 'out', 'original_crop3x.png'), kind: 'figure',
    stem: '斜三棱柱 ABC-A1B1C1，E、F 分别在 AC、A1B1 上，EF 为虚线辅助线。' },
  // 拍图退化矩阵（旋转 / 透视 / 模糊 / 阴影噪点）
  { name: 'photo_rot3', file: path.join(REPO, '_poc', 'tight_visual', 'out', 'photo_robustness', 'rot3.png'), kind: 'figure',
    stem: '如图，在面积为3√3的梯形ABCD中，AD=2AB=2BC，BC∥AD，E为AD的中点。将△ABE沿BE翻折至△A1BE。' },
  { name: 'photo_persp', file: path.join(REPO, '_poc', 'tight_visual', 'out', 'photo_robustness', 'persp.png'), kind: 'figure',
    stem: '如图，在面积为3√3的梯形ABCD中，AD=2AB=2BC，BC∥AD，E为AD的中点。将△ABE沿BE翻折至△A1BE。' },
  { name: 'photo_blur', file: path.join(REPO, '_poc', 'tight_visual', 'out', 'photo_robustness', 'blur_lowcontrast.png'), kind: 'figure',
    stem: '如图，在面积为3√3的梯形ABCD中，AD=2AB=2BC，BC∥AD，E为AD的中点。将△ABE沿BE翻折至△A1BE。' },
  { name: 'photo_shadow', file: path.join(REPO, '_poc', 'tight_visual', 'out', 'photo_robustness', 'shadow_noise.png'), kind: 'figure',
    stem: '如图，在面积为3√3的梯形ABCD中，AD=2AB=2BC，BC∥AD，E为AD的中点。将△ABE沿BE翻折至△A1BE。' },
]

const { tightVisualRedraw } = await import(pathToFileURL(path.join(REPO, 'teacher-api', 'server', 'paperTools', 'tightVisual.js')).href)
let closeGgb = null
try { ({ closeGgb } = await import(pathToFileURL(path.join(REPO, 'teacher-api', 'server', 'paperTools', 'ggbTextbookFigure.js')).href)) } catch { /* optional */ }

mkdirSync(OUT, { recursive: true })
const rows = []
let failed = 0
for (const c of CASES) {
  let row
  try {
    const b64 = readFileSync(c.file).toString('base64')
    const r = await tightVisualRedraw({ stem: c.stem, caption: '', imageBase64: b64, mimeType: 'image/png' })
    const m = {
      f1: Number(r.quality?.f1), ssim: Number(r.quality?.ssim),
      chamfer: Number(r.quality?.chamferPx), aspect: Number(r.quality?.aspectDelta),
    }
    const pass = r.accepted === true
      && m.f1 >= TH.f1 && m.ssim >= TH.ssim && m.chamfer <= TH.chamfer && m.aspect <= TH.aspect
    row = { name: c.name, pass, metrics: m, judge: r.quality?.judge, warnings: r.warnings || [] }
    if (!pass) failed += 1
    writeFileSync(path.join(OUT, `${c.name}_render.png`), Buffer.from(String(r.dataUrl).split(',')[1], 'base64'))
  } catch (e) {
    row = { name: c.name, pass: false, error: String(e?.message || e).slice(0, 300) }
    failed += 1
  }
  rows.push(row)
  console.log(`[${row.pass ? 'PASS' : 'FAIL'}] ${c.name}`,
    row.metrics ? `F1=${row.metrics.f1.toFixed(3)} SSIM=${row.metrics.ssim.toFixed(3)} chamfer=${row.metrics.chamfer.toFixed(2)}px aspect=${(row.metrics.aspect * 100).toFixed(2)}%` : row.error)
}
writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ thresholds: TH, rows }, null, 1))
console.log(`\n==== 汇总：${CASES.length - failed}/${CASES.length} PASS，门槛 F1>=${TH.f1} SSIM>=${TH.ssim} chamfer<=${TH.chamfer}px aspect<=${TH.aspect} ====`)
if (closeGgb) { try { await closeGgb() } catch { /* ignore */ } }
setTimeout(() => process.exit(failed ? 1 : 0), 300)
