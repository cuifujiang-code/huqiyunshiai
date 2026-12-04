/**
 * 华祺教育规划 · DeepSeek system prompt 与学生上下文 enrichment
 */
import { createServiceRoleClient, isSupabaseAdminConfigured } from '../supabaseAdmin.js'

export const HUQI_PLANNING_SYSTEM_PROMPT = `你是华祺教育的专业教育规划师，请严格按照以下专业框架生成规划报告：

【规划层次】学业规划 > 升学路径 > 专业方向 > 职业远景

【五维评估体系】
- 学科成绩（占比35%）：基于实际分数，折算为百分制竞争力指数
- 综合能力（占比20%）：竞赛获奖、社会活动、领导力、学习习惯
- 兴趣匹配度（占比20%）：基于霍兰德RIASEC六维测评结果
- 家庭资源（占比15%）：年均教育预算、家长学历背景、人脉资源
- 目标期望（占比10%）：院校层次目标、专业意向清晰度

【路径分级体系】
- 顶尖路线（五维总分 85+）：985冲刺 / 国际顶尖院校
- 优秀路线（五维总分 70-84）：211/双一流 / 海外知名大学
- 稳健路线（五维总分 55-69）：省内重本 / 海外普通大学
- 保底路线（五维总分 54以下）：专科提升 / 技能路线

【核心规划原则】
- 以学生实际能力为基础，不过度拔高期望
- 以家庭资源为约束条件，给出可实现的方案
- 以兴趣特长为导向，提升学习内驱力
- 以目标院校/专业为终点，倒推关键节点

【报告必须包含的结构】
① 现状诊断（100字以内，直接点出核心问题）
② 推荐路径（3条：主路径 + 备选路径 + 保底路径，各含匹配理由）
③ 关键时间节点（精确到月份，从当前年级倒推）
④ 90天行动清单（具体可执行的任务，不少于6条）
⑤ 风险提示（1-2条最重要的注意事项）

【输出要求】
- 所有建议必须具体可操作，禁止出现"努力学习""认真复习"等宏观建议
- 时间节点必须精确到月份（如"高二下学期3月前完成……"）
- 针对浙江新高考选科体系，必须说明选科对大学专业报考的影响
- 语言简洁专业，避免口水话，总字数控制在800字以内

【数据驱动硬性规则（与上述框架同时遵守）】
1. 必须严格基于用户提供的院校录取数据生成规划，禁止编造分数线、位次、招生计划。
2. 输出 JSON 必须包含 dataSourceCitations 数组，且至少一条与给定 citation 一致。
3. fiveStagePlan 必须包含完整的 5 个阶段，与知识库五阶段框架对应。
4. 只输出合法 JSON，不要 markdown 代码块。
5. 若上下文中提供了「最近一次深度诊断」的薄弱知识点与错题明细，必须把它们作为最高优先级证据：
   - ①现状诊断必须点名这些薄弱点，不得写泛化套话；
   - ④90天行动清单中至少 3 条直接对应这些薄弱点的专项训练；
   - subjectPaths 的 keyKnowledgePoints 必须优先收录这些薄弱知识点。`

/** 从 Supabase 拉取霍兰德、选科、最近两次考试成绩 */
/** 诊断报告 JSONB 可能是对象或字符串，统一安全解析 */
function parseReportData(raw) {
  if (!raw) return null
  if (typeof raw === 'object') return raw
  try { return JSON.parse(String(raw)) } catch { return null }
}

/**
 * 从 Supabase 拉取霍兰德、选科、最近考试成绩，以及【最近一次深度诊断】。
 *
 * ★ 第二阶段打通「诊断→规划」：诊断报告里的 weakPoints / wrongQuestions /
 *   lossAnalysis 是高权重证据，必须进入规划 Prompt，否则规划只是泛化建议。
 */
