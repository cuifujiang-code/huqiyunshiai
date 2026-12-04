import { callDeepSeekAI } from '../deepseekClient.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'
import { pickQuestionsForExam } from './questionBankStore.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 考察意图索引（清洗产物，本地/服务器同路径 _reports/agent/intent_index.json）
const INTENT_INDEX = process.env.INTENT_INDEX ||
  path.resolve(__dirname, '..', '..', '_reports', 'agent', 'intent_index.json')

function loadIntentIndex() {
  try {
    if (!fs.existsSync(INTENT_INDEX)) return null
    return JSON.parse(fs.readFileSync(INTENT_INDEX, 'utf-8'))
  } catch { return null }
}

/** 标签列表（供前端"按考察意图组卷"下拉）：[{method, count, depth}] */
export function listIntentTags() {
  const idx = loadIntentIndex()
  if (!idx?.questions?.length) return []
  const map = new Map()
  for (const q of idx.questions) {
    const m = String(q.method || '').trim()
    if (!m) continue
    const rec = map.get(m) || { method: m, count: 0, depth: 0, tier: q.tier || '' }
    rec.count += 1
    rec.depth = Math.max(rec.depth, Number(q.depth) || 0)
    map.set(m, rec)
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
}

/** md5 → 意图细粒度标签 Map（供题库列表显示「知识点 | 方法 | 深度」） */
export function listIntentTagsForQuestions() {
  const idx = loadIntentIndex()
  if (!idx?.questions?.length) return null
  const map = new Map()
  for (const q of idx.questions) {
    const id = String(q.md5 || '')
    if (!id) continue
    map.set(id, { method: String(q.method || ''), intent: String(q.intent || ''), depth: Number(q.depth) || 0, tier: q.tier || '', kp: String(q.kp || '') })
  }
  return map
}

/** 按考察意图标签取题（零 API，从本地索引） */
function pickByIntent(method, count, questionType) {
  const idx = loadIntentIndex()
  if (!idx?.questions?.length) return []
  const matched = idx.questions.filter((q) => {
    if (method && String(q.method || '').trim() !== method) return false
    if (questionType && q.question_type && q.question_type !== questionType) return false
    return true
  })
  // 深度优先 + 打散，保证取到教研级最深刻的题
  matched.sort((a, b) => (Number(b.depth) || 0) - (Number(a.depth) || 0))
  const top = matched.slice(0, Math.max(count * 3, count))
  for (let i = top.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));[top[i], top[j]] = [top[j], top[i]]
  }
  return top.slice(0, count).map((q) => ({
    id: q.md5,
    content_md5: q.md5,
    question_type: q.question_type || '解答题',
    difficulty: q.depth >= 4 ? '拔高' : q.depth >= 3 ? '中等' : '基础',
    knowledge_point: q.kp || '',
    stem: q.stem,
    content: q.stem,
    options: q.options || [],
    answer: q.answer || '',
    analysis: q.analysis || '',
    answer_note: q.answer_note || '',
    grade: q.grade || '',
    term: q.term || '',
    source: '考察意图题库',
    intent_tag: q.method || '',
    intent_detail: q.intent || '',
    intent_depth: Number(q.depth) || 0,
  }))
}

function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function pickByCriteria(pool, { question_type, difficulty, count, excludeIds, knowledge_point }) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || [])
  const kp = String(knowledge_point || '').trim()
  const filtered = pool.filter((q) => {
    if (question_type && q.question_type !== question_type) return false
    if (difficulty && q.difficulty !== difficulty) return false
    if (kp && String(q.knowledge_point || q.kp || '') !== kp) return false
    // 空题干题绝不能进卷（AI 补题失败会产出 content 为空的对象）
    if (!String(q.content || '').trim()) return false
    return !excluded.has(String(q.id || q.content_md5 || q.content || ''))
  })
  return shuffle(filtered).slice(0, count)
}

