/**
 * 结构化判卷与评分规则引擎 —— 诊断报告质量重构的核心模块
 * ═════════════════════════════════════════════════════════════════════
 * 背景：一线教研员指出原系统三大硬伤：
 *   ① OCR 识别错误导致公式抄错（如方差 D / 期望 E 混淆、轨迹方程写反）
 *   ② 判分未遵循高考「踩分点」规则（多选漏选应给部分分却给 0）
 *   ③ 断点归因是 AI 幻觉，未结合真实卷面（"完全空白""只写了一点"）
 *
 * 本模块用「规则 + 证据」双护栏重构判卷链路：
 *   · 护栏 A：标准答案 + 评分细则作为【绝对 System Prompt】注入，AI 只照抄、不推导
 *   · 护栏 B：Phase1 OCR 输出 Markdown 识别结果 → Phase2 判卷必须引用 OCR 原文作证据
 *   · 护栏 C：AI 只负责逐题给分；总分/失分率/错因归类全部由本文件的纯函数强制计算
 *   · 护栏 D：多选严格按高考规则（全对满分/部分对部分分/错选 0 分），代码兜底不依赖 AI
 *
 * 设计原则：本模块全部为可独立测试的纯函数，不依赖网络/数据库，便于本地文本模拟验收。
 */

import { mathEqual, isMathExpression, extractOptionValue, extractOptionKey } from './mathEquivalent.js'

/* ═══════════════════════ 护栏 D：高考评分规则（纯函数） ═══════════════════════ */

/**
 * 高考多选题评分规则（全国卷通用）：
 *   - 全部选对：得满分
 *   - 部分选对（学生所选是正确答案的非空真子集，且无错选）：得部分分
 *   - 有错选（学生选了标准答案以外的选项）：0 分
 *
 * 部分分口径（优先级从高到低）：
 *   1. partialScore：评分细则直接指定的固定部分分（最高优先级，如细则规定"漏选得4分"则传 4）
 *   2. 'per-option'：按已选对选项占比给分（6 分题 ABCD 漏选 C → 6×3/4=4.5，四舍五入口径可由细则覆盖）
 *   3. 'half'：满分的一半
 *
 * @param {object} p
 * @param {string} p.studentAnswer 学生作答（如 "ABD"）
 * @param {string} p.standardAnswer 标准答案（如 "ABCD"）
 * @param {number} p.fullScore 满分
 * @param {number} [p.partialScore] 评分细则指定的固定部分分（如 4 分），优先于占比算法
 * @param {'half'|'per-option'} p.partialRule 部分分口径（默认 per-option）
 * @returns {{score:number, correct:boolean, level:'full'|'partial'|'wrong'|'unknown', missed:string[], extra:string[], rule:string}}
 */
export function gradeMultipleChoice({ studentAnswer, standardAnswer, fullScore = 0, partialScore = null, partialRule = 'per-option' }) {
  const norm = (s) => String(s || '').toUpperCase().replace(/[\s、,，;；]/g, '')
  const stu = norm(studentAnswer)
  const std = norm(standardAnswer)
  const sSet = new Set(stu.split('').filter(Boolean))
  const tSet = new Set(std.split('').filter(Boolean))
  const base = { fullScore, studentAnswer: stu, standardAnswer: std }

  // 无有效答案 → 不判卷（标记待确认，绝不猜）
  if (!stu || !tSet.size) {
    return { ...base, score: 0, correct: false, level: 'unknown', missed: [], extra: [], rule: '缺少学生作答或标准答案，不判卷' }
  }
  // 完全一致 → 满分
  if (stu === std) {
    return { ...base, score: fullScore, correct: true, level: 'full', missed: [], extra: [], rule: '全部选对得满分' }
  }
  // 有错选（学生选了标准答案之外的选项）→ 0 分
  const extra = [...sSet].filter((c) => !tSet.has(c))
  if (extra.length) {
    return { ...base, score: 0, correct: false, level: 'wrong', missed: [], extra, rule: '有错选得0分' }
  }
  // 学生所选全部正确，但漏选（真子集）
  const missed = [...tSet].filter((c) => !sSet.has(c))
  if (missed.length && sSet.size > 0) {
    let partial, ruleSrc
    if (partialScore != null && Number.isFinite(Number(partialScore))) {
      // 最高优先级：评分细则指定的固定部分分（如"漏选得4分"）
      partial = Number(partialScore)
      ruleSrc = '按评分细则固定部分分'
    } else if (partialRule === 'per-option') {
      // 按已选对选项占比给分：得分 = 满分 × (已选对数 / 正确选项总数)
      partial = Math.round(fullScore * sSet.size / tSet.size * 10) / 10
      ruleSrc = '按已选对选项占比'
    } else {
      partial = Math.round(fullScore / 2 * 10) / 10
      ruleSrc = '按半数'
    }
    return { ...base, score: partial, correct: false, level: 'partial', missed, extra: [], rule: `部分选对得${partial}分（漏选 ${missed.join('')}，${ruleSrc}）` }
  }
  return { ...base, score: 0, correct: false, level: 'wrong', missed: [], extra: [], rule: '未匹配任何得分规则' }
}