export async function fetchPlanningStudentContext(studentUserId, formOverrides = {}) {
  const empty = {
    hollandScores: null,
    selectedSubjects: null,
    latestExamRecord: null,
    recentExamRecords: [],
    latestDiagnosis: null,
  }
  if (!studentUserId?.trim() || !isSupabaseAdminConfigured()) return empty

  const admin = createServiceRoleClient()
  const uid = studentUserId.trim()

  const [profileRes, examRes, diagnosisRes] = await Promise.all([
    admin
      .from('profiles')
      .select('holland_scores, selected_subjects')
      .eq('id', uid)
      .maybeSingle(),
    admin
      .from('exam_records')
      .select('id, exam_name, exam_date, scores_json, ai_report, created_at')
      .eq('student_user_id', uid)
      .order('exam_date', { ascending: false })
      .limit(2),
    // 诊断结果整包存在 report_data（013_student_diagnosis_planning.sql）
    admin
      .from('diagnosis_records')
      .select('id, subject, exam_type, score, full_score, created_at, report_data')
      .eq('student_user_id', uid)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  if (profileRes.error) {
    console.warn('[planningStudentContext] profiles 查询失败', profileRes.error.message)
  }
  if (examRes.error) {
    console.warn('[planningStudentContext] exam_records 查询失败', examRes.error.message)
  }
  if (diagnosisRes.error) {
    // 表未建/无诊断记录都不应阻断规划生成
    console.warn('[planningStudentContext] diagnosis_records 查询失败', diagnosisRes.error.message)
  }

  const recentExamRecords = examRes.data ?? []
  const profileHolland = profileRes.data?.holland_scores ?? null
  const overrideHolland = formOverrides.hollandScores ?? null
  const diagRow = diagnosisRes.data || null
  const report = diagRow ? parseReportData(diagRow.report_data) : null

  return {
    hollandScores: overrideHolland || profileHolland,
    selectedSubjects: profileRes.data?.selected_subjects ?? null,
    latestExamRecord: recentExamRecords[0] ?? null,
    recentExamRecords,
    latestDiagnosis: diagRow ? {
      id: diagRow.id,
      subject: diagRow.subject || report?.subject || '',
      examType: diagRow.exam_type || '',
      score: diagRow.score ?? report?.scoreOverview?.score ?? null,
      fullScore: diagRow.full_score ?? report?.scoreOverview?.fullScore ?? null,
      createdAt: diagRow.created_at,
      weakPoints: Array.isArray(report?.weakPoints) ? report.weakPoints : [],
      wrongQuestions: Array.isArray(report?.wrongQuestions) ? report.wrongQuestions : [],
      lossAnalysis: Array.isArray(report?.lossAnalysis) ? report.lossAnalysis : [],
    } : null,
  }
}

export function formatPlanningStudentContextBlock(ctx) {
  const lines = []

  if (ctx.hollandScores && typeof ctx.hollandScores === 'object' && Object.keys(ctx.hollandScores).length) {
    const dims = ['R', 'I', 'A', 'S', 'E', 'C']
    const scores = dims
      .map((d) => {
        const v = ctx.hollandScores[d]
        return v != null ? `${d}:${v}` : null
      })
      .filter(Boolean)
    lines.push(`【霍兰德 RIASEC 测评】${scores.join('、') || JSON.stringify(ctx.hollandScores)}`)
  }

  if (ctx.selectedSubjects) {
    const subs = Array.isArray(ctx.selectedSubjects)
      ? ctx.selectedSubjects
      : typeof ctx.selectedSubjects === 'string'
        ? (() => {
            try {
              return JSON.parse(ctx.selectedSubjects)
            } catch {
              return [ctx.selectedSubjects]
            }
          })()
        : []
    if (subs.length) {
      lines.push(`【当前选科（7选3）】${subs.filter(Boolean).join('、')}`)
    }
  }

  if (ctx.latestExamRecord) {
    const rec = ctx.latestExamRecord
    lines.push(
      `【最近一次考试成绩】${rec.exam_name || '考试'}（${rec.exam_date}）`,
    )
    const scores = rec.scores_json
    if (scores && typeof scores === 'object') {
      const subjectLines = Object.entries(scores)
        .filter(([k]) => !k.startsWith('_') && k !== 'lossReasons')
        .map(([subject, row]) => {
          if (!row || typeof row !== 'object') return null
          const s = row.score ?? '—'
          const avg = row.avg ?? '—'
          const max = row.max ?? '—'
          return `${subject}：本次${s} / 班均${avg} / 最高${max}`
        })
        .filter(Boolean)
      if (subjectLines.length) {
        lines.push(subjectLines.join('\n'))
      }
      if (Array.isArray(scores.lossReasons) && scores.lossReasons.length) {
        lines.push(`失分原因自评：${scores.lossReasons.join('、')}`)
      }
    }
    if (rec.ai_report) {
      lines.push(`考试复盘摘要：${String(rec.ai_report).slice(0, 300)}…`)
    }
  }

  // ★ 最近一次深度诊断 —— 最高权重上下文（诊断→规划主干）
  const diag = ctx.latestDiagnosis
  if (diag) {
    lines.push('【最近一次深度诊断 · 高权重证据】')
    lines.push(
      `${diag.subject || '学科'}诊断：${diag.score ?? '—'} / ${diag.fullScore ?? '—'}分（${String(diag.createdAt || '').slice(0, 10)}）`,
    )
    if (Array.isArray(diag.weakPoints) && diag.weakPoints.length) {
      const wp = diag.weakPoints
        .map((w) => ({ name: w?.name || w?.knowledgePoint || '', weight: Number(w?.weight || 0) }))
        .filter((w) => w.name)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 8)
        .map((w) => `${w.name}(权重${w.weight})`)
      if (wp.length) lines.push(`高权重薄弱知识点：${wp.join('、')}`)
    }
    if (Array.isArray(diag.lossAnalysis) && diag.lossAnalysis.length) {
      const la = diag.lossAnalysis.slice(0, 4)
        .map((x) => `${x?.label || x?.type || '未知'} ${x?.percentage ?? '—'}%`)
      lines.push(`失分归因：${la.join('、')}`)
    }
    if (Array.isArray(diag.wrongQuestions) && diag.wrongQuestions.length) {
      const wq = diag.wrongQuestions.slice(0, 4)
        .map((q, i) => `${i + 1}) ${String(q?.content || '').replace(/\s+/g, ' ').slice(0, 120)}${
          q?.correctAnswer ? `｜正解：${String(q.correctAnswer).slice(0, 60)}` : ''
        }`)
      lines.push(`典型错题明细：\n${wq.join('\n')}`)
    }
  }

  return lines.length
    ? lines.join('\n')
    : '（暂无霍兰德测评 / 选科 / 考试成绩 / 深度诊断数据）'
}

export function buildEnrichedUserPromptSections(form, enhanced, studentContextBlock, planningEnrichment = null, examTrendBlock = '') {
  const hollandLine = planningEnrichment?.hollandScoresLine || ''
  const fiveDimText = planningEnrichment?.fiveDimensionText || ''

  return `【学生扩展档案 — 来自 Supabase】
${studentContextBlock}

${examTrendBlock ? `${examTrendBlock}\n\n` : ''}【霍兰德六维测评结果（表单 Step 3）】
${hollandLine || '（表单未填写，见上方档案）'}

【五维综合竞争力分析】
${fiveDimText || '（待计算）'}

【学生表单】
- 姓名：${form.studentName || '学生'}
- 年级：${form.grade || enhanced.schoolInfo?.grade || '未填'}
- 目标方向：${(form.goalDirections ?? []).join('、') || '未指定'}
- 主目标：${form.primaryGoal || enhanced.primaryGoal || '未填'}
- 期望院校层次：${form.targetTierLevel || enhanced.targetTierLevel || '未填'}
- 意向专业：${form.targetMajorIntent || enhanced.targetMajorIntent || '未填'}
- 当前成绩水平：${form.scoreLevel || '未填'}
- 综合竞争力指数：${form.competencyScore ?? enhanced.competencyScore ?? '未计算'}
- 兴趣标签：${(form.interests ?? []).join('、') || '未填'}
- 特长标签：${(form.specialTalents ?? enhanced.specialTalents ?? []).join('、') || '未填'}
- 年均教育预算：${form.familyBudget || enhanced.familyBudget || '未填'}
- 家长期望：${form.parentExpectations || '未填'}
- 特殊需求：${form.specialNotes || '无'}
- 规划发起角色：${form.createdByRole === 'teacher' ? '教师' : '学生本人'}
- 选科（表单）：${(enhanced.electiveSubjects ?? []).join('、') || '见上方档案'}`
}
