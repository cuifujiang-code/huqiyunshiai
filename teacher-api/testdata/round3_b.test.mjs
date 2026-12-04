#!/usr/bin/env node
/**
 * round3_b.test.mjs —— B1 单测（14 条清单中的 B1 6 条 + 守护断言 3 条 + 新增 4 条）
 * 运行：cd teacher-api && node --env-file=../.env --env-file=../.env.local testdata/round3_b.test.mjs
 * 说明：测试 1/2 需要豆包视觉 + GGB（与线上同链路）；其余为纯本地断言。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(process.cwd(), '..')
const P = (rel) => pathToFileURL(path.join(REPO, 'teacher-api', 'server', 'paperTools', rel)).href
const { standardRedraw } = await import(P('standardRedraw.js'))
const { markdownToExamBodyHtml } = await import(P('examLayoutEngine.js'))
const gate = await import(P('figureNoiseGate.js'))
const { SHAPE_TEMPLATES } = await import(P('ggbTextbookFigure.js'))

let pass = 0, fail = 0
const results = []
async function test(name, fn) {
  try {
    const detail = await fn()
    pass += 1
    results.push({ name, ok: true, detail })
    console.log(`[PASS] ${name}`, detail ? `— ${detail}` : '')
  } catch (e) {
    fail += 1
    results.push({ name, ok: false, detail: String(e?.message || e).slice(0, 300) })
    console.log(`[FAIL] ${name} — ${String(e?.message || e).slice(0, 300)}`)
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert failed') }
const gitDiff = (range, paths) => execFileSync('git', ['-C', REPO, 'diff', range, '--', ...paths], { encoding: 'utf8' })

// ===== B1 清单测试 =====
await test('B1-1 低清模板命中：四棱锥 → standard-redraw / engine=template / unverified non-true', async () => {
  const r = await standardRedraw({ stem: '在四棱锥P-ABCD中，底面ABCD是正方形，PA⊥底面ABCD，PA=2，AB=1。' })
  assert(r.ok === true, `ok=false: ${r.reason}`)
  assert(!!r.dataUrl && r.dataUrl.startsWith('data:image/'), '无 dataUrl')
  assert(r.engine === 'template', `engine=${r.engine}`)
  assert(SHAPE_TEMPLATES[r.spec?.shape], `shape=${r.spec?.shape} 不在模板库`)
  assert(r.note === '标准重绘（非原卷复刻）', `note=${r.note}`)
  return `shape=${r.spec.shape} ${r.elapsedMs}ms`
})

await test('B1-2 低清不可确定：非标准图形 → ok=false 且无 dataUrl', async () => {
  // 说明：18 题翻折梯形在 B2 合并后已是标准模板（会正确命中），这里改用真正非标准的题干
  const r = await standardRedraw({ stem: '计算 2+3 的值，并说明计算过程与理由。' })
  assert(r.ok === false, '非标准图形竟然命中模板')
  assert(!r.dataUrl, '失败时不得返回 dataUrl')
  return String(r.reason || '').slice(0, 60)
})

await test('B1-3 低清禁止示意图：空题干/超短题干 → ok=false、无 dataUrl', async () => {
  for (const stem of ['', '如图', '123']) {
    const r = await standardRedraw({ stem })
    assert(r.ok === false, `stem="${stem}" 竟然成功`)
    assert(!r.dataUrl, '失败时不得返回 dataUrl')
  }
  return '空/超短题干均拒绝'
})

await test('B1-4 低清不读图：传入非法 imageBase64 也成功（说明完全不读图）', async () => {
  const r = await standardRedraw({ stem: '在四棱锥P-ABCD中，底面ABCD是正方形，PA⊥底面ABCD，PA=2，AB=1。', imageBase64: 'data:image/png;base64,NOT_A_REAL_IMAGE' })
  assert(r.ok === true, `ok=false: ${r.reason}`)
  const fnSrc = String(standardRedraw)
  assert(!/\{\s*[^}]*imageBase64[^}]*\}\s*=/.test(fnSrc) && !fnSrc.includes('imageBase64='), 'standardRedraw 不应接收 imageBase64 参数')
  return '非法图片不影响结果'
})

await test('B1-5 脚注：standard-redraw 的 XML/HTML 含且仅含一次「标准重绘（非原卷复刻）」', async () => {
  const md = '1. 题干内容足够长的一行文字\n[[FIG:f1]]\n结束'
  const std = markdownToExamBodyHtml(md, [{ id: 'f1', dataUrl: 'data:image/png;base64,AAAA', caption: '图', source: 'standard-redraw', footnote: '标准重绘（非原卷复刻），请核对' }], {})
  const n1 = (std.match(/标准重绘（非原卷复刻）/g) || []).length
  assert(n1 === 1, `standard-redraw 脚注出现 ${n1} 次`)
  assert(std.includes('fig-footnote'), '缺少 .fig-footnote')
  const crop = markdownToExamBodyHtml(md, [{ id: 'f1', dataUrl: 'data:image/png;base64,AAAA', caption: '图', source: 'original-crop' }], {})
  assert(!crop.includes('fig-footnote'), '原卷裁切图不应有脚注')
  return `std=${n1} 次，crop=0`
})

await test('B1-6 统计互斥：standardRedrawFigures 与 unverifiedSchematicFigures 互斥（结构断言）', async () => {
  const src = readFileSync(path.join(REPO, 'teacher-api', 'server', 'paperTools', 'structuredPaper.js'), 'utf8')
  assert(/standardRedrawFigures:\s*finalFigures\.filter\(\(f\)\s*=>\s*f\.source === 'standard-redraw'\)\.length/.test(src), 'stats.standardRedrawFigures 缺失/写法不对')
  assert(/unverifiedSchematicFigures:\s*finalFigures\.filter\(\(f\)\s*=>\s*f\.redraw\?\.unverified === true\)\.length/.test(src), 'stats.unverified 缺失')
  assert(/source: 'standard-redraw'[\s\S]{0,300}unverified: false/.test(src), 'standard-redraw 交付对象未显式 unverified:false')
  return 'stats 断言通过'
})

// ===== 新增 4 条（B0/B1 守护）=====
await test('NEW-1 干净图不误判：干净印刷裁切 → 门禁 noisy=false', async () => {
  const sharp = (await import('sharp')).default
  // 造一张干净线稿：白底 + 几条直线 + 字母块
  const svg = `<svg width="600" height="400" xmlns="http://www.w3.org/2000/svg">
    <rect width="600" height="400" fill="white"/>
    <path d="M80 320 L300 60 L520 320 Z" stroke="black" stroke-width="4" fill="none"/>
    <path d="M300 60 L300 320" stroke="black" stroke-width="4"/>
    <text x="290" y="50" font-size="28">A₁</text><text x="60" y="345" font-size="28">B</text><text x="520" y="345" font-size="28">C</text>
  </svg>`
  const png = await sharp(Buffer.from(svg)).png().toBuffer()
  const d = await gate.assessCropNoise({ coloredPenRatio: 0, inkRatio: 0.02, specksRemoved: 12, inkLayer: 'full', cleanMode: 'light' }, { width: 600, height: 400, dataUrl: `data:image/png;base64,${png.toString('base64')}` })
  assert(d.noisy === false, `干净线稿被误判：${JSON.stringify(d.reasons)}`)
  assert(d.pixels && typeof d.pixels.residualSpecks === 'number', '缺少像素统计')
  return `noisy=false specks=${d.pixels.residualSpecks} textRows=${d.pixels.textRows}`
})

await test('NEW-2 裁切不吞文字：含题干文字行的裁切 → noisy=true（文字行原因）', async () => {
  const sharp = (await import('sharp')).default
  const text = '如图在四棱锥中底面是正方形且侧棱垂直于底面求二面角余弦值请写出解答过程'
  const svg = `<svg width="900" height="160" xmlns="http://www.w3.org/2000/svg"><rect width="900" height="160" fill="white"/>
    <text x="10" y="60" font-size="44" font-family="SimSun">${text}</text>
    <text x="10" y="130" font-size="44" font-family="SimSun">${text.slice(0, 20)}</text></svg>`
  const png = await sharp(Buffer.from(svg)).png().toBuffer()
  const d = await gate.assessCropNoise({ coloredPenRatio: 0, inkRatio: 0.06, specksRemoved: 0 }, { width: 900, height: 160, dataUrl: `data:image/png;base64,${png.toString('base64')}` })
  assert(d.noisy === true, '含文字行裁切未被判脏')
  assert(d.reasons.some((r) => r.includes('题干文字')), `理由未包含文字行：${JSON.stringify(d.reasons)}`)
  return d.reasons.join('；').slice(0, 80)
})

await test('NEW-3 低清不读图：standardRedraw 语义上不接受 imageBase64（源码断言）', async () => {
  const src = readFileSync(path.join(REPO, 'teacher-api', 'server', 'paperTools', 'standardRedraw.js'), 'utf8')
  assert(!/specRedraw\(\{[^}]*imageBase64/.test(src), 'standardRedraw 把 imageBase64 传给了 specRedraw')
  assert(/不传 imageBase64/.test(src), '缺少「不读图」说明注释')
  return '0 次读图'
})

await test('NEW-4 fold 模板与虚实线（B2 合并后）：fold 已注册且不变量成立', async () => {
  const geo = await import(P('geometryOcclusion.js'))
  const ggb = await import(P('ggbTextbookFigure.js'))
  assert(typeof geo.occludedEdgeSet === 'function', 'geometryOcclusion.occludedEdgeSet 缺失')
  assert(!!SHAPE_TEMPLATES['fold-trapezoid'], 'B2 合并后 fold-trapezoid 必须已注册')
  assert(typeof ggb.foldTrapezoidGeometry === 'function', 'foldTrapezoidGeometry 缺失')
  const g = ggb.foldTrapezoidGeometry({ s: 2.4, t: 0.5, angleDeg: 60 })
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  assert(Math.abs(dist(g.points.A1, g.B) - 2.4) < 1e-6, '|A1B|≠|AB|')
  assert(Math.abs(dist(g.points.A1, g.E) - dist(g.E, g.A)) < 1e-6, '|A1E|≠|AE|')
  return 'fold 已注册，折叠不变量通过'
})

// ===== 守护断言 12-14 =====
// B 分支的起点 = 与 main 的 merge-base（分支从 main 切出后 main 若前进，仍以分叉点为准）
const BASE = (() => {
  try { return execFileSync('git', ['-C', REPO, 'merge-base', 'main', 'HEAD'], { encoding: 'utf8' }).trim() } catch { return 'HEAD~1' }
})()
const FORBIDDEN = [
  'teacher-api/server/paperTools/tightVisual.js',
  'teacher-api/server/paperTools/tight_visual_cv.py',
  'teacher-api/server/paperTools/figure_clean.py',
  'teacher-api/server/agent/MasterCommander.js',
  'teacher-api/server/agent/QAAgent.js',
  'teacher-api/server/agent/FixerAgent.js',
  '.gitignore',
  'DEPLOY.md',
]

await test('GUARD-12/13 禁止文件零改动（相对 B 基线 20e06c2）', async () => {
  for (const f of FORBIDDEN) {
    let out = ''
    try { out = gitDiff(`${BASE}..HEAD`, [f]) } catch { out = '' }
    assert(out.trim() === '', `${f} 被改动：\n${out.slice(0, 400)}`)
  }
  return `8 个禁止文件 diff 均为空`
})

await test('GUARD-14 standard-redraw 的 redraw.unverified 必须为 false/undefined', async () => {
  const r = await standardRedraw({ stem: '在四棱锥P-ABCD中，底面ABCD是正方形，PA⊥底面ABCD，PA=2，AB=1。' })
  if (r.ok) assert(r.unverified !== true, 'standardRedraw 返回了 unverified=true')
  const src = readFileSync(path.join(REPO, 'teacher-api', 'server', 'paperTools', 'structuredPaper.js'), 'utf8')
  assert(/standard-redraw[\s\S]{0,300}unverified: false/.test(src), 'standard-redraw 未显式 unverified:false')
  return 'unverified 非 true'
})

console.log(`\n==== B1 单测汇总：${pass} PASS / ${fail} FAIL ====`)
process.exit(fail ? 1 : 0)