/** 难度配比强控：把 difficultyMix 归一化到恰好 count 道，禁止随意漂移 */
function normalizeDifficultyPlan(count, mix) {
  const n = Math.max(0, Number(count) || 0)
  if (!n) return []
  const raw = Array.isArray(mix) ? mix.map((v) => Math.max(0, Number(v) || 0)) : []
  const sum = raw.reduce((a, b) => a + b, 0)
  if (!sum) return Array(n).fill('中等')
  // 按比例分配，余数补给深度更高的档位（保证梯度不塌）
  const quota = raw.map((v) => Math.floor((v / sum) * n))
  let left = n - quota.reduce((a, b) => a + b, 0)
  for (let i = raw.length - 1; i >= 0 && left > 0; i--) { quota[i]++; left-- }
  const levels = ['基础', '中等', '拔高']
  return quota.flatMap((c, i) => Array(c).fill(levels[i] || '中等'))
}

async function aiGenerateQuestion({ subject, grade, question_type, difficulty, knowledge_point, excludeTexts = [] }) {
  // ★ 打破响应缓存 + 防止重复题：注入随机 seed 并把已用题干写进 prompt，避免连续生成同一道题
  const avoid = (excludeTexts || []).filter(Boolean).slice(-8)
  const avoidBlock = avoid.length
    ? `\n注意：本卷已出现下列题，务必生成一道内容、数据、问法都不同的新题，不得重复：\n${avoid.map((t, i) => `${i + 1}. ${String(t).slice(0, 90)}`).join('\n')}`
    : ''
  const seed = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const prompt = `生成一道${grade}${subject}${question_type}，难度${difficulty}，知识点：${knowledge_point || '综合'}。${avoidBlock}
请充分发挥多样性，题干条件与数字自行设计。唯一性标记 ${seed}。
返回 JSON：{ content, options, answer, analysis, knowledge_point }`
  const content = await callDeepSeekAI('只输出 JSON', prompt, { temperature: 0.9 })
  const q = repairJSON(content)
  return {
    subject,
    grade,
    knowledge_point: q.knowledge_point || knowledge_point || '',
    question_type,
    difficulty,
    content: q.content,
    options: q.options ?? [],
    answer: q.answer || '',
    analysis: q.analysis || '',
    source: 'AI生成',
    tags: ['组卷补充'],
  }
}

