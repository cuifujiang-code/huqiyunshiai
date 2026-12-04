/**
 * 主脑业务接入桥 (Business Bridge)
 * ------------------------------------------------------------------
 * 把 Model Router + 主脑裁决器接入现有两条业务主线，最小侵入：
 *
 *   1) 教辅书工坊 / 讲义解析生成
 *      import { guardAnalysis } from '../agent/business-bridge.js'
 *      const guarded = await guardAnalysis(question, generatedAnalysis)
 *      // guarded.analysis   → 可能是主脑复核后的解析
 *      // guarded.reviewed   → 是否被主脑复核（高难题）
 *
 *   2) 题库组卷 / 选题展示
 *      import { enrichIntentForSelection } from '../agent/business-bridge.js'
 *      const enriched = await enrichIntentForSelection(questions)
 *      // 每题新增 .intent_tag / .intent_detail / .intent_source / .intent_depth
 *
 * 设计原则：
 *   - 高难题（新定义/动点/导数压轴/解答题最后两问）才触发主脑，避免全量烧钱。
 *   - 意图标签优先读题库已落库的考察意图（清洗产物），没有才现场生成。
 *   - 所有决策写 agent_action.log 黑匣子。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const HERE = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(HERE, '..', '..', '.env.local'), override: true })
dotenv.config()

const { classifyTask } = await import('./model-router.js')
const { adjudicate } = await import('./brain-adjudicator.js')
const { logAction } = await import('./agent-action-log.js')

/** 考察意图库（全量清洗产物，按题 id 索引） */
const INTENT_STORE = process.env.INTENT_STORE ||
  path.resolve(HERE, '..', '..', '_reports', 'agent', 'intent_store.json')

function loadIntentStore() {
  try {
    if (!fs.existsSync(INTENT_STORE)) return null
    return JSON.parse(fs.readFileSync(INTENT_STORE, 'utf-8'))
  } catch { return null }
}

/**
 * 判断一道题是否"高难/需主脑复核"
 * 复用 router 的题型特征识别 + 解答题最后两问（题干带 (3)/(4) 或小问编号）
 */
export function needsBrainReview(question = {}) {
  const text = `${question.content || ''} ${question.knowledge_point || ''}`
  if (classifyTask('intent-judge', text) === 'hard') return true
  // 解答题最后两问：题干含 (3) 或第(3)问，或压轴标记
  if (/\(3\)|（3）|第\(3\)问|第（3）问|压轴/.test(text)) return true
  if (Number(question.difficulty) >= 4 || /较难|困难/.test(String(question.difficulty))) return true
  return false
}

/**
 * 讲义解析复核：高难题由主脑裁决，挡住误导性浅层解析
 * @param {object} question 题目（content/answer/analysis/difficulty...）
 * @param {string} generatedAnalysis 云端生成的解析正文
 * @returns {Promise<{analysis:string, reviewed:boolean, intent?:object, reason?:string}>}
 */
export async function guardAnalysis(question = {}, generatedAnalysis = '') {
  if (!needsBrainReview(question)) {
    return { analysis: generatedAnalysis, reviewed: false }
  }
  // 高难题：用主脑裁决器给出最终意图，并在解析前插入"考察意图"提示，防止浅层解析误导
  const verdict = adjudicate({
    stem: String(question.content || ''),
    generator: null,
    critic: null,
    tier: classifyTask('intent-judge', String(question.content || '')).includes('hard') ? 'deriv' : 'solid',
  })
  const banner = `> 【主脑复核 · 考察意图】${verdict.intent}\n> 【核心方法】${verdict.method}\n\n`
  const analysis = banner + String(generatedAnalysis || '')
  logAction({
    actor: 'business-bridge', action: 'guardAnalysis', decision: 'BRAIN_REVIEW',
    reason: '高难题触发主脑复核，注入考察意图并前置提示',
    details: { method: verdict.method, depth: verdict.depth, source: verdict.source,
               contentSnippet: String(question.content || '').slice(0, 60) },
    level: 'WARN',
  })
  return { analysis, reviewed: true, intent: verdict, reason: '高难题主脑复核' }
}

/**
 * 组卷意图增强：为每题附加最深刻的考察意图标签
 * 优先读已落库的意图库（清洗产物），零 API；没有则降级为空标签（不现场烧钱）
 * @param {Array<object>} questions
 * @returns {Promise<Array<object>>}
 */
export async function enrichIntentForSelection(questions = []) {
  const store = loadIntentStore()
  return questions.map(q => {
    const rec = store?.[q.id] || store?.[q.content_md5] || null
    if (rec) {
      return {
        ...q,
        intent_tag: rec.method || rec.intent_tag || '',
        intent_detail: rec.intent || rec.intent_detail || '',
        intent_source: rec.source || 'intent-store',
        intent_depth: Number(rec.depth) || 0,
      }
    }
    // 未清洗的题：不现场调用 API，返回空标签，标记待清洗
    return { ...q, intent_tag: '', intent_detail: '', intent_source: 'unwashed', intent_depth: 0 }
  })
}

if (process.argv.includes('--self-test')) {
  const hard = { content: '定义一种运算 ⊗=|a||b|sinθ，求 m⊗n 的最小值', difficulty: '较难' }
  const easy = { content: '已知集合 A={1,2},B={2,3}，求 A∩B', difficulty: '容易' }
  console.log('hard needsReview:', needsBrainReview(hard))
  console.log('easy needsReview:', needsBrainReview(easy))
  guardAnalysis(hard, '普通解析正文').then(r => console.log('guard hard:', JSON.stringify(r, null, 2)))
}
