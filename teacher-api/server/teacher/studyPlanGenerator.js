/**
 * 学涯规划生成器
 *
 * AI 起草 → 严格 JSON 校验 → 失败则用确定性 Mock（保证前端永远有数据可渲染）
 * 注意：AI 产出必须经老师复核后才对家长可见，这里只负责生成草稿。
 */

const SYSTEM = `你是资深__GRADE_LEVEL____SUBJECT__学业规划师，服务__PROVINCE__考生。根据学生档案输出一份可执行的阶段规划。

【输出要求】
只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块。结构：
{
  "title": "规划标题，含起点分数与目标分数",
  "target": {"metric":"数学总分","from":46,"to":90,"deadline":"YYYY-MM-DD","milestones":[{"at":"YYYY-MM","value":65}]},
  "roadmap_summary": "给家长看的一段话，说明整体思路（120 字内）",
  "strategy_note": "为什么这样排（80 字内）",
  "nodes": [
    {
      "node_type": "phase|task|checkpoint",
      "title": "节点标题",
      "description": "具体做什么（60 字内）",
      "period_start": "YYYY-MM-DD",
      "period_end": "YYYY-MM-DD",
      "granularity": "month|week",
      "metric": {"name":"指标名","target":0.8,"current":0.45,"unit":"ratio"},
      "delivery_mode": "self_study|group_class|one_on_one|ai_tutor",
      "sort_order": 0
    }
  ]
}

【硬约束 · 千人千面，逐条对应家长填写的维度】
1. 必须给 4-6 个节点，覆盖「诊断补基础 → 专项突破 → 综合训练 → 应试冲刺」。
2. 【预算导向】family_context.budget_monthly < 2500 时：
   - delivery_mode 只能用 self_study 或 ai_tutor，禁止出现 one_on_one / group_class；
   - 至少 2 个节点的 description 明确写出可执行建议，例如「用平台免费题库自学同类题」「AI 陪练替代一对一，随时问随时讲」；
   - roadmap_summary 必须点明「预算有限，以免费题库 + AI 陪练为主」。
3. 【焦虑导向】subjective_state.anxiety_level >= 4 时：
   - 至少 2 个节点 description 写明「每周任务量减轻」「先稳住节奏，避免崩溃」；
   - strategy_note 必须解释为什么减压（例如焦虑高时堆量会适得其反）；
   - metric.target 取值保守，不要设定激进提分目标。
4. 【目标导向】target_colleges[0].university 必须出现在 roadmap_summary 或某个节点标题里；
   score_target 与当前真实分数的差距必须拆进 target.milestones，不能只写最终分。
5. 【选科导向】subject_plan.first_choice 必须体现在「专项突破」节点的标题或 description 中。
6. 【动力导向】subjective_state.motivation <= 2 时，增加「小目标即时反馈」「家长陪伴完成」的安排。
7. 【时长导向】study_hours_week < 8 时，节点任务量按每周不足 8 小时设计，不要安排每日 2 小时以上的训练。
8. 今天是 __TODAY__，规划必须从今天之后开始；节点时间不得重叠，相邻节点要连续。禁止使用过去的年份。
9. metric.current 必须接近档案里的真实分数，不要编造成绩。
10. 适用范围：省份=__PROVINCE__，学段=__GRADE_LEVEL__，学科=__SUBJECT__。只采用与该范围匹配的知识库规则；跨省/跨学段规则不得生搬硬套。`

function today() {
  return new Date().toISOString().slice(0, 10)
}

/**
 * AI 经常把年份写错（实测给的是 2025 年）。生成后统一校正：
 * 若最早节点早于今天，把整条时间线平移到从今天开始，保持相对间隔不变。
 */
