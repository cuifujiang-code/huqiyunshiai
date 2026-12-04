/**
 * teacher-api/testdata/diagnose_longtext.test.mjs
 * 长文本防截断单测：
 *  - maxTokens 随输入长度增大（1008 字过程 + 755 字参考解 → ≥2048）；
 *  - 长 JSON 输出可解析；
 *  - 截断/非法 JSON 必须显式抛错（diagnose_json_truncated / invalid），不得静默。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { computeMaxTokens, parseDiagnoseResponse } from '../server/paperTools/diagnoseService.js'

test('长文本 maxTokens 提升（PP010 规模）', () => {
  const inputLen = 1008 + 755 + 300 // 过程 + 参考解 + 题干
  const tokens = computeMaxTokens(inputLen)
  assert.ok(tokens >= 2048, `maxTokens=${tokens} 过小`)
  assert.ok(tokens <= 8192)
  assert.equal(computeMaxTokens(100, 1200), 1200)
  assert.equal(computeMaxTokens(100000), 8192)
})

test('长 JSON 输出可解析（evidence/cause 均很长）', () => {
  const longCause = 'A1'.repeat(500)
  const longEvidence = Array.from({ length: 6 }, (_, i) => `证据${i}:` + '学生过程片段'.repeat(40))
  const obj = {
    correct: false, score: 4, firstFailStep: 2,
    dimensions: { knowledge: 'K1', ability: 'A1', process: null },
    mainCause: 'A1', secondaryCause: 'K1', evidence: longEvidence,
    confidence: 0.8, undetermined: false, _long: longCause,
    strength: 'P2', strength_evidence: ['学生用整体代换简化运算'],
  }
  const raw = JSON.stringify(obj)
  assert.ok(raw.length > 2500)
  const parsed = parseDiagnoseResponse(raw, 4096)
  assert.equal(parsed.mainCause, 'A1')
  assert.equal(parsed.strength, 'P2')
  assert.equal(parsed.evidence.length, 6)
})

test('JSON 被截断 → 显式抛错（不静默）', () => {
  const truncated = '{"correct": false, "score": 4, "evidence": ["截断的证'
  assert.throws(() => parseDiagnoseResponse(truncated, 1200), (e) => {
    assert.match(String(e.message), /diagnose_json_(truncated|invalid)/)
    return true
  })
})

test('非 JSON 输出 → 显式报错', () => {
  assert.throws(() => parseDiagnoseResponse('模型拒绝输出 JSON', 2048), /diagnose_json_invalid/)
})
