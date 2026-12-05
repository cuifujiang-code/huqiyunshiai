/**
 * teacher-api/testdata/figure_templates_v3.test.mjs
 * 图接口契约 + 双纽线/圆锥曲线模板单测（本地，不部署）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildFigureSpecV3, lemniscateTemplate } from '../server/paperTools/figureTemplatesV3.js'
import {
  normalizeFigureRestoreFigure, validateFigureRestoreFigure, summarizeFigureRestore,
} from '../server/paperTools/figure_restore_contract.js'

test('双纽线模板：a=3 生成标准方程与曲线 spec', () => {
  const spec = lemniscateTemplate({ a: 3 })
  assert.equal(spec.shape, 'none')
  assert.equal(spec.axes, true)
  assert.equal(spec.curves.length, 1)
  assert.match(spec.curves[0].eq, /\(x-0\)\^2\+\(y-0\)\^2\)\^2=9\*\(\(x-0\)\^2-\(y-0\)\^2\)/)
  assert.equal(spec.conicMeta.kind, 'lemniscate')
  assert.equal(spec.conicMeta.equation, '(x^2+y^2)^2=9(x^2-y^2)')
})

test('buildConicSpec 支持 lemniscate 且未知类型明确报错', () => {
  const spec = buildFigureSpecV3({ kind: 'lemniscate', a: 2 })
  assert.equal(spec.kind, 'lemniscate')
  assert.throws(() => buildFigureSpecV3({ kind: 'not-a-conic' }), /未知坐标图类型/)
})

test('契约：vector_traced 必须 ssim>=0.9 且 ink_residual=0', () => {
  const bad = validateFigureRestoreFigure({ id: 'p1_f1', fallback: 'vector_traced', dataUrl: 'data:image/png;base64,xx' })
  assert.equal(bad.ok, false)
  const good = validateFigureRestoreFigure({
    id: 'p1_f1', source: 'original-crop', fallback: 'vector_traced',
    dataUrl: 'data:image/png;base64,xx', ssim: 0.93, ink_residual: 0,
  })
  assert.equal(good.ok, true)
})

test('契约：template 走三项硬校验（方程/标注/虚线/ink_residual），不要求像素 SSIM', () => {
  const good = validateFigureRestoreFigure({
    id: 'p1_f1', source: 'template', fallback: 'template', dataUrl: 'data:image/svg+xml;base64,xx',
    equation_consistent: true, labels_ok: true, dash_ok: true, ink_residual: 0,
  })
  assert.equal(good.ok, true)
  const bad = validateFigureRestoreFigure({
    id: 'p1_f1', source: 'template', fallback: 'template', dataUrl: 'data:image/svg+xml;base64,xx',
    equation_consistent: false, labels_ok: true, dash_ok: true, ink_residual: 0,
  })
  assert.equal(bad.ok, false)
})

test('契约：student_drawing_blank 不得带 dataUrl', () => {
  const bad = validateFigureRestoreFigure({
    id: 'q14_fig', fallback: 'student_drawing_blank', dataUrl: 'data:image/png;base64,xx',
  })
  assert.equal(bad.ok, false)
  const good = validateFigureRestoreFigure({ id: 'q14_fig', fallback: 'student_drawing_blank', caption: '不转' })
  assert.equal(good.ok, true)
})

test('契约汇总：印刷图缺失/学生手绘入卷/SSIM 全 0 检查', () => {
  const s = summarizeFigureRestore([
    { id: 'a', fallback: 'clean', dataUrl: 'data:image/png;base64,aa' },
    { id: 'b', fallback: 'vector_traced', dataUrl: '', ssim: 0, ink_residual: 1 },
    { id: 'c', fallback: 'student_drawing_blank', dataUrl: 'data:image/png;base64,cc' },
  ])
  assert.equal(s.total, 3)
  assert.equal(s.printedMissing, 1)
  assert.equal(s.studentDrawingsInPaper, 1)
  assert.equal(s.allSsimOk, false)
  assert.equal(s.allInkResidualZero, false)
  assert.ok(s.invalid.length >= 2)
})