export function normalizeNodeDates(plan) {
  const nodes = Array.isArray(plan?.nodes) ? plan.nodes : []
  if (!nodes.length) return plan
  const starts = nodes.map((n) => String(n.period_start || '')).filter(Boolean).sort()
  if (!starts.length) return plan
  const minStart = starts[0]
  const now = today()
  if (minStart >= now) return plan

  const shiftMs = new Date(`${now}T00:00:00Z`).getTime() - new Date(`${minStart}T00:00:00Z`).getTime()
  const shift = (iso) => {
    if (!iso) return iso
    const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`)
    if (Number.isNaN(d.getTime())) return iso
    return new Date(d.getTime() + shiftMs).toISOString().slice(0, 10)
  }
  plan.nodes = nodes.map((n) => ({
    ...n,
    period_start: shift(n.period_start),
    period_end: shift(n.period_end),
  }))
  if (plan.target?.deadline) plan.target = { ...plan.target, deadline: shift(plan.target.deadline) }
  return plan
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** 确定性 Mock：无论 AI 是否可用，都能生出一份结构完整的规划 */
export function buildMockPlan(profile = {}) {
  const base = profile.academic_baseline || {}
  const total = Number(base.total_score || 46)
  const targetScore = Math.min(150, Math.max(total + 40, 90))
  const start = today()
  const budget = Number(profile.family_context?.budget_monthly || 0)
  const anxious = Number(profile.subjective_state?.anxiety_level || 3)
  const cheapMode = budget < 2000
  const softMode = anxious >= 4
  const university = String(profile.target_colleges?.[0]?.university || '').trim()
  const targetScoreInput = Number(profile.target_colleges?.[0]?.score_target || 0)
  const subjects = (Array.isArray(profile.subject_plan?.first_choice) ? profile.subject_plan.first_choice : []).join('、')
  const motivation = Number(profile.subjective_state?.motivation || 3)
  const hoursWeek = Number(profile.subjective_state?.study_hours_week || 10)
  const lowHours = hoursWeek > 0 && hoursWeek < 8

  const phases = [
    {
      node_type: 'phase', title: '第一阶段：诊断补基础（4 周）',
      description: cheapMode
        ? `用平台免费题库的 2 套诊断卷定位薄弱点，先把 ${total} 分对应的基础题吃透；不买教辅，不碰难题。`
        : `用 2 套诊断卷定位真实薄弱点，先把 ${total} 分对应的基础题全部吃透，不碰难题。`,
      days: 28, target: softMode ? 0.5 : 0.6, current: Math.min(0.55, total / 150),
      mode: cheapMode ? 'self_study' : 'group_class',
    },
    {
      node_type: 'phase', title: `第二阶段：${subjects ? `${subjects}专项突破` : '专项突破'}（6 周）`,
      description: softMode
        ? `每周只攻 1 个专题，题量控制在 15 题以内、单次不超过 40 分钟；先用免费题库同类题建立信心，AI 陪练替代一对一随问随答，避免焦虑升级。`
        : cheapMode
          ? '用免费题库按专题刷题，配 AI 陪练讲错题，不报一对一。'
          : '每周攻 2 个专题，配套专项卷各 1 套，错题当天复盘。',
      days: 42, target: softMode ? 0.65 : 0.75, current: 0.5,
      mode: cheapMode ? 'ai_tutor' : 'group_class',
    },
    {
      node_type: 'checkpoint', title: '期中检查点：是否达到 65 分',
      description: '用一套完整模拟卷验收，低于 60 分则启动补救方案（回炉第一阶段）。',
      days: 7, target: 0.8, current: 0.6,
      mode: 'self_study',
    },
    {
      node_type: 'phase', title: '第三阶段：综合训练（8 周）',
      description: '整卷训练为主，重点练时间分配与中档题得分率，逐步加入压轴题第一问。',
      days: 56, target: 0.85, current: 0.65,
      mode: cheapMode ? 'self_study' : 'one_on_one',
    },
    {
      node_type: 'phase', title: '第四阶段：应试冲刺（4 周）',
      description: '每周 2 套真题限时训练，建立错题本与题型反射，稳定在目标分。',
      days: 28, target: 0.9, current: 0.75,
      mode: 'self_study',
    },
  ]

  let cursor = start
  const nodes = phases.map((p, i) => {
    const s = cursor
    const e = addDays(s, p.days)
    cursor = addDays(e, 1)
    return {
      node_type: p.node_type,
      title: p.title,
      description: p.description,
      period_start: s,
      period_end: e,
      granularity: p.days > 14 ? 'month' : 'week',
      metric: { name: '阶段达标率', target: p.target, current: p.current, unit: 'ratio' },
      delivery_mode: p.mode,
      sort_order: i,
    }
  })

  return {
    title: `${university ? `冲刺${university} · ` : ''}数学 ${total} → ${targetScore} 分提分路线图`,
    target: {
      metric: '数学总分',
      from: total,
      to: targetScore,
      deadline: nodes[nodes.length - 1].period_end,
      milestones: [
        { at: nodes[1].period_start.slice(0, 7), value: Math.round(total + (targetScore - total) * 0.35) },
        { at: nodes[3].period_start.slice(0, 7), value: Math.round(total + (targetScore - total) * 0.7) },
      ],
    },
    roadmap_summary:
      `目标${university || '理想院校'}，从数学 ${total} 分起步：先用 4 周把基础题吃透，再用 6 周做${subjects || '专项'}突破，` +
      `期中硬检查一次，之后进入综合训练与冲刺。${cheapMode
        ? `家庭月预算 ${budget} 元，全程以平台免费题库自学 + AI 陪练为主，不推荐一对一。`
        : '按阶段匹配小班与必要的一对一。'}${lowHours ? `每周仅 ${hoursWeek} 小时，任务量按此压缩。` : ''}` +
      `不追求难题，先把能拿的分全部拿稳。`,
    strategy_note: [
      softMode ? '孩子焦虑偏高，刻意压低单周任务量、把大目标拆成小反馈，先稳住心态再提速。' : '',
      cheapMode ? '预算有限：免费题库负责练，AI 陪练负责讲，把钱省在真正需要的环节。' : '',
      motivation <= 2 ? '动力偏低，安排家长周末陪伴完成阶段性小目标，及时给正反馈。' : '',
      lowHours ? `每周可学 ${hoursWeek} 小时，节点任务按轻量设计，避免堆积挫败。` : '',
    ].filter(Boolean).join(' ') || '按“基础→专项→综合→冲刺”四段推进，每段有明确达标线，不达标就回炉。',
    nodes,
    generated_by: 'mock',
  }
}

function extractJson(text) {
  const s = String(text || '').replace(/```json/gi, '').replace(/```/g, '').trim()
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(s.slice(start, end + 1))
  } catch {
    return null
  }
}

function isValidPlan(p) {
  return !!(p && Array.isArray(p.nodes) && p.nodes.length >= 3
    && p.nodes.every((n) => n.title && n.period_start && n.period_end))
}

export async function generatePlan(profile, options = {}) {
  // 0) 政策 RAG：先检索官方知识库，作为硬约束注入 Prompt + 代码级校验
  const { retrievePolicy, buildPolicyPrompt, enforcePolicy } = await import('./policyRetrieval.js')
  const retrieval = await retrievePolicy(profile)
  const policyPrompt = buildPolicyPrompt(retrieval)
  const scope = retrieval.scope || { province: '浙江', gradeLevel: '高中', subject: '不限' }

  // 家长对上一版规划的驳回意见：直接变成下一版的生成指令，形成纠错飞轮。
  // 即使 AI 不可用，这条意见也会落进 user_corrections，供未来微调使用。
  const correctionReason = String(options.correctionReason || '').trim()
  const correctionPrompt = correctionReason
    ? `\n【家长对上一版规划的驳回意见 · 本次必须逐条回应】\n${correctionReason.slice(0, 2000)}\n` +
      `在 roadmap_summary 开头用「【按家长意见调整】」说明你做了哪些具体改动，禁止原样重发上一版。\n`
    : ''

  const finalize = (draft, by) => {
    const checked = enforcePolicy(draft, retrieval, profile, options.userId)
    return {
      ...normalizeNodeDates(checked.plan),
      generated_by: by,
      policy_action: checked.action,
      policy_violations: checked.violations,
      policy_sources: retrieval.rules.filter((r) => !r.alternative).map((r) => r.source_url).filter(Boolean),
    }
  }

  // 1) 先试 AI（政策硬约束注入）
  try {
    const { callDoubaoAI } = await import('../doubaoClient.js')
    const brief = {
      grade: profile.grade,
      region: profile.region,
      subject_plan: profile.subject_plan,
      target_colleges: profile.target_colleges,
      family_context: profile.family_context,
      subjective_state: profile.subjective_state,
      academic_baseline: profile.academic_baseline,
    }
    const systemPrompt = SYSTEM
      .replace('__TODAY__', today())
      .replaceAll('__PROVINCE__', scope.province)
      .replaceAll('__GRADE_LEVEL__', scope.gradeLevel)
      .replaceAll('__SUBJECT__', scope.subject)
      + policyPrompt + correctionPrompt
    const userPrompt = `学生档案：\n${JSON.stringify(brief, null, 2)}`
    let raw = await callDoubaoAI(systemPrompt, userPrompt, {
      label: 'StudyPlan', maxTokens: 2400, temperature: 0.3, timeoutMs: 90000,
    })
    let parsed = extractJson(raw)
    if (!isValidPlan(parsed)) {
      console.warn('[studyPlan] AI 输出不合格，重试一次')
      raw = await callDoubaoAI(
        systemPrompt + '\n【格式硬约束】只输出合法 JSON，包含 title/target/roadmap_summary/strategy_note/nodes，nodes 至少 3 个且每个含 title/days/target/current/mode。',
        userPrompt, { label: 'StudyPlanRetry', maxTokens: 2400, temperature: 0.2, timeoutMs: 90000 },
      )
      parsed = extractJson(raw)
    }
    if (isValidPlan(parsed)) {
      const checked = enforcePolicy(parsed, retrieval, profile, options.userId)
      if (checked.action === 'pass') return finalize(parsed, 'ai')
      // 违规 → 报错重写一次，把违规项直接回灌给 AI
      const retryRaw = await callDoubaoAI(
        systemPrompt + `\n【上次规划被政策校验拦截，必须重写】\n${checked.violations.map((v) => `${v.school}·${v.major} 要求 ${v.required.join('+')}，学生缺少 ${v.missing.join('+')}`).join('\n')}\n必须给出【选科合规】开头的可达替代方案。`,
        userPrompt, { label: 'StudyPlanPolicyRewrite', maxTokens: 2400, temperature: 0.2, timeoutMs: 90000 },
      )
      const retryParsed = extractJson(retryRaw)
      if (isValidPlan(retryParsed)) {
        const retryChecked = enforcePolicy(retryParsed, retrieval, profile, options.userId)
        return finalize(retryChecked.plan, 'ai')
      }
      // AI 二次仍违规 → 用确定性重写版本兜底，绝不输出违规规划
      return finalize(checked.plan, 'ai-policy-corrected')
    }
    console.warn('[studyPlan] AI 输出不合格，回落 Mock')
  } catch (e) {
    console.warn('[studyPlan] AI 生成失败，回落 Mock:', e?.message || e)
  }
  // 2) Mock 兜底（同样经过政策校验）
  return finalize(buildMockPlan(profile), 'mock')
}