/**
 * 客观题（单选/填空）答案比对，无答案不判。
 *
 * 2026-11-26 容错增强：学生若在客观题位置手写数学表达式（如 \frac{\sqrt{3}}{4}），
 * 不再简单字符串判错打 0，而是：
 *   ① 先做数学等值匹配 → 等值则判对（level='equivalent'）；
 *   ② 无法等值 → 返回 level='needs-review'（人工复核可能给分），由上层写友好提示；
 *   ③ 普通字母/文本答错仍按原逻辑判 0（不放水）。
 */
export function gradeObjectiveExact({ studentAnswer, standardAnswer, fullScore = 0 }) {
  const norm = (s) => String(s || '').toUpperCase().replace(/[\s、,，]/g, '')
  const stu = norm(studentAnswer)
  const std = norm(standardAnswer)
  if (!stu || !std) {
    return { score: 0, correct: false, level: 'unknown', rule: '缺少作答或标准答案，不判卷' }
  }
  if (stu === std) {
    return { score: fullScore, correct: true, level: 'full', rule: '答案一致' }
  }
  // 学生手写的是数学表达式 → 尝试等值匹配，匹配失败则交人工复核，不直接打 0
  if (isMathExpression(studentAnswer)) {
    const eq = mathEqual(studentAnswer, standardAnswer)
    if (eq.equal) {
      return { score: fullScore, correct: true, level: 'equivalent',
               rule: `手写公式与标准答案等值（${eq.by === 'numeric' ? '数值' : '形式'}一致）` }
    }
    return { score: 0, correct: false, level: 'needs-review',
             rule: '学生手写了公式，未涂卡；公式与标准答案不等值，人工复核可能给分' }
  }
  return { score: 0, correct: false, level: 'wrong', rule: '答案不一致' }
}

/**
 * 选择题：学生手写公式时，尝试把公式与每个选项的值做等值匹配，映射到 ABCD。
 * @returns {{matchedKey:string, eq:object}|null}
 */
export function matchFormulaToChoice({ studentAnswer, options = [] }) {
  if (!isMathExpression(studentAnswer) || !Array.isArray(options) || !options.length) return null
  for (const opt of options) {
    const key = extractOptionKey(opt)
    const val = extractOptionValue(opt)
    if (!key || !val) continue
    const eq = mathEqual(studentAnswer, val)
    if (eq.equal) return { matchedKey: key, eq }
  }
  return null
}

/* ═══════════════════════ 护栏 A：权威 System Prompt ═══════════════════════ */

/**
 * 构造「标准答案 + 评分细则绝对注入」的 System Prompt。
 * 核心铁律：AI 只能照抄传入的标准答案与踩分点，禁止自行推导、禁止改写公式符号。
 *
 * @param {object} ctx
 * @param {string} ctx.role 角色说明
 * @param {Array} ctx.questions 逐题数据（含 standardAnswer / scoringRubric / ocrEvidence）
 */
