/**
 * teacher-api/testdata/paper_completeness.test.mjs
 * 重建卷 v2 P0 单测：题序排序 / 完整性校验（选项 A-D、小问、图占位）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { auditPaperCompleteness, sortQuestionBlocks } from '../server/paperTools/structuredPaper.js'

test('题序按题号数值升序重排', () => {
  const md = '# 试卷\n\n5. 第5题\n\n1. 第1题\n\n10. 第10题\n\n2. 第2题\n'
  const sorted = sortQuestionBlocks(md)
  const nums = [...sorted.matchAll(/^\s*(\d{1,2})\s*[.．、]/gm)].map((m) => Number(m[1]))
  assert.deepEqual(nums, [1, 2, 5, 10])
  assert.equal(sorted.includes('第10题'), true)
})

test('选项缺失 D → pending', () => {
  const md = '# 试卷\n\n7. 已知椭圆离心率（ ）\n\nA. $1$\n\nB. $2$\n\nC. $3$\n'
  const r = auditPaperCompleteness(md, [])
  assert.equal(r.ok, false)
  assert.ok(r.pending.some((p) => p.no === 7 && p.missing.some((x) => x.includes('D'))))
})

test('选项 A-D 齐全 + 小问连续 + 图有数据 → ok', () => {
  const md = '# 试卷\n\n1. 已知函数（ ）\n\n(1) 求 a；\n\n(2) 求 b。\n\nA. 1\n\nB. 2\n\nC. 3\n\nD. 4\n\n[[FIG:p1_f1]]\n'
  const figs = [{ id: 'p1_f1', dataUrl: 'data:image/png;base64,xx', source: 'original-crop' }]
  const r = auditPaperCompleteness(md, figs)
  assert.equal(r.ok, true, JSON.stringify(r.pending))
})

test('图占位无数据 → pending（图缺失）', () => {
  const md = '# 试卷\n\n2. 如图，求面积。\n\n[[FIG:p1_f1]]\n'
  const r = auditPaperCompleteness(md, [{ id: 'p1_f1', dataUrl: '', source: 'figure-missing' }])
  assert.equal(r.ok, false)
  assert.ok(r.pending.some((p) => p.missing.some((x) => x.includes('图'))))
})

test('小问缺号 → pending', () => {
  const md = '# 试卷\n\n3. 已知函数。\n\n(1) 求 a；\n\n(3) 求 b。\n'
  const r = auditPaperCompleteness(md, [])
  assert.equal(r.ok, false)
  assert.ok(r.pending.some((p) => p.no === 3 && p.missing.some((x) => x.includes('(2)') || x.includes('（2）'))))
})
