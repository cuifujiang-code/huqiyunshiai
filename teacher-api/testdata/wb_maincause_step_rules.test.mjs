/**
 * teacher-api/testdata/wb_maincause_step_rules.test.mjs
 * WorkBuddy frozen v2 基集（11 条有效样本）上的主因步骤分类单测：
 * 抽失分步骤 → 判步骤类型 → 映射 K/A/P 维度；目标一级 K/A/P ≥8/11。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { classifyStepMainCauseV5 } from '../server/paperTools/diagnoseService.js'

const BASE = new URL('../../_eval/diagnosis_eval_input/wb_maincause/', import.meta.url)
const blind = JSON.parse(fs.readFileSync(new URL('blind52_v2_input_19.json', BASE), 'utf8')).items
const gold = JSON.parse(fs.readFileSync(new URL('gold52_v2_provisional_19.json', BASE), 'utf8')).items
const manifest = JSON.parse(fs.readFileSync(new URL('frozen_v2_manifest.json', BASE), 'utf8'))
const goldBy = Object.fromEntries(gold.map((x) => [x.id, x]))
const blindBy = Object.fromEntries(blind.map((x) => [x.id, x]))
const DIM = { K1: 'K', K2: 'K', K3: 'K', A1: 'A', A2: 'A', A3: 'A', A4: 'A', A5: 'A', P1: 'P', P2: 'P', P3: 'P', P4: 'P', NA: 'NA' }

test('WorkBuddy 11 条有效样本：一级 K/A/P 维度 ≥8/11', () => {
  let matched = 0
  for (const id of manifest.acceptance.level1_primary.cohort_ids) {
    const it = blindBy[id]
    const g = goldBy[id]
    const cls = classifyStepMainCauseV5({
      stem: it.stem, processText: it.student_process || '', standardAnswer: it.standard_answer || '',
    })
    const modelDim = DIM[cls || 'NA']
    const goldDim = DIM[g.suggested_code || 'NA']
    if (modelDim === goldDim) matched += 1
  }
  assert.ok(matched >= 8, `level1=${matched}/11 < 8/11`)
})

test('PP002 步骤类型 = 计算未完成 → A1', () => {
  const it = blindBy.PP002
  const cls = classifyStepMainCauseV5({ stem: it.stem, processText: it.student_process, standardAnswer: it.standard_answer })
  assert.equal(cls, 'A1')
})

test('PP004 步骤类型 = 概念/位置关系 → K1', () => {
  const it = blindBy.PP004
  const cls = classifyStepMainCauseV5({ stem: it.stem, processText: it.student_process, standardAnswer: it.standard_answer })
  assert.equal(cls, 'K1')
})