export function buildAuthoritativeSystemPrompt(ctx = {}) {
  const { role = '资深高中数学阅卷教研员', questions = [] } = ctx
  const L = []
  L.push(`你是${role}。你将收到【标准答案】【高考评分细则】【学生卷面 OCR 识别原文】三项权威材料。`)
  L.push('')
  L.push('## 数据权威铁律（违反任何一条即判为生成失败）')
  L.push('1. 【标准答案】是唯一正确的最终答案。你必须逐字照抄，绝对禁止自行推导、验算或"纠正"它。')
  L.push('   特别禁止：把期望 E 与方差 D 混淆、把轨迹方程 x²/a²−y²=1 写成其它形式、擅自改写任何公式符号。')
  L.push('2. 若题干未提供标准答案或标注「未提供/未知」，该题必须判为「待确认(needConfirm=true)」，')
  L.push('   不准自行求解、不准猜测答案、不准给出分数。')
  L.push('3. 【高考评分细则】是逐得分点的判分依据。你只能按细则列出的得分点给分/扣分，')
  L.push('   不准发明细则里没有的得分点，也不准凭印象给"辛苦分"。')
  L.push('4. 【学生卷面 OCR 识别原文】是判断学生写了什么的唯一证据。')
  L.push('   你给出的每一个「扣分点/给分点/断点」都必须附上 OCR 原文片段作为证据（引用学生实际写的式子）。')
  L.push('   严禁使用「完全空白」「只写了一点」「没写」「未作答」等模糊词汇——')
  L.push('   若 OCR 原文确实无内容，必须写：「OCR 未识别到该题作答内容（证据：原文为空）」，并标记 needConfirm=true。')
  L.push('5. 你只负责【逐题给分】和【错因归类建议】。总分、失分率、错因失分排序由系统后端代码强制计算，')
  L.push('   你禁止在输出里计算总分、得分率、排名，禁止输出任何汇总数字。')
  L.push('')
  L.push('## 多选题评分规则（强制执行，不得自行裁量）')
  L.push('- 全部选对：得满分。')
  L.push('- 部分选对（所选均为正确选项但有漏选，且无错选）：按【高考评分细则】给部分分；细则未给分时，按已选对选项数占比给分。')
  L.push('- 有错选（选了标准答案以外的任何选项）：该题 0 分。')
  L.push('- 例：某多选满分 6 分、标准答案 ABCD、学生选 ABD（漏 C）：部分对，得分由细则或占比确定（如按选项占比 = 6×3/4 = 4.5，细则若规定漏选得 4 分则以细则为准）；学生选 ABE（E 为错选）：0 分。')
  L.push('')
  L.push('## 提升计划分层逻辑（仅在报告层使用，此处备查）')
  L.push('- 第一层 规范与保底策略：零成本可改的答题规范（多选逐项验证、填空不留白、解答题收尾回代）。')
  L.push('- 第二层 方法固化：把正确解法固化为可复用套路（设—列—解—验四步、分类讨论清单）。')
  L.push('- 第三层 高难踩分术：压轴题分步抢分、新定义翻译、时间不够时的保底策略。')
  L.push('')
  if (questions.length) {
    L.push('## 权威材料（逐题，标准答案与评分细则为绝对输入）')
    questions.forEach((q) => {
      L.push('')
      L.push(`【第${q.no}题】${q.qtype || '未知题型'}，满分 ${q.fullScore ?? '—'} 分`)
      L.push(`标准答案（照抄，禁止推导）：${q.standardAnswer ?? '未提供'}`)
      L.push(`高考评分细则（逐得分点）：${q.scoringRubric ?? '未提供（若无细则不自行发明得分点）'}`)
      L.push(`学生卷面 OCR 识别原文（唯一证据）：`)
      L.push(String(q.ocrEvidence ?? q.studentAnswer ?? '（OCR 未识别到内容）'))
      L.push('---')
    })
  }
  return L.join('\n')
}

