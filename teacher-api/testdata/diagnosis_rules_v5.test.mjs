/**
 * teacher-api/testdata/diagnosis_rules_v5.test.mjs
 * 诊断 v5 主因规则单测：Q2 运算 A1、Q4 概念 K1、K2/K3 不误伤；规则库各 10 个反例。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { applyCauseRulesV5 } from '../server/paperTools/diagnoseService.js'

const rules = JSON.parse(fs.readFileSync(new URL('../../_eval/round3_acceptance/diagnosis_rules_v5.json', import.meta.url), 'utf8'))

test('K1/K3 反例各 10 条', () => {
  assert.equal(rules.K1_definition_counterexamples.length, 10)
  assert.equal(rules.K3_condition_counterexamples.length, 10)
  assert.equal(rules.A1_operation_counterexamples.length, 10)
})

test('Q2：模型判 K2，但证据是分母遗漏 → 强制 A1', () => {
  const r = applyCauseRulesV5({
    correct: false, mainCause: 'K2',
    processText: '(3+i)(1-i)',
    evidence: ['学生手写中分母不见，分子所乘式子概念正确，但分母被遗漏'],
  })
  assert.equal(r.mainCause, 'A1')
})

test('Q4：模型判 K3，但证据是公切线/外切概念理解错 → 强制 K1', () => {
  const r = applyCauseRulesV5({
    correct: false, mainCause: 'K3',
    processText: '1+a=5',
    evidence: ['学生把公切线条数与圆的位置关系理解错，误判成两圆外切'],
  })
  assert.equal(r.mainCause, 'K1')
})

test('Q4 变体：证据含“判定条件”但仍是公切线概念错 → K1', () => {
  const r = applyCauseRulesV5({
    correct: false, mainCause: 'K3',
    processText: '1+a=5',
    evidence: ['学生未使用两圆相交的公切线对应判定条件，错误列写等式 1+a=5'],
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