export async function buildSmartExam(teacherId, config) {
  const intentFilter = String(config.intentFilter || '').trim()
  // 按考察意图组卷：标签命中时直接从索引选题，零 API、零题库依赖
  if (intentFilter) {
    const sections = []
    let questionNo = 1
    for (const row of config.typeDistribution ?? []) {
      const { question_type, count, scorePerQuestion } = row
      const picked = pickByIntent(intentFilter, count || 5, question_type)
      const seenIds = new Set(picked.map((q) => String(q.id || q.content_md5 || '')))
      // 标签题不足时，用普通题库补足（不烧 AI，保持组卷可用）
      if (picked.length < (count || 0)) {
        const pool = await pickQuestionsForExam(teacherId, config)
        const rest = pickByCriteria(pool, { question_type, count: count - picked.length })
        for (const q of rest) {
          const key = String(q.id || q.content_md5 || '')
          if (seenIds.has(key)) continue
          seenIds.add(key); picked.push(q)
        }
      }
      sections.push({
        question_type,
        questions: picked.map((q) => ({ ...q, number: questionNo++, score: scorePerQuestion || 0 })),
      })
    }
    const totalScore = sections.reduce((sum, s) => sum + s.questions.reduce((a, q) => a + (q.score || 0), 0), 0)
    return {
      title: config.title || `${config.grade}${config.subject}·${intentFilter} 专题卷`,
      subject: config.subject,
      grade: config.grade,
      totalScore,
      intentFilter,
      sections,
      generatedAt: new Date().toISOString(),
    }
  }

  // 常规组卷（保持服务器原逻辑不变）
  const pool = await pickQuestionsForExam(teacherId, config)
  const sections = []
  let questionNo = 1
  const usedIds = new Set()   // 跨题型/跨难度全局去重，杜绝同一题重复出现
  // ★ 内容级去重：AI 兜底题 id 是时间戳，光靠 usedIds 拦不住同题不同 id
  const usedTexts = []
  const fingerprint = (s) => String(s || '').replace(/\s+/g, '').trim()
  const isDup = (s) => { const f = fingerprint(s); return Boolean(f) && usedTexts.includes(f) }

  for (const row of config.typeDistribution ?? []) {
    const { question_type, count, scorePerQuestion, difficultyMix } = row
    const picked = []
    const difficulties = normalizeDifficultyPlan(count, difficultyMix)
    const want = Number(count) || 0

    for (let i = 0; i < want; i++) {
      const diff = difficulties[i] || '中等'
      // 优先严格命中该难度；同题型其它难度可作降级，但必须全局去重
      // 从题库取题时先过滤内容重复项（题库本身可能存在字面相同的多份题），再排难度优先
      const candidates = (extra) => pickByCriteria(pool, { question_type, count: Math.max(pool.length, 20), excludeIds: usedIds, ...(extra || {}) })
        .filter((x) => !isDup(x.content))
      const fromPool = (extra) => candidates(extra)[0] || candidates({ question_type: undefined })[0]
      let q = pickByCriteria(pool, { question_type, difficulty: diff, count: Math.max(pool.length, 20), excludeIds: usedIds })
        .filter((x) => !isDup(x.content))[0]
      if (!q) q = fromPool()

      // AI 兜底：seed 已打破缓存，正常每次不同；偶发撞题最多重试 2 次，
      // 仍撞则接受（宁可重复也绝不 502 崩卷）。
      if (!q || isDup(q.content)) {
        let lastAi = null
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const candidate = await aiGenerateQuestion({
              subject: config.subject,
              grade: config.grade,
              question_type,
              difficulty: diff,
              knowledge_point: config.knowledgeCoverage,
              excludeTexts: usedTexts,
            })
            if (!String(candidate.content || '').trim()) continue
            candidate.id = `ai-${Date.now()}-${i}-${attempt}`
            lastAi = candidate
            if (!isDup(candidate.content)) { q = candidate; break }
          } catch { /* 继续重试 */ }
        }
        if (!q || isDup(q.content)) {
          q = pickByCriteria(pool, { question_type, count: 1, excludeIds: usedIds }).find((x) => !isDup(x.content))
            || (lastAi && !isDup(lastAi.content) ? lastAi : null)
            || fromPool()
            || lastAi
        }
      }
      if (q && !String(q.content || '').trim()) q = fromPool()
      if (!q) throw new Error(`题型「${question_type}」确实无题可用，无法凑满 ${want} 题`)
      if (q.id == null) q.id = `ai-${Date.now()}-${i}-${usedIds.size}`
      usedIds.add(String(q.id || q.content_md5 || q.content || ''))
      usedTexts.push(fingerprint(q.content))
      picked.push({ ...q, difficulty: diff, source_difficulty: q.difficulty || '', number: questionNo++, score: scorePerQuestion || 0 })
    }
    // 强控校验：实际题量必须等于配置题量
    if (picked.length !== want) throw new Error(`题型「${question_type}」配比未达标：期望 ${want} 题，实际 ${picked.length} 题`)
    sections.push({ question_type, questions: picked })
  }

  const totalScore = sections.reduce(
    (sum, s) => sum + s.questions.reduce((a, q) => a + (q.score || 0), 0),
    0,
  )

  return {
    title: config.title || `${config.grade}${config.subject}测试卷`,
    subject: config.subject,
    grade: config.grade,
    totalScore,
    sections,
    generatedAt: new Date().toISOString(),
  }
}


/**
 * 换一题：在题库中按同题型/同难度重新挑一道，排除当前卷已用的题。
 * 零 AI 调用；题库确无同题型题时返回 null，由前端提示老师手动补题。
 */
export async function replaceExamQuestion(teacherId, config, { question_type, difficulty, excludeIds = [], knowledge_point = '' }) {
  const pool = await pickQuestionsForExam(teacherId, config)
  // 优先同知识点 + 同难度；逐级放宽仍保持同题型，保证一定有得换
  let q = pickByCriteria(pool, { question_type, difficulty, count: 1, excludeIds, knowledge_point })
  if (!q) q = pickByCriteria(pool, { question_type, difficulty, count: 1, excludeIds })
  if (!q) q = pickByCriteria(pool, { question_type, count: 1, excludeIds })
  if (!q) return null
  return {
    ...q,
    difficulty: q.difficulty || difficulty || '',
    source: q.source || '题库',
  }
}
