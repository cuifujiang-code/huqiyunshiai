/**
 * teacher-api/testdata/main_cause_rules_v5.test.mjs
 * 主因专项 20 条（干净提示词口径，不依赖评测题原题）：K1/K2/K3/A1/A2/P1/P2/P3 各 2–3 条。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyMainCauseRulesV5 as R } from '../server/paperTools/diagnoseService.js'

const cases = [
  // K1（3）
  ['K1-1 定义理解错', { mainCause: 'P1', evidence: ['学生把定义域概念理解错，混淆了定义域与值域'] }, 'K1'],
  ['K1-2 奇偶性概念错', { mainCause: 'K3', evidence: ['学生对函数奇偶性概念理解错，误判为奇函数'] }, 'K1'],
  ['K1-3 位置关系判断错', { mainCause: 'NA', evidence: ['学生把图形位置关系判断错误，误判为相切'] }, 'K1'],
  // K2（2）
  ['K2-1 公式记错', { mainCause: 'K2', evidence: ['学生把两角和正弦公式记错，写成 sin(a+b)=sina+sinb'] }, 'K2'],
  ['K2-2 公式套错', { mainCause: 'K2', evidence: ['学生套错公式，误用余弦定理形式'] }, 'K2'],
  // K3（3）
  ['K3-1 未验条件', { mainCause: 'K3', evidence: ['使用基本不等式未验正数条件与取等条件'] }, 'K3'],
  ['K3-2 漏定义域', { mainCause: 'K3', evidence: ['用导数判断单调性时漏考虑定义域'] }, 'K3'],
  ['K3-3 漏判别式', { mainCause: 'K3', evidence: ['联立后未验判别式条件'] }, 'K3'],
  // A1（3）
  ['A1-1 分母漏写', { mainCause: 'P1', evidence: ['学生分母漏写，漏掉了分母部分'] }, 'A1'],
  ['A1-2 移项错', { mainCause: 'K2', evidence: ['解方程移项不变号，符号错'] }, 'A1'],
  ['A1-3 代入漏项', { mainCause: 'K3', evidence: ['代入后展开漏项，计算错误'] }, 'A1'],
  // A2（2）
  ['A2-1 推理跳跃', { mainCause: 'A2', evidence: ['推理过程逻辑跳跃，论证不成立'] }, 'A2'],
  ['A2-2 演绎错误', { mainCause: 'A2', evidence: ['学生演绎推理错误，结论无法推出'] }, 'A2'],
  // P1（2）
  ['P1-1 看错条件', { mainCause: 'P1', evidence: ['学生审题看错条件，把所求对象理解错'] }, 'P1'],
  ['P1-2 漏读条件', { mainCause: 'P1', evidence: ['学生漏读题干条件，审题不完整'] }, 'P1'],
  // P2（2）
  ['P2-1 方法选择不当', { mainCause: 'P2', evidence: ['学生方法选择不当，策略错误导致思路受阻'] }, 'P2'],
  ['P2-2 思路错误', { mainCause: 'P2', evidence: ['解题思路错误，未找到合适策略'] }, 'P2'],
  // P3（3）
  ['P3-1 书写不规范', { mainCause: 'P3', evidence: ['书写不规范，格式错误'] }, 'P3'],
  ['P3-2 表达跳步', { mainCause: 'P3', evidence: ['表达跳步，过程不完整'] }, 'P3'],
  ['P3-3 符号漏写', { mainCause: 'P3', evidence: ['符号漏写，表达不规范'] }, 'P3'],
]

for (const [name, input, expect] of cases) {
  test(`干净提示词-${name}`, () => {
    assert.equal(R(input), expect)
  })
}

test('主因专项：Q2 口径——模型判 P1，但证据是分母漏写 → A1', () => {
  assert.equal(R({ mainCause: 'P1', evidence: ['过程只有分子部分，分母漏写未完成'] }), 'A1')
})

test('主因专项：Q4 口径——模型判 NA，但证据是位置关系/相切判断错 → K1', () => {
  assert.equal(R({ mainCause: 'NA', evidence: ['学生把位置关系判断错误，误判为两图形相切'] }), 'K1')
})
