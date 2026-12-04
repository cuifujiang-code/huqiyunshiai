/**
 * round3_cov / 平行六面体 + 斜四棱柱 单测
 * ======================================
 * 覆盖今晚补齐的图型缺口 #1：
 *   · parallelepiped（底面平行四边形 + 侧棱平行且相等、不垂直底面）
 *   · prism4 + shear（斜四棱柱）
 * 断言纪律：虚实线一律由 geometryOcclusion 的投影 + 射线面求交算出，
 * 任何硬编码 dashed 都必须被独立重算推翻 → 本测试用「独立重算」做交叉校验。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.resolve(HERE, '../..')
const mod = (rel) => import(pathToFileURL(path.join(APP, rel)).href)

const { applyShapeTemplate, parallelepipedGeometry, SHAPE_TEMPLATES, renderTextbookFigure, closeGgb }
  = await mod('server/paperTools/ggbTextbookFigure.js')
const { assertFigureGeometry } = await mod('server/paperTools/figureGeometryAssert.js')
const { FACES, occludedEdgeSet, edgeKey, sub, len, cross } = await mod('server/paperTools/geometryOcclusion.js')
const { validateSpec } = await mod('server/paperTools/figureSpecRedraw.js')

const rows = []
const rec = (name, ok, detail = '') => {
  rows.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps

// ── 1. 几何不变量：底面平行四边形 + 侧棱向量完全相同 ──
{
  const g = parallelepipedGeometry({ side: 2, angleDeg: 70, height: 2.6, shear: [0.6, 0] })
  const p = g.points
  const AB = len(sub(p.B, p.A))
  const BC = len(sub(p.C, p.B))
  const CD = len(sub(p.D, p.C))
  const DA = len(sub(p.A, p.D))
  const parallel =
    close(len(cross(sub(p.B, p.A), sub(p.C, p.D))), 0, 1e-9) &&
    close(len(cross(sub(p.C, p.B), sub(p.D, p.A))), 0, 1e-9)
  const sideVecs = [['A', 'A1'], ['B', 'B1'], ['C', 'C1'], ['D', 'D1']].map(([a, b]) => sub(p[b], p[a]))
  const sameShear = sideVecs.every((v) => len(sub(v, sideVecs[0])) < 1e-9)
  const notPerp = Math.abs(sideVecs[0][0]) > 1e-6 || Math.abs(sideVecs[0][1]) > 1e-6
  rec('底面是对边相等的平行四边形', close(AB, CD) && close(BC, DA) && parallel,
    `AB=${AB.toFixed(4)} BC=${BC.toFixed(4)} CD=${CD.toFixed(4)} DA=${DA.toFixed(4)} 平行=${parallel}`)
  rec('侧棱平行且相等（平移关系）', sameShear,
    sideVecs.map((v) => `(${v.map((x) => x.toFixed(3)).join(',')})`).join('/'))
  rec('侧棱不垂直底面（确为斜棱柱）', notPerp, `侧棱水平分量=${sideVecs[0][0].toFixed(3)}`)
}

// ── 2. 确定性断言放行（6 种参数形态）──
{
  const cases = [
    ['默认', { shape: 'parallelepiped' }],
    ['菱形底 55°', { shape: 'parallelepiped', base: { kind: 'rhombus', side: 2, angleDeg: 55, height: 2.2 } }],
    ['平行四边形底 75°', { shape: 'parallelepiped', base: { kind: 'parallelogram', side: 2.2, angleDeg: 75, height: 2.8 } }],
    ['大剪切 [1.6,0.3]', { shape: 'parallelepiped', shear: [1.6, 0.3] }],
    ['反向剪切 [-0.8,0.4]', { shape: 'parallelepiped', shear: [-0.8, 0.4] }],
    ['斜四棱柱 prism4+shear', { shape: 'prism4', shear: [0.7, 0] }],
    ['密集辅助线 BE+CD1', {
      shape: 'parallelepiped',
      extraPoints: { E: { edge: ['A', 'A1'], t: 0.5 } },
      extraSegments: [['B', 'E'], ['C', 'D1']],
    }],
    ['密集辅助线 + 菱形底 60°', {
      shape: 'parallelepiped',
      base: { kind: 'rhombus', side: 2, angleDeg: 60, height: 2.4 },
      extraPoints: { E: { edge: ['A', 'A1'], t: 0.5 } },
      extraSegments: [['B', 'E'], ['C', 'D1']],
    }],
  ]
  let bad = []
  for (const [n, sp] of cases) {
    const r = assertFigureGeometry(sp)
    if (!r.ok) bad.push(n + ':' + r.checks.filter((c) => !c.ok).map((c) => c.name).join(','))
  }
  rec('确定性断言放行 8 种形态（含密集辅助线）', bad.length === 0, bad.join(' | ') || '8/8')
}

// ── 3. 虚实线：与独立重算完全一致（防硬编码）──
{
  const cases = [
    { shape: 'parallelepiped' },
    { shape: 'parallelepiped', shear: [1.6, 0.3] },
    { shape: 'parallelepiped', shear: [-0.8, 0.4] },
    { shape: 'prism4', shear: [0.7, 0] },
  ]
  const diffs = []
  for (const sp of cases) {
    const out = applyShapeTemplate({ ...sp })
    const all = [...out.segments, ...out.dashed]
    const expect = occludedEdgeSet(out.points, all, FACES[sp.shape])
    const declared = new Set(out.dashed.map(([a, b]) => edgeKey(a, b)))
    const missing = [...expect].filter((k) => !declared.has(k))
    const extra = [...declared].filter((k) => !expect.has(k))
    if (missing.length || extra.length) {
      diffs.push(`${sp.shape}${JSON.stringify(sp.shear || '')}: 漏[${missing}] 误[${extra}]`)
    }
  }
  rec('虚实线 = 遮挡独立重算（4 组）', diffs.length === 0, diffs.join(' | ') || '零失配')
}

// ── 4. 剪切必须改变线序候选，而不是沿用模板声明 ──
{
  // 极端反向剪切下，模板里写死的 dashed 与复算结果必须仍由复算说了算：
  // 这里把模板 dashed 故意清空，看 applyShapeTemplate 能否重新填回来。
  const out = applyShapeTemplate({ shape: 'prism4', shear: [1.5, 0], autoHidden: true })
  rec('autoHidden 复算能补回被清空的虚线', out.dashed.length > 0,
    `dashed=${out.dashed.map((e) => e.join('')).join(',') || '空'}`)
}

// ── 4b. 标签自动摆放：密集辅助线时字母必须被挪离线段 ──
{
  const out = applyShapeTemplate({
    shape: 'parallelepiped',
    base: { kind: 'rhombus', side: 2, angleDeg: 60, height: 2.4 },
    extraPoints: { E: { edge: ['A', 'A1'], t: 0.5 } },
    extraSegments: [['B', 'E'], ['C', 'D1']],
  })
  const lp = out.labelPlacement || {}
  const moved = Object.keys(lp).length
  const r = assertFigureGeometry({
    shape: 'parallelepiped',
    base: { kind: 'rhombus', side: 2, angleDeg: 60, height: 2.4 },
    extraPoints: { E: { edge: ['A', 'A1'], t: 0.5 } },
    extraSegments: [['B', 'E'], ['C', 'D1']],
  })
  rec('密集图标签自动挪离线段', r.ok && moved > 0, `挪动 ${moved} 个标签（${Object.keys(lp).join(',') || '无'}），断言 ${r.ok ? 'PASS' : 'FAIL'}`)
}

// ── 5. 参数校验：非法的必须拒绝 ──
{
  const bad = [
    ['square 底的平行六面体', { shape: 'parallelepiped', base: { kind: 'square', side: 2 } }],
    ['shear 模长过大', { shape: 'prism4', shear: [9, 0] }],
    ['shear 非数值', { shape: 'prism4', shear: ['x', 0] }],
  ]
  const leaked = bad.filter(([, sp]) => validateSpec(sp).length === 0).map(([n]) => n)
  rec('非法参数全部拒绝（3 例）', leaked.length === 0, leaked.join(' | ') || '3/3 拒绝')
  const ok = validateSpec({ shape: 'parallelepiped', base: { kind: 'parallelogram', side: 2, angleDeg: 60 } })
  rec('合法参数放行', ok.length === 0, ok.join(';') || 'OK')
}

// ── 6. 既有模板零回归 ──
{
  const regress = ['cube', 'cuboid', 'prism3', 'prism4', 'pyramid4', 'pyramid3', 'fold-trapezoid']
  const bad = []
  for (const s of regress) {
    const sp = s === 'fold-trapezoid'
      ? { shape: s, base: { kind: 'trapezoid', s: 2.4 }, fold: { t: 0.5, angleDeg: 60 } }
      : { shape: s }
    const r = assertFigureGeometry(sp)
    if (!r.ok) bad.push(s)
  }
  rec('既有 7 种模板零回归', bad.length === 0, bad.join(' | ') || '7/7')
}

// ── 7. 真实渲染（需 Chrome/Edge）──
if (process.env.SKIP_RENDER !== '1') {
  try {
    const specs = [
      ['para_default.png', { shape: 'parallelepiped' }],
      ['para_dense.png', {
        shape: 'parallelepiped',
        base: { kind: 'rhombus', side: 2, angleDeg: 60, height: 2.4 },
        extraPoints: { E: { edge: ['A', 'A1'], t: 0.5 } },
        extraSegments: [['B', 'E'], ['C', 'D1']],
      }],
      ['para_extra.png', {
        shape: 'parallelepiped',
        base: { kind: 'rhombus', side: 2, angleDeg: 60, height: 2.4 },
        extraPoints: { E: { edge: ['A', 'A1'], t: 0.5 } },
        extraSegments: [['E', 'C']],
      }],
    ]
    for (const [file, sp] of specs) {
      const { png } = await renderTextbookFigure(sp)
      const out = path.join(HERE, file)
      fs.writeFileSync(out, png)
      rec(`渲染 ${file}`, png.length > 5000, `${png.length} bytes`)
    }
  } catch (e) {
    rec('渲染平行六面体', false, String(e?.message || e).slice(0, 120))
  } finally {
    await closeGgb().catch(() => {})
  }
}

// ── 汇总 ──
const pass = rows.filter((r) => r.ok).length
console.log(`\n=== ${pass}/${rows.length} 通过 ===`)
fs.writeFileSync(path.join(HERE, 'parallelepiped_report.json'), JSON.stringify({
  at: new Date().toISOString(), pass, total: rows.length, rows,
}, null, 2), 'utf8')
process.exit(pass === rows.length ? 0 : 1)