/* ═══════════════════════ 护栏 B：两阶段判卷 + 证据校验 ═══════════════════════ */

/** 纯幻觉词：一旦出现即判幻觉（这类词本身就是"没看卷面"的表现，与是否带证据无关） */
const HALLUCINATION_TERMS = [
  '随机蒙', '看不清', '无法辨认', '疑似没时间', '大概', '可能不会',
  '时间不够', '完全未动笔', '一点没写',
]

/**
 * 弱模糊词：单独出现且【无原文证据支撑】时才判幻觉。
 * 若整条归因已充分引用 OCR 原文（evidenceQuote / 原文片段命中），
 * 则"未作答""空白"可能是对某小问的真实描述（如整问确未作答），不判失败。
 * —— 2026-11-24 张靖蓉卷验收修复：AI 精准引用 g(0)=0 断点，仅因顺带写
 *    "第(2)问未作答"被旧逻辑误杀，属误报，故改为"证据优先"判定。
 */
const WEAK_VAGUE_TERMS = [
  '完全空白', '只写了一点', '只写了一点点', '没写', '未作答', '什么都没写', '乱写',
]

/**
 * 证据校验：检查 AI 输出的每个错题归因是否附带 OCR 原文证据、且不含幻觉词。
 * 判定原则【证据优先】：只要归因已引用真实 OCR 原文片段，即视为"看过卷面"，
 * 此时弱模糊词（未作答/空白）多为对空白小问的如实描述，不再判幻觉；
 * 纯幻觉词（时间不够/看不清/随机蒙）无论有无证据一律拦截。
 * @returns {{ok:boolean, problems:string[]}}
 */
export function validateEvidence(results = [], ocrByNo = {}) {
  const problems = []
  for (const r of results) {
    if (r.correct) continue
    const no = Number(r.no)
    const evidence = String(ocrByNo[no] ?? '').trim()
    const evidenceQuote = String(r.evidenceQuote ?? '').trim()
    const blob = [r.deepReason, r.errorNode, r.breakPoint, r.studentAnswerEvidence, r.comment]
      .filter(Boolean).map((x) => String(x)).join(' ')

    // ① 是否已引用真实 OCR 原文证据（evidenceQuote 非空 或 归因里出现原文片段）
    const quoteHit = evidenceQuote.length >= 2 && (evidence ? evidence.includes(evidenceQuote.slice(0, 8)) : true)
    const fragmentHit = evidence.length >= 4 && blob.includes(evidence.slice(0, 8))
    const explicitEmpty = blob.includes('OCR 未识别') || blob.includes('原文为空') || r.needConfirm === true
    const hasEvidence = quoteHit || fragmentHit || explicitEmpty

    // ② 纯幻觉词：无论有无证据一律拦截
    const hardHit = HALLUCINATION_TERMS.find((t) => blob.includes(t))
    if (hardHit && !explicitEmpty) {
      problems.push(`第${no}题：含凭空幻觉词「${hardHit}」（未引用真实卷面）`)
    }
    // ③ 弱模糊词：仅当【无原文证据】时才判幻觉
    const weakHit = WEAK_VAGUE_TERMS.find((t) => blob.includes(t))
    if (weakHit && !hasEvidence) {
      problems.push(`第${no}题：含模糊归因词「${weakHit}」且未引用 OCR 原文证据`)
    }
    // ④ 原文证据要求：错题归因必须引用 OCR 片段（至少命中一个来自原文的 token）
    if (evidence && !hasEvidence && r.needConfirm !== true) {
      problems.push(`第${no}题：归因未引用 OCR 原文证据（原文含「${evidence.slice(0, 24)}…」）`)
    } else if (!evidence && r.needConfirm !== true && !explicitEmpty) {
      problems.push(`第${no}题：OCR 无原文却强行归因，应标记 needConfirm=true`)
    }
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)].slice(0, 10) }
}

/**
 * 把 AI 判卷 JSON 里的统计字段全部剥离 —— 只保留逐题 score/correct/errorType。
 * 确保总分/失分率/排序完全由后端计算，AI 无法在报告里塞私货。
 */
