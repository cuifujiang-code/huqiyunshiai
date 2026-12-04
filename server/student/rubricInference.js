/**
 * rubricInference —— 评分细则草案推断 + 三重校验护栏
 * ═══════════════════════════════════════════════════════════════════════
 * 背景（决策2）：高一高二卷常无官方评分细则。为了避免「AI 自由判卷」拆掉
 *   上一轮建立的「代码算权威」护栏，采用两步走：
 *     Step A：AI 只生成「评分细则草案」（每题分几个得分点、各几分）
 *     Step B：代码对草案做三重校验，全部通过才允许进入判卷链路
 *
 * 三重校验（任一不通过 → 打回重试）：
 *   ① Σ 每题各得分点分值 === 该题满分
 *   ② 每个得分点分值 <= 该题满分（且 > 0）
 *   ③ 客观题分值必须与题型特征匹配：
 *      - 4 选项单选：满分应为 3~6 分（高考惯例 5 分），不得出现 10/12 分
 *      - 多选题：满分 <= 单选满分的 2 倍且 <= 10 分
 *      - 填空题：满分 <= 6 分
 *
 * 设计原则：
 *   - validateRubricDraft 是纯函数，可独立测试（含篡改测试）
 *   - inferRubrics 负责 AI 调用 + 重试 + 结构化兜底
 *   - 全部导出双目录一致（server/student ↔ teacher-api/server/student）
 */

import { callText } from './aiProvider.js'

/* ═══════════════════════ 常量 ═══════════════════════ */

export const RUBRIC_INFERENCE_VERSION = '1.0.0'

/** 客观题分值合理区间（决策2 ③） */
const OBJECTIVE_SCORE_RANGES = {
  单选题: { min: 2, max: 6 },
  多选题: { min: 2, max: 10 },
  填空题: { min: 2, max: 6 },
  判断题: { min: 1, max: 4 },
}

/* ═══════════════════════ 三重校验（纯函数） ═══════════════════════ */

/**
 * 校验单题细则草案
 * @param {object} draft {no, fullScore, steps:[{point,score}]}
 * @param {object} question {no, qtype, score/fullScore}
 * @returns {{ok:boolean, problems:string[]}}
 */
export function validateOneRubric(draft, question) {
  const problems = []
  const no = Number(draft?.no ?? question?.no)
  const fullScore = Number(draft?.fullScore ?? question?.fullScore ?? question?.score ?? 0)
  const steps = Array.isArray(draft?.steps) ? draft.steps : []

  if (!Number.isFinite(fullScore) || fullScore <= 0) {
    problems.push(`第${no}题：满分无效（${fullScore}）`)
    return { ok: false, problems }
  }
  if (steps.length === 0) {
    problems.push(`第${no}题：无得分点`)
    return { ok: false, problems }
  }

  // ① Σ 得分点 === 满分（容忍 0.5 分精度）
  const sum = steps.reduce((s, st) => s + (Number(st?.score) || 0), 0)
  if (Math.abs(sum - fullScore) > 0.001) {
    problems.push(`第${no}题：得分点合计 ${sum} ≠ 满分 ${fullScore}`)
  }

  // ② 每个得分点 <= 满分且 > 0
  for (let i = 0; i < steps.length; i++) {
    const sc = Number(steps[i]?.score)
    if (!Number.isFinite(sc) || sc <= 0) {
      problems.push(`第${no}题：第${i + 1}个得分点分值无效（${steps[i]?.score}）`)
    } else if (sc > fullScore) {
      problems.push(`第${no}题：第${i + 1}个得分点 ${sc} > 满分 ${fullScore}`)
    }
  }

  // ③ 客观题分值与题型特征匹配
  const qtype = String(question?.qtype || '').trim()
  const range = OBJECTIVE_SCORE_RANGES[qtype]
  if (range && (fullScore < range.min || fullScore > range.max)) {
    problems.push(
      `第${no}题：${qtype}满分 ${fullScore} 超出合理区间 [${range.min},${range.max}]`,
    )
  }
  // 选项数量校验：4 选项单选出 10 分是典型异常
  const optCount = Array.isArray(question?.options) ? question.options.length : 0
  if (qtype === '单选题' && optCount >= 2 && optCount <= 4 && fullScore >= 8) {
    problems.push(`第${no}题：${optCount}选项单选却给 ${fullScore} 分，明显异常`)
  }

  return { ok: problems.length === 0, problems: [...new Set(problems)] }
}

/**
 * 校验整卷细则草案（三重）
 * @param {Array} drafts AI 输出的细则草案数组
 * @param {Array} questions 题目数组（含 qtype/score/fullScore）
 * @returns {{ok:boolean, problems:string[], byNo:object}}
 */
