/**
 * 金标准保真度检验
 * 用「三题试跑」中 Workbuddy 亲自裁决的三个教研级标签作为金标准，
 * 检验 brain-adjudicator 是否能忠实复现（避免规则库跑偏）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { adjudicate } from '../agent/brain-adjudicator.js'

const trial = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '_reports/intent_judge_trial.json'), 'utf-8'))

// 我（主脑）在试跑中亲自裁决的最终方法标签 —— 金标准
const GOLD = {
  newdef: { method: '叉积面积化归', keyword: '叉积' },
  solid: { method: '折轴截面半圆法', keyword: '折轴截面' },
  deriv: { method: '母不等式同构法', keyword: '母不等式' },
}

const tierMap = { newdef: 'newdef', solid: 'solid', deriv: 'deriv' }
let pass = 0
for (const item of trial) {
  const gold = GOLD[item.key]
  const v = adjudicate({
    stem: item.stem,
    generator: item.generator,
    critic: item.critic,
    tier: tierMap[item.key],
  })
  const hit = v.method.includes(gold.keyword)
  if (hit) pass++
  console.log(`[${item.key}] 金标准=${gold.method} | 裁决器=${v.method} | source=${v.source} | ${hit ? '✅ 复现' : '❌ 偏离'}`)
}
console.log(`\n[金标准保真度] ${pass}/${trial.length} = ${(pass / trial.length * 100).toFixed(0)}%`)
if (pass < trial.length) process.exitCode = 1
