/**
 * teacher-api/testdata/diagnosis_rules_v5.test.mjs
 * 诊断 v5 主因规则单测：A1 运算优先、K1 概念 vs K3 条件、K2/K3 不误伤；规则库各 10 个反例。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { applyCauseRulesV5, applyNaRulesV5 } from '../server/paperTools/diagnoseService.js'

const rules = JSON.parse(fs.readFileSync(new URL('../../_eval/round3_acceptance/diagnosis_rules_v5.json', import.meta.url), 'utf8'))

test('K1/K3 反例各 10 条', () => {
  assert.equal(rules.K1_definition_counterexamples.length, 10)
  assert.equal(rules.K3_condition_counterexamples.length, 10)
  assert.equal(rules.A1_operation_counterexamples.length, 10)
})

test('A1 场景：模型判 K2，但证据是分式化简分母遗漏 → 强制 A1', () => {
  const r = applyCauseRulesV5({
    correct: false, mainCause: 'K2',
    processText: '(a+b)(a-b)',
    evidence: ['学生手写中分母不见，分子所乘式子概念正确，但分母被遗漏'],
  })
  assert.equal(r.mainCause, 'A1')
})

test('K1 场景：模型判 K3，但证据是图形位置关系概念理解错 → 强制 K1', () => {
  const r = applyCauseRulesV5({
    correct: false, mainCause: 'K3',
    processText: '1+a=5',
    evidence: ['学生把图形位置关系理解错，误判成两图形外切'],
  })
  assert.equal(r.mainCause, 'K1')
})

test('K1 变体：证据含“判定条件”但仍是图形概念错 → K1', () => {
  const r = applyCauseRulesV5({
    correct: false, mainCause: 'K3',
    processText: '1+a=5',
    evidence: ['学生未使用相交图形的位置关系判定条件，错误列写等式 1+a=5'],
  })
  assert.equal(r.mainCause, 'K1')
})

test('公式本身记错（无运算遗漏词）→ 保持 K2', () => {
  const r = applyCauseRulesV5({ correct: false, mainCause: 'K2', processText: '把两角和正弦公式记成 sin(a+b)=sina+sinb', evidence: [] })
  assert.equal(r.mainCause, 'K2')
})

test('定理适用条件漏（未验条件）→ 保持 K3', () => {
  const r = applyCauseRulesV5({ correct: false, mainCause: 'K3', processText: '基本不等式未验正数', evidence: ['未验条件'] })
  assert.equal(r.mainCause, 'K3')
})

test('correct=true 时主因/次因清空', () => {
  const r = applyCauseRulesV5({ correct: true, mainCause: 'A2', secondaryCause: 'K1', processText: '', evidence: [] })
  assert.equal(r.mainCause, null)
  assert.equal(r.secondaryCause, null)
})

test('NA 细化：选择题只写无关式子、无确定性错误 → NA', () => {
  const r = applyNaRulesV5({
    stem: '已知函数…下列说法正确的是（ ）\nA. 甲\nB. 乙\nC. 丙\nD. 丁',
    processText: 'y=2x',
    correct: false,
    evidence: ['学生开篇引入无关表达式 y=2x，未从题干递推式出发推导'],
  })
  assert.ok(r && r.reason)
})

test('NA 细化：选择题过程已有明确漏写分母 → 不转 NA（保持判错）', () => {
  const r = applyNaRulesV5({
    stem: '化简（ ）\nA. 1\nB. 2\nC. 3\nD. 4',
    processText: '(3+i)(1-i)',
    correct: false,
    evidence: ['学生手写中分母不见，分母被遗漏，未完成后续计算'],
  })
  assert.equal(r, null)
})

test('NA 细化：过程明确“未完成分母实数化” → 保持判错', () => {
  const r = applyNaRulesV5({
    stem: '化简（ ）\nA. 1\nB. 2\nC. 3\nD. 4',
    processText: '(3+i)(1-i)',
    correct: false,
    evidence: ['学生仅写出部分步骤，未完成分母实数化，未得出最终结果'],
  })
  assert.equal(r, null)
})

test('NA 细化：过程“错误将条件等同”属确定性错误 → 保持判错', () => {
  const r = applyNaRulesV5({
    stem: '判断（ ）\nA. 甲\nB. 乙\nC. 丙\nD. 丁',
    processText: '1+a=5',
    correct: false,
    evidence: ['学生错误将位置关系判定条件等同为圆心距等于半径之和'],
  })
  assert.equal(r, null)
})
