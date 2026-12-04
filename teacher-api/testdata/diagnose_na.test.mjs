/**
 * teacher-api/testdata/diagnose_na.test.mjs
 * NA 规则单测：空答案/不可读答案 → correct=NA、cause=NA、undetermined=true，禁止判错。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnoseQuestion, isUnreadable, naResult } from '../server/paperTools/diagnoseService.js'

const base = {
  stem: '已知函数 $f(x)=x^2-2x+3$，求 $f(x)$ 在 $[0,3]$ 上的最小值。',
  standardAnswer: '$f(x)=(x-1)^2+2$，最小值 $f(1)=2$。',
  steps: [{ step: 1, point: '配方', score: 4 }, { step: 2, point: '顶点最值', score: 8 }],
  fullScore: 12,
}

test('空学生过程 → NA，不判错', async () => {
  const r = await diagnoseQuestion({ ...base })
  assert.equal(r.correct, 'NA')
  assert.equal(r.mainCause, 'NA')
  assert.equal(r.secondaryCause, 'NA')
  assert.equal(r.answer_unreadable, true)
  assert.equal(r.undetermined, true)
  assert.equal(r.score, 0)
  assert.equal(r.firstFailStep, -1)
  assert.ok(r.evidence.length >= 1)
})

test('纯不可读标记（[?]/？）→ NA', async () => {
  const r = await diagnoseQuestion({ ...base, studentProcess: ' [?] ？？ ' })
  assert.equal(r.correct, 'NA')
  assert.equal(r.answer_unreadable, true)
  assert.equal(r.undetermined, true)
})

test('isUnreadable 判定', () => {
  assert.equal(isUnreadable(''), true)
  assert.equal(isUnreadable('   '), true)
  assert.equal(isUnreadable('[?]'), true)
  assert.equal(isUnreadable('？?'), true)
  assert.equal(isUnreadable('$f(1)=2$'), false)
})

test('naResult 字段齐全', () => {
  const r = naResult(12, '空答案')
  for (const k of ['correct', 'score', 'fullScore', 'firstFailStep', 'dimensions', 'mainCause', 'secondaryCause', 'evidence', 'confidence', 'undetermined', 'answer_unreadable', 'strength', 'strength_evidence']) {
    assert.ok(k in r, `缺字段 ${k}`)
  }
  assert.equal(r.correct, 'NA')
  assert.equal(r.mainCause, 'NA')
  assert.equal(r.strength, null)
})