export function stripAiStatistics(results = []) {
  return results.map((r) => ({
    no: Number(r.no),
    score: Number(r.score ?? 0),
    fullScore: Number(r.fullScore ?? 0),
    correct: !!r.correct,
    errorType: r.errorType || null,
    errorTypeName: r.errorTypeName || null,
    needConfirm: !!r.needConfirm,
  }))
}

/* ═══════════════════════ 护栏 C：后端强制统计（纯函数） ═══════════════════════ */

/**
 * 后端强制计算全部统计量。AI 输出绝不参与这些数字的计算。
 * @param {Array} gradedRows 已判分的逐题行（score / fullScore / lostScore / errorType / knowledgePoint）
 * @returns {object} summary
 */
export function computeAuthoritativeSummary(gradedRows = []) {
  const totalScore = gradedRows.reduce((s, r) => s + (Number(r.score) || 0), 0)
  const fullScore = gradedRows.reduce((s, r) => s + (Number(r.fullScore) || 0), 0)
  const totalLost = gradedRows.reduce((s, r) => s + (Number(r.lostScore) || 0), 0)

  // 错因失分：按 errorType 聚合，代码排序
  const byErr = new Map()
  for (const r of gradedRows) {
    if (!r.errorType) continue
    const cur = byErr.get(r.errorType) || { code: r.errorType, name: r.errorTypeName || r.errorType, lostScore: 0, count: 0, questions: [] }
    cur.lostScore += Number(r.lostScore) || 0
    cur.count += 1
    cur.questions.push(r.no)
    byErr.set(r.errorType, cur)
  }
  const errorRank = [...byErr.values()].sort((a, b) => b.lostScore - a.lostScore)
    .map((e) => ({ ...e, pct: totalLost ? Math.round(e.lostScore / totalLost * 1000) / 10 : 0 }))

  // 知识点失分：代码聚合排序
  const byKp = new Map()
  for (const r of gradedRows) {
    if (!(Number(r.lostScore) > 0)) continue
    const kp = r.knowledgePointStandard || r.knowledgePoint || r.topic || '未归类'
    const cur = byKp.get(kp) || { knowledgePoint: kp, lostScore: 0, count: 0, questions: [] }
    cur.lostScore += Number(r.lostScore) || 0
    cur.count += 1
    cur.questions.push(r.no)
    byKp.set(kp, cur)
  }
  const kpRank = [...byKp.values()].sort((a, b) => b.lostScore - a.lostScore)

  // 三层失分归类：知识性 / 策略性 / 能力性（代码分类，不让 AI 判）
  const KNOWLEDGE = new Set(['CONCEPT', 'FORMULA', 'KNOWLEDGE'])
  const STRATEGY = new Set(['MISREAD', 'CARELESS', 'INCOMPLETE', 'STRATEGY', 'SLIP', 'TIME'])
  let knowledgeLost = 0, strategyLost = 0, abilityLost = 0
  for (const e of errorRank) {
    if (KNOWLEDGE.has(e.code)) knowledgeLost += e.lostScore
    else if (STRATEGY.has(e.code)) strategyLost += e.lostScore
    else abilityLost += e.lostScore
  }

  return {
    totalScore,
    fullScore,
    totalLost,
    rate: fullScore ? Math.round(totalScore / fullScore * 1000) / 10 : 0,
    questionCount: gradedRows.length,
    wrongCount: gradedRows.filter((r) => !r.correct).length,
    needConfirmCount: gradedRows.filter((r) => r.needConfirm).length,
    errorRank,
    kpRank,
    threeLayer: {
      knowledge: knowledgeLost,
      strategy: strategyLost,
      ability: abilityLost,
      knowledgePct: totalLost ? Math.round(knowledgeLost / totalLost * 1000) / 10 : 0,
      strategyPct: totalLost ? Math.round(strategyLost / totalLost * 1000) / 10 : 0,
      abilityPct: totalLost ? Math.round(abilityLost / totalLost * 1000) / 10 : 0,
    },
  }
}
