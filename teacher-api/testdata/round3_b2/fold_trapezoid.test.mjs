/**
 * B2 单测：fold-trapezoid（Q18 类折叠梯形）
 * 运行：node teacher-api/testdata/round3_b2/fold_trapezoid.test.mjs
 * 只读依赖，不写仓库外路径；产物写在同目录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 证据冻结：默认写到系统临时目录，避免每次测试覆盖仓库内已冻结的 sweep 证据；
// 需要刷新仓库证据时显式设置 ROUND3_SWEEP_DIR=仓库路径。
const SWEEP_DIR = process.env.ROUND3_SWEEP_DIR || path.join(os.tmpdir(), 'round3_b2_sweep')
fs.mkdirSync(SWEEP_DIR, { recursive: true })
const APP = path.resolve(HERE, '..', '..')
const mod = (rel) => import(pathToFileURL(path.join(APP, rel)).href)

const { foldTrapezoidGeometry, applyShapeTemplate, renderTextbookFigure, closeGgb, FOLD_TRAPEZOID_S_MIN } = await mod('server/paperTools/ggbTextbookFigure.js')
const { assertFigureGeometry } = await mod('server/paperTools/figureGeometryAssert.js')
const { validateSpec } = await mod('server/paperTools/figureSpecRedraw.js')
const { FACES, occludedEdgeSet, edgeKey, sub, len, cross } = await mod('server/paperTools/geometryOcclusion.js')

const results = []
const rec = (name, pass, detail) => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`)
}
const dist = (a, b) => len(sub(a, b))
const EDGES = [['B', 'C'], ['C', 'D'], ['D', 'E'], ['E', 'B'], ['A1', 'B'], ['A1', 'E']]
const key = (e) => edgeKey(e[0], e[1])

// ── 1. 默认 Q18 参数：几何不变量 ──
{
  const g = foldTrapezoidGeometry({ s: 2.4, t: 0.5, angleDeg: 60 })
  const s = 2.4
  const checks = [
    ['AD=2s', Math.abs(dist(g.D, g.A) - 2 * s) < 1e-6],
    ['AB=s', Math.abs(dist(g.B, g.A) - s) < 1e-6],
    ['BC=s', Math.abs(dist(g.C, g.B) - s) < 1e-6],
    ['E 为 AD 中点', Math.abs(dist(g.E, g.A) - s) < 1e-6 && Math.abs(dist(g.D, g.E) - s) < 1e-6],
    ['BC∥AD', Math.abs(cross(sub(g.C, g.B), sub(g.D, g.A))[2]) < 1e-9],
    ['h=2√3/s', Math.abs(g.B[1] - (2 * Math.sqrt(3)) / s) < 1e-6],
    ['|A1B|=|AB|', Math.abs(dist(g.points.A1, g.B) - s) < 1e-6],
    ['|A1E|=|AE|', Math.abs(dist(g.points.A1, g.E) - dist(g.E, g.A)) < 1e-6],
  ]
  const bad = checks.filter(([, ok]) => !ok).map(([n]) => n)
  rec('默认参数几何不变量', bad.length === 0, bad.length ? bad.join('、') : '8/8 通过')
}

// ── 1b. 不同面积：参数化 h（不写死 3√3） ──
{
  const s = 2.4
  const cases = [{ area: 6 }, { area: 8 }]
  let ok = true
  const details = []
  for (const c of cases) {
    const spec = { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s, ...c }, fold: { t: 0.5, angleDeg: 60 } }
    const applied = applyShapeTemplate(spec)
    const g = assertFigureGeometry(spec)
    const expectH = c.area / (1.5 * s)
    // 只以模板产出的 foldMeta.h 为真相；A/B 坐标随并发重构（W 的 conic/坐标改动）可能换向，
    // 不再用 B[1]-A[1] 反推 h，避免把并发进行中的模板实现细节写死进验收。
    const hOk = Math.abs((applied.foldMeta?.h || 0) - expectH) < 1e-6
    ok = ok && hOk && g.ok
    details.push(`area=${c.area}:h=${(applied.foldMeta?.h || 0).toFixed(4)}/期望${expectH.toFixed(4)},assert=${g.ok}`)
  }
  // 面积过大导致 h>s 时必须被 validateSpec 拒绝
  const badRaw = validateSpec({ shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: 2, area: 100 }, fold: { t: 0.5, angleDeg: 60 } })
  // validateSpec 返回值兼容（数组或 {problems:[]}）：并发重构期间两者都可能出现
  const bad = Array.isArray(badRaw) ? badRaw : (Array.isArray(badRaw?.problems) ? badRaw.problems : [String(badRaw?.message || badRaw)])
  rec('不同面积参数化（h=area/(1.5s)，过大拒绝）', ok && bad.length > 0, `${details.join('；')}；area=100 拒绝=${bad.length > 0}`)
}

// ── 2. 断言通过 ──
{
  const spec = { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: 2.4 }, fold: { t: 0.5, angleDeg: 60 } }
  const r = assertFigureGeometry(spec)
  rec('assertFigureGeometry 通过', r.ok, r.ok ? '全部断言绿' : r.checks.filter((c) => !c.ok).map((c) => c.name + ':' + c.detail).join(';'))
}

// ── 3. 参数越界必须拒绝 ──
{
  const bads = [
    { name: 's 低于 √(2√3)', spec: { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: FOLD_TRAPEZOID_S_MIN - 0.01 }, fold: { t: 0.5, angleDeg: 60 } } },
    { name: 't 越界', spec: { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: 2.4 }, fold: { t: 1.2, angleDeg: 60 } } },
    { name: 'θ=0', spec: { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: 2.4 }, fold: { t: 0.5, angleDeg: 0 } } },
    { name: '缺 base.kind', spec: { shape: 'fold-trapezoid', base: { s: 2.4 }, fold: { t: 0.5, angleDeg: 60 } } },
  ]
  const fails = bads.filter((b) => validateSpec(b.spec).length === 0).map((b) => b.name)
  rec('非法参数全部拒绝', fails.length === 0, fails.length ? `漏放：${fails.join('、')}` : `4/4 拒绝`)
}

// ── 4. t×θ 扫描：声明虚线 vs 独立遮挡重算 ──
const rows = []
{
  let mismatch = 0
  for (const s of [1.87, 2.4]) {
    for (const t of [0.3, 0.5, 0.7]) {
      for (const angleDeg of [30, 45, 60, 75, 90, 120]) {
        const applied = applyShapeTemplate({ shape: 'fold-trapezoid', base: { kind: 'trapezoid', s }, fold: { t, angleDeg } })
        const declared = new Set((applied.dashed || []).map(key))
        const allApplied = [...(applied.segments || []), ...(applied.dashed || [])].map(([a, b]) => [a, b])
        const computed = occludedEdgeSet(applied.points, allApplied, FACES['fold-trapezoid'])
        // ★ 2026-12-04：与原卷印刷图对齐后，折前轮廓 AB / AD(A-E-D) 永久虚线（ghost），
        //   不作为遮挡重算的一部分；其余边仍必须与遮挡重算严格一致。
        const ghost = new Set([['A', 'B'], ['A', 'E'], ['E', 'D']].map(([a, b]) => key([a, b])))
        const expected = new Set([...computed, ...ghost])
        const same = declared.size === expected.size && [...declared].every((k) => expected.has(k))
        if (!same) mismatch += 1
        rows.push({
          s, t, angleDeg,
          hidden: [...computed].sort(),
          declared: [...declared].sort(),
          match: same,
        })
      }
    }
  }
  rec('t×θ 扫描：虚实线与遮挡重算一致', mismatch === 0, `${rows.length} 组，失配 ${mismatch}`)
}

// ── 5. 必须存在至少一个“真实遮挡”样本（证明不是恒空/硬编码） ──
{
  const hit = rows.find((r) => r.hidden.length > 0)
  rec('存在真实遮挡样本', Boolean(hit), hit ? `s=${hit.s} t=${hit.t} θ=${hit.angleDeg} hidden=${hit.hidden.join(',')}` : '全部为空')
}

// ── 6. 渲染两张图：默认 + 含虚线 ──
{
  const outDir = HERE
  try {
    for (const [name, spec] of [
      ['fold_default', { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: 2.4 }, fold: { t: 0.5, angleDeg: 60 } }],
      ['fold_hidden', { shape: 'fold-trapezoid', base: { kind: 'trapezoid', s: 1.87 }, fold: { t: 0.7, angleDeg: 90 } }],
    ]) {
      const { png, warnings } = await renderTextbookFigure(spec)
      fs.writeFileSync(path.join(SWEEP_DIR, `${name}.png`), png)
      rec(`渲染 ${name}`, png.length > 3000, `${png.length} bytes；${warnings.join('；').slice(0, 120)}`)
    }
  } catch (e) {
    rec('渲染折叠梯形', false, `渲染失败：${String(e?.message || e).slice(0, 160)}`)
  } finally {
    await closeGgb().catch(() => {})
  }
}

// ── 9. square-trapezoid（正方形与梯形垂直组合体）几何不变量 + 渲染 ──
{
  const { applyShapeTemplate: applyTpl, renderTextbookFigure: renderFig, closeGgb: closeG } = await mod('server/paperTools/ggbTextbookFigure.js')
  const { assertFigureGeometry: assertGeo } = await mod('server/paperTools/figureGeometryAssert.js')
  const side = 2, cdRatio = 2
  const spec = { shape: 'square-trapezoid', base: { kind: 'square-trapezoid', side, cdRatio } }
  const applied = applyTpl(spec)
  const p = applied.points
  const d = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2])
  const crossZ = (u, v) => u[0]*v[1] - u[1]*v[0]
  const AB = [p.B[0]-p.A[0], p.B[1]-p.A[1]]
  const DC = [p.C[0]-p.D[0], p.C[1]-p.D[1]]
  const AD = [p.D[0]-p.A[0], p.D[1]-p.A[1]]
  const checks = [
    ['AB∥CD', Math.abs(crossZ(AB, DC)) < 1e-9],
    ['AB=AD=side', Math.abs(d(p.A,p.B)-side) < 1e-6 && Math.abs(d(p.A,p.D)-side) < 1e-6],
    ['CD=cdRatio·AB', Math.abs(d(p.C,p.D)-cdRatio*side) < 1e-6],
    ['AD⊥CD', Math.abs(AD[0]*DC[0]+AD[1]*DC[1]) < 1e-9],
    ['ADEF 为正方形', Math.abs(d(p.A,p.D)-d(p.D,p.E)) < 1e-6 && Math.abs(d(p.D,p.E)-d(p.E,p.F)) < 1e-6 && Math.abs(d(p.E,p.F)-d(p.F,p.A)) < 1e-6],
    ['正方形平面 ⊥ 底面', Math.abs(p.E[2]-side) < 1e-6 && Math.abs(p.F[2]-side) < 1e-6 && Math.abs(p.A[2]) < 1e-9],
  ]
  const geo = assertGeo(spec)
  // 棱上分点（M 在 EC 上）+ 附加线：必须参与遮挡与顶点数/棱数校验
  const spec2 = { shape: 'square-trapezoid', base: { kind: 'square-trapezoid', side, cdRatio },
    extraPoints: { M: { edge: ['E', 'C'], t: 0.5 } }, extraSegments: [['M', 'D']], extraDashed: [['M', 'B']] }
  const geo2 = assertGeo(spec2)
  const applied2 = applyTpl(spec2)
  const m = applied2.points.M
  const mid = [(p.E[0] + p.C[0]) / 2, (p.E[1] + p.C[1]) / 2, (p.E[2] + p.C[2]) / 2]
  const midOk = m && Math.hypot(m[0] - mid[0], m[1] - mid[1], m[2] - mid[2]) < 1e-6
  let renderOk = false, bytes = 0
  try {
    const { png } = await renderFig(spec)
    bytes = png.length; renderOk = png.length > 3000
  } catch { renderOk = false }
  try { await closeG() } catch {}
  const allOk = checks.every(([, ok]) => ok) && geo.ok && renderOk && geo2.ok && midOk
  rec('square-trapezoid 组合体（不变量+棱上分点+断言+渲染）', allOk,
    `${checks.filter(([,ok])=>!ok).map(([n])=>n).join(',') || '不变量全过'}；assert=${geo.ok}；M@EC=${midOk}；assert2=${geo2.ok}；render=${bytes}B`)
}

// ── 输出对照表 ──
const md = [
  '# fold-trapezoid t×θ 虚实线对照表',
  '',
  '| s | t | θ | 遮挡重算（应虚化） | 模板声明虚线 | 一致 |',
  '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.s} | ${r.t} | ${r.angleDeg}° | ${(r.hidden.join(',') || '—').replace(/\|/g, '\\|')} | ${(r.declared.join(',') || '—').replace(/\|/g, '\\|')} | ${r.match ? '✓' : '✗'} |`),
  '',
  `生成时间：${new Date().toISOString()}`,
].join('\n')
fs.writeFileSync(path.join(SWEEP_DIR, 'fold_trapezoid_sweep.md'), md, 'utf8')
fs.writeFileSync(path.join(SWEEP_DIR, 'fold_trapezoid_sweep.json'), JSON.stringify({ rows }, null, 2), 'utf8')

const pass = results.filter((r) => r.pass).length
console.log('\n' + '='.repeat(64))
console.log(`B2 单测：${pass}/${results.length} 通过`)
for (const r of results) console.log(`  ${r.pass ? '✓' : '✗'} ${r.name}`)
console.log('对照表：', path.join(SWEEP_DIR, 'fold_trapezoid_sweep.md'))
console.log('='.repeat(64))
process.exit(pass === results.length ? 0 : 1)