export function validateRubricDraft(drafts, questions = []) {
  const problems = []
  const qMap = new Map(questions.map((q) => [Number(q.no), q]))
  const byNo = {}

  if (!Array.isArray(drafts) || drafts.length === 0) {
    return { ok: false, problems: ['细则草案为空'], byNo }
  }

  for (const d of drafts) {
    const no = Number(d?.no)
    const q = qMap.get(no)
    if (!q) {
      problems.push(`细则草案第${no}题在试卷中不存在`)
      continue
    }
    const r = validateOneRubric(d, q)
    byNo[no] = r
    if (!r.ok) {
      // validateOneRubric 的问题已含「第N题：」前缀，不重复添加
      problems.push(...r.problems.map((p) => (p.startsWith(`第${no}题`) ? p : `第${no}题：${p}`)))
    }
  }

  // 题目覆盖：主观题（解答题）必须有草案
  const missing = questions
    .filter((q) => q.qtype === '解答题' && !byNo[Number(q.no)])
    .map((q) => q.no)
  if (missing.length) {
    problems.push(`以下解答题缺细则草案：${missing.join('、')}`)
  }

  return { ok: problems.length === 0, problems: [...new Set(problems)].slice(0, 20), byNo }
}

/* ═══════════════════════ Prompt ═══════════════════════ */

export function buildRubricInferenceSystemPrompt() {
  return `你是资深高中数学教研员，正在为一份【没有官方评分细则】的试卷制定评分细则草案。

【你的唯一任务】为每道题拆分得分点，输出 JSON。你不是判卷老师，不要给学生打分，不要推断学生作答。

【铁律】
1. 每题所有得分点分值之和，必须【精确等于】题目满分（不允许四舍五入误差）。
2. 每个得分点分值必须是正数，且不得超过该题满分。
3. 客观题分值必须符合题型惯例：单选题 2-6 分、多选题 2-10 分、填空题 2-6 分、判断题 1-4 分。一个 4 选项单选题绝不可能是 10 分。
4. 得分点必须可操作（如"联立方程得韦达定理 2 分"），不要写"思路分""印象分"。
5. 每道解答题都必须给出草案，不得遗漏。

【输出格式】严格输出 JSON 数组，不要任何解释文字：
[
  {"no":18,"fullScore":12,"steps":[{"point":"由 p/2=1 得 p=2","score":2},{"point":"设直线并联立抛物线","score":3}]},
  {"no":19,"fullScore":12,"steps":[{"point":"正确写出 g(0)=3/4","score":2}]}
]`
}

export function buildRubricInferenceUserPrompt(questions = []) {
  const L = ['请为以下试卷题目生成评分细则草案（JSON 数组）：', '']
  for (const q of questions) {
    L.push(`【第${q.no}题】${q.qtype || '未知题型'}，满分 ${q.fullScore ?? q.score ?? '?'} 分`)
    L.push(`题干：${String(q.stem || '').replace(/\s+/g, ' ').slice(0, 600)}`)
    if (Array.isArray(q.options) && q.options.length) {
      L.push(`选项数：${q.options.length}（${q.options.slice(0, 6).join(' / ').slice(0, 200)}）`)
    }
    if (q.answer) L.push(`参考答案：${String(q.answer).slice(0, 400)}`)
    L.push('')
  }
  return L.join('\n')
}

/* ═══════════════════════ 生成 + 重试 + 兜底 ═══════════════════════ */

function parseJsonLoose(raw) {
  if (Array.isArray(raw)) return raw
  const text = String(raw || '')
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    // 修复常见的尾部逗号 / 单引号
    try {
      return JSON.parse(text.slice(start, end + 1).replace(/,\s*]/g, ']'))
    } catch {
      return null
    }
  }
}

/** 结构化兜底：按题型均分生成合法草案（保证三重校验必过） */
export function buildFallbackRubrics(questions = []) {
  return questions.map((q) => {
    const fullScore = Number(q.fullScore ?? q.score ?? 0)
    const n = q.qtype === '解答题' ? Math.max(2, Math.min(5, Math.round(fullScore / 3) || 2)) : 1
    const base = Math.floor((fullScore / n) * 2) / 2 // 0.5 粒度
    const steps = []
    let remain = fullScore
    for (let i = 0; i < n; i++) {
      const sc = i === n - 1 ? remain : Math.max(0.5, base)
      steps.push({ point: `第${i + 1}个得分点（系统兜底，需教师复核）`, score: sc })
      remain = Math.round((remain - sc) * 10) / 10
    }
    return { no: Number(q.no), fullScore, steps, source: 'fallback' }
  })
}

/**
 * 把细则草案转成可注入判卷 Prompt 的文本（带来源标注）
 * @param {Array} drafts validateRubricDraft 通过后的草案
 * @returns {object} { [no]: string }
 */
export function draftsToRubricText(drafts = []) {
  const map = {}
  for (const d of drafts) {
    const lines = (d.steps || []).map((s, i) => `  ${i + 1}. ${s.point} —— ${s.score} 分`)
    map[String(d.no)] = `[评分细则草案·${d.source === 'fallback' ? '系统兜底' : 'AI推断待复核'}]\n${lines.join('\n')}`
  }
  return map
}

/**
 * 判卷链路接入点：仅对「缺细则的题目」注入推断草案，不动已有官方细则。
 * @param {Array} questions 已 enrich 的题目（含 scoringRubric / referenceSolution）
 * @param {object} opts {enable, grade, label, sessionId}
 * @returns {Promise<{questions:Array, meta:object}>}
 */
export async function injectInferredRubrics(questions = [], opts = {}) {
  // 高三默认不启用（已有官方细则，避免多余 AI 调用与回归风险）
  const enable = opts.enable === true || (opts.enable !== false && String(opts.grade || '') !== '高三')
  if (!enable) {
    return { questions, meta: { enabled: false, injected: 0 } }
  }
  // 只挑「主观题 + 无细则 + 有满分」的题目推断：
  //   · 客观题有精确答案，不需要细则
  //   · 缺分题（fullScore<=0，missingScore）连满分都没有，无从拆分得分点，跳过
  const need = questions.filter(
    (q) =>
      (q.qtype === '解答题' || q.qtype === '证明题') &&
      !(q.scoringRubric || q.referenceSolution) &&
      Number(q.fullScore ?? q.score ?? 0) > 0,
  )
  if (!need.length) {
    return { questions, meta: { enabled: true, injected: 0 } }
  }

  const target = need.map((q) => ({
    no: q.no,
    qtype: q.qtype,
    fullScore: q.fullScore ?? q.score ?? 0,
    score: q.score,
    stem: q.stem,
    options: q.options,
    answer: q.answer,
  }))
  const result = await inferRubrics(target, {
    label: opts.label || 'RubricInference',
    sessionId: opts.sessionId,
    maxRetries: opts.maxRetries ?? 1,
  })
  const rubricTextMap = draftsToRubricText(result.drafts)
  const patched = questions.map((q) => {
    if (!need.some((n) => Number(n.no) === Number(q.no))) return q
    return { ...q, scoringRubric: rubricTextMap[String(q.no)] || q.scoringRubric, rubricInferred: true }
  })
  return {
    questions: patched,
    meta: {
      enabled: true,
      injected: need.length,
      source: result.source,
      validation: result.validation,
      attempts: result.attempts,
      error: result.error,
    },
  }
}

/**
 * 推断评分细则草案（AI 生成 → 三重校验 → 失败重试 → 兜底）
 * @param {Array} questions 题目数组
 * @param {object} opts {maxRetries, label, sessionId}
 * @returns {Promise<{drafts:Array, validation:object, source:string, attempts:number, error:string}>}
 */
export async function inferRubrics(questions = [], opts = {}) {
  const maxRetries = Math.max(0, Number(opts.maxRetries ?? 2))
  const label = opts.label || 'RubricInference'
  const systemPrompt = buildRubricInferenceSystemPrompt()
  const userPrompt = buildRubricInferenceUserPrompt(questions)
  let lastProblems = []
  let attempts = 0

  for (let i = 0; i <= maxRetries; i++) {
    attempts = i + 1
    try {
      const { content } = await callText(systemPrompt, userPrompt, {
        label,
        maxTokens: 3000,
        temperature: 0.2,
        cacheBypass: true,
        sessionId: opts.sessionId,
      })
      const drafts = parseJsonLoose(content)
      if (!drafts) {
        lastProblems = ['AI 输出无法解析为 JSON 数组']
        console.warn(`[rubricInference] 第${attempts}次解析失败`)
        continue
      }
      const validation = validateRubricDraft(drafts, questions)
      if (validation.ok) {
        return {
          drafts: drafts.map((d) => ({ ...d, source: 'ai-inferred' })),
          validation,
          source: 'ai-inferred',
          attempts,
          error: '',
        }
      }
      lastProblems = validation.problems
      console.warn(`[rubricInference] 第${attempts}次校验失败:`, validation.problems.slice(0, 3))
    } catch (err) {
      lastProblems = [err?.message || String(err)]
      console.warn(`[rubricInference] 第${attempts}次AI调用失败:`, lastProblems[0])
    }
  }

  // 全部失败 → 结构化兜底（保证合法，且明确标注需复核）
  const drafts = buildFallbackRubrics(questions)
  const validation = validateRubricDraft(drafts, questions)
  return {
    drafts,
    validation,
    source: 'fallback',
    attempts,
    error: lastProblems.join('；').slice(0, 500),
  }
}
