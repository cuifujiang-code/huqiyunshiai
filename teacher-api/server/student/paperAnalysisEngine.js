/**
 * 试卷批改与考后分析引擎
 *
 * 输出三层结构（对应课件"科学有效的试卷分析"）：
 *   1. 整卷逐题表：题号 / 题型 / 分值 / 知识点 / 考察方向 / 难度层次 / 学生答案 / 正确答案 / 得分
 *   2. 错题错因表：题号 / 题型 / 分值 / 错误类型 / 深度原因分析 / 所涉知识点
 *   3. 归因汇总：错误类型失分排序 + 知识点失分排序
 *
 * 多张试卷时：各自分析后统一汇总（跨卷错因画像 + 共性薄弱点）。
 */
import { callDeepSeekAI } from '../deepseekClient.js'
import { buildGradingPrompt, ERROR_TYPES, ERROR_TYPE_MAP, LOSS_NATURE } from './errorTaxonomy.js'
import { buildMathBenchmarkSummary } from './gaokaoBenchmark.js'
import { annotateKnowledgePoints } from './knowledgeBenchmark.js'
import { gradeMultipleChoice, gradeObjectiveExact, computeAuthoritativeSummary, buildAuthoritativeSystemPrompt, matchFormulaToChoice } from './structuredGrading.js'

function normAnswer(s) {
  const m = String(s || '').trim().toUpperCase().match(/^([A-D])/)
  return m ? m[1] : ''
}

/**
 * 加载 AI provider 路由模块
 *
 * ⚠️ 必须运行时解析（pathToFileURL + import()），不能写成静态 import：
 *    ESM 静态 import 在**解析阶段**就校验路径，环境不匹配时
 *    整个模块连带整条路由一起加载失败（服务器上曾因此挂掉 student 路由）。
 */
async function loadAiProvider() {
  const candidates = [
    './aiProvider.js',
    '../aiProvider.js',
  ]
  for (const spec of candidates) {
    try {
      const { pathToFileURL, fileURLToPath } = await import('node:url')
      const path = await import('node:path')
      const abs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), spec)
      const mod = await import(pathToFileURL(abs).href)
      if (mod?.callText) return mod
    } catch {
      /* try next */
    }
  }
  // 兜底：直接用 DeepSeek，失败就抛（走规则兜底）
  return {
    callText: async (system, user, options) => ({
      content: await callDeepSeekAI(system, user, options),
      provider: 'deepseek',
    }),
  }
}

/* ---------------------------------------------------------------- 主流程 */

/**
 * @param {object} input
 * @param {Array} input.questions [{no, qtype, score, stem, options, studentAnswer, uploadedAnswer, knowledgePoint, topic, difficulty}]
 * @param {object} input.meta {examName, subject, grade, totalScore}
 * @param {object} input.benchmark 高考基准（benchmark.json）
 */
export async function gradeAndAnalyze(input) {
  const { questions = [], meta = {}, benchmark = null } = input

  // 1) AI 批改 + 错因归因
  //    解答题若已由视觉批改（pregraded）判分，则不再送入文本 AI 复判 ——
  //    文本模型看不到手写过程，复判只会稀释视觉给出的结论。
  let aiResults = []
  let aiError = ''
  let aiProvider = ''
  const pregradedNos = new Set(
    questions.filter((q) => q.pregraded).map((q) => Number(q.no)),
  )
  const needAi = questions.filter((q) => !pregradedNos.has(Number(q.no)))
  if (needAi.length) {
    try {
      const prompt = buildGradingPrompt(needAi)
      // ── 护栏 A：标准答案 + 评分细则 + OCR 原文作为【绝对 System Prompt】注入 ──
      // 教研员硬伤①③：AI 曾自行推导答案、凭空断言"完全空白"。
      // 现在 System 层携带逐题权威材料与铁律，User 层只放流程性指令。
      const systemPrompt = buildAuthoritativeSystemPrompt({
        role: '资深高中数学教师兼阅卷教研员',
        questions: needAi.map((q) => ({
          no: q.no,
          qtype: q.qtype,
          fullScore: q.score,
          standardAnswer: q.answer,
          scoringRubric: q.scoringRubric || q.referenceSolution,
          ocrEvidence: q.ocrEvidence ?? q.studentAnswer,
        })),
      })
      // provider 路由：DeepSeek 余额耗尽（402）会被永久下线，
      // 后续直接走豆包，不再白跑一次失败请求。
      const { callText } = await loadAiProvider()
      const res = await callText(
        systemPrompt,
        prompt,
        {
          label: 'PaperGrading',
          temperature: 0.25,
          // maxTokens 按题数收敛：每题约 400 tokens 足够，
          // 固定 8000 会在大卷上白烧配额。
          maxTokens: Math.min(8000, Math.max(1200, needAi.length * 400)),
        },
      )
      aiProvider = res.provider
      aiResults = parseGradeJson(res.content)
      if (!aiResults.length) aiError = 'AI 返回结果无法解析'
    } catch (err) {
      aiError = err?.message || String(err)
      console.warn('[paperAnalysis] AI 批改失败:', aiError)
    }
  }

  // 2) 规则兜底：客观题直接比对标准答案
  const byNo = new Map(aiResults.map((r) => [Number(r.no), r]))
  const rows = questions.map((q) => {
    const ai = byNo.get(Number(q.no))
    const pre = q.pregraded || null
    const objective = ['单选题', '多选题', '填空题'].includes(q.qtype)
    let correct = false
    let score = 0
    let answer = q.answer || ''
    let studentAnswer = q.studentAnswer ?? ''
    let needConfirm = false
    let confirmReason = ''
    /** 规则兜底时本地推断的错因（零 API 调用） */
    let ruleErrorCode = null

    if (pre) {
      // ── 视觉批改结果优先 ──
      score = Number(pre.score ?? 0)
      if (score > (q.score || 0)) score = q.score || 0
      correct = (q.score || 0) > 0 && score >= (q.score || 0)
      needConfirm = false
    } else if (ai) {
      correct = !!ai.correct
      score = Number(ai.score ?? 0)
      answer = ai.objectiveAnswer || answer
      studentAnswer = ai.studentAnswer ?? studentAnswer
      needConfirm = !!ai.needConfirm
      confirmReason = ai.confirmReason || ''
      // ── 护栏：客观题分数由规则强制复核，不采信 AI 自由裁量 ──
      // 教研员硬伤②：AI 未遵循高考踩分点（多选漏选给了 0）。
      // 客观题答案确定，必须由代码按高考规则重判，覆盖 AI 的给分。
      if (!needConfirm && answer && (q.qtype === '单选题' || q.qtype === '多选题' || q.qtype === '填空题')) {
        const verdict = q.qtype === '多选题'
          ? gradeMultipleChoice({ studentAnswer, standardAnswer: answer, fullScore: q.score || 0, partialScore: q.partialScore ?? null, partialRule: q.partialRule || 'per-option' })
          : gradeObjectiveExact({ studentAnswer, standardAnswer: answer, fullScore: q.score || 0 })
        if (verdict.level !== 'unknown') {
          correct = verdict.correct
          score = verdict.score
        }
        // ── 2026-11-26 容错修复：单选题手写公式必须先映射选项，再判 needs-review ──
        // ⚠️ gradeObjectiveExact 用字母标准答案比手写公式会判 needs-review，
        //    若 needs-review 抢先，√2→B 的选项映射永远走不到 → 误丢分。
        let formulaMapped = false
        if (q.qtype === '单选题' && verdict.level !== 'full' && Array.isArray(q.options) && q.options.length) {
          const hit = matchFormulaToChoice({ studentAnswer, options: q.options })
          if (hit) { correct = hit.matchedKey === normAnswer(answer); score = correct ? (q.score || 0) : 0; needConfirm = false; confirmReason = ''; formulaMapped = true }
        }
        if (!formulaMapped) {
          if (verdict.level === 'needs-review') {
            needConfirm = true
            confirmReason = verdict.rule || '学生手写了公式，未涂卡，人工复核可能给分'
          } else if (verdict.level === 'equivalent') {
            needConfirm = false
            confirmReason = ''
          }
        }
      }
    } else if (objective && answer && studentAnswer) {
      // ── 规则兜底：严格按高考评分规则（纯函数，不再依赖 AI 自由裁量）──
      // 修复历史 bug：旧代码先给多选设半分，随后 `if (!correct) score = 0` 又清零，
      // 导致部分分永远拿不到。现在统一交给 gradeMultipleChoice / gradeObjectiveExact。
      let verdict
      if (q.qtype === '多选题') {
        verdict = gradeMultipleChoice({
          studentAnswer, standardAnswer: answer, fullScore: q.score || 0,
          partialScore: q.partialScore ?? null,
          partialRule: q.partialRule || 'per-option',
        })
      } else {
        verdict = gradeObjectiveExact({ studentAnswer, standardAnswer: answer, fullScore: q.score || 0 })
      }
      correct = verdict.correct
      score = verdict.score
      if (verdict.level === 'needs-review') {
        needConfirm = true
        confirmReason = verdict.rule || '学生手写了公式，未涂卡，人工复核可能给分'
      }
      if (q.qtype === '单选题' && verdict.level !== 'full' && Array.isArray(q.options) && q.options.length) {
        const hit = matchFormulaToChoice({ studentAnswer, options: q.options })
        if (hit) { correct = hit.matchedKey === normAnswer(answer); score = correct ? (q.score || 0) : 0; needConfirm = false; confirmReason = '' }
      }
      // 缺少作答/答案 → 待确认，绝不猜分
      if (verdict.level === 'unknown') {
        needConfirm = true
        confirmReason = verdict.rule
      }
      // 本地错因推断（零调用）：AI 不可用时保证错因表不空。
      // 多选部分分（漏选）→「审题不明」；其余答错 →「概念不清」。
      ruleErrorCode = correct
        ? null
        : q.qtype === '多选题' && score > 0
          ? 'MISREAD'
          : 'CONCEPT'
    } else {
      needConfirm = true
      confirmReason = answer ? '学生作答无法辨认' : '缺少标准答案'
    }

    // 错因统一用 code（映射表按 code 索引）；视觉批改给的是中文名，需转换
    const preErrCode = pre?.errorType
      ? ERROR_TYPES.find((t) => t.name === pre.errorType || t.code === pre.errorType)?.code || null
      : null
    // 优先级：视觉批改 > 文本 AI > 规则推断
    const errorType = preErrCode || ai?.errorType || ruleErrorCode || null
    const errorTypeName =
      (preErrCode ? ERROR_TYPE_MAP[preErrCode]?.name : null) ||
      ai?.errorTypeName ||
      (errorType ? ERROR_TYPE_MAP[errorType]?.name : null)
    const lossNature = errorType ? LOSS_NATURE[errorType]?.name || '' : ''
    return {
      no: q.no,
      qtype: q.qtype,
      fullScore: q.score ?? 0,
      score,
      correct,
      lostScore: Math.max(0, (q.score ?? 0) - score),
      knowledgePoint: ai?.knowledgePoint || q.knowledgePoint || '',
      topic: q.topic || '',
      difficulty: q.difficulty || '',
      examineDirection: String(q.examineDirection || ai?.examineDirection || '')
        .replace(/\s*[【\[][^】\]]{0,20}[】\]]\s*/g, ' ')
        .slice(0, 60),
      studentAnswer,
      standardAnswer: answer,
      referenceSummary: buildReferenceSummary(q.referenceSolution),
      errorType,
      errorTypeName,
      lossNature,
      deepReason: pre?.errorNode || ai?.deepReason || '',
      steps: pre?.steps || ai?.steps || null,
      needConfirm,
      confirmReason,
      answerSource: q.answerSource || '',
      // 视觉批改附加信息
      scoredBy: pre ? 'vision' : 'text',
      correctParts: pre?.correctParts || [],
      missingParts: pre?.missingParts || [],
      // OCR 原文证据（错题断点的唯一依据，报告层必须引用，禁止模糊词）
      evidenceQuote: ai?.evidenceQuote || pre?.studentWork || '',
      comment: pre?.comment || '',
    }
  })

  // 教材知识点标注：把题库自由写法归一化到教材知识点树，并附高考权重
  const annotated = annotateKnowledgePoints(rows)

  // 统计层：全部由后端代码强制求和与分类（AI 输出早已被剥离，无法染指这些数字）
  const summary = buildSummary(annotated, benchmark)
  // 交叉校验：用独立的权威统计函数复核总分，两者都是纯代码计算，不一致说明数据异常
  const authoritative = computeAuthoritativeSummary(annotated)
  if (Math.abs(authoritative.totalScore - summary.totalScore) > 0.01) {
    console.warn(`[paperAnalysis] 统计校验异常：buildSummary=${summary.totalScore} authoritative=${authoritative.totalScore}`)
  }
  // 把后端算好的三层失分归类挂到 summary（报告层直接引用，禁止 AI 自行分类）
  summary.threeLayer = authoritative.threeLayer
  summary.totalLost = authoritative.totalLost
  // 后端权威错因排序（覆盖，确保排序口径统一为代码计算）
  if (authoritative.errorRank.length) summary.errorRank = authoritative.errorRank

  const result = {
    meta,
    rows: annotated,
    aiError,
    aiProvider,
    summary,
  }

  // ★ 主脑视觉复核队列（软接入，失败不影响主判卷链路）
  // needConfirm 的题自动入队，前端显示"AI 深度复核中..."，主脑会话中读图回写后消除待确认。
  try {
    const hasNeedConfirm = annotated.some((r) => r.needConfirm === true)
    if (hasNeedConfirm) {
      const { enqueueNeedConfirm } = await import('./brainVisionReview.js')
      const paperKey = `${input?.meta?.userId || 'anon'}|${meta?.examName || 'paper'}|${Date.now()}`
      const q = enqueueNeedConfirm(paperKey, annotated, input?.images || [])
      if (q.reviewId) {
        result.brainReview = {
          reviewId: q.reviewId,
          state: 'pending',
          pendingCount: q.pendingCount,
          qnos: q.qnos,
          hint: 'AI 深度复核中…低置信题已交主脑视觉复核，稍后自动更新为权威结论',
        }
      }
    }
  } catch (e) {
    console.warn('[paperAnalysis] 主脑复核队列接入失败（已降级，不影响判卷）:', e?.message || e)
  }

  return result
}
/* ---------------------------------------------------------------- 汇总 */

/**
 * 参考解答摘要：解析版的【答案】【解析】段里含有题干原文，
 * 直接截前 120 字会把题干当成"标准答案"展示出来。
 * 这里优先取【答案】/【解析】/【详解】标记之后的内容。
 */
function buildReferenceSummary(ref) {
  const s = String(ref || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  const m = s.match(/【\s*(?:参考)?(?:答案|解析|详解|分析|解答)\s*】\s*(.+)/)
  const body = m ? m[1] : s
  return body.slice(0, 90)
}

/** 逐卷汇总：错因失分排序 + 知识点失分排序 */
export function buildSummary(rows, benchmark = null) {
  const totalScore = rows.reduce((s, r) => s + (r.score || 0), 0)
  const fullScore = rows.reduce((s, r) => s + (r.fullScore || 0), 0)

  // 错因失分
  const byError = {}
  for (const r of rows) {
    if (!r.errorType) continue
    if (!byError[r.errorType]) {
      byError[r.errorType] = {
        code: r.errorType,
        name: r.errorTypeName || ERROR_TYPE_MAP[r.errorType]?.name || r.errorType,
        lossNature: LOSS_NATURE[r.errorType]?.name || '',
        advice: LOSS_NATURE[r.errorType]?.advice || '',
        lostScore: 0,
        count: 0,
        questions: [],
      }
    }
    byError[r.errorType].lostScore += r.lostScore
    byError[r.errorType].count += 1
    byError[r.errorType].questions.push(r.no)
  }
  const errorRank = Object.values(byError).sort((a, b) => b.lostScore - a.lostScore)

  // 知识点失分（教材粒度 + 高考权重）
  const byKp = {}
  for (const r of rows) {
    if (!r.lostScore) continue
    const kp = r.knowledgePointStandard || r.knowledgePoint || r.topic || '未归类'
    if (!byKp[kp]) {
      byKp[kp] = {
        knowledgePoint: kp,
        examPoint: r.examPointStandard || '',
        gkTopicName: r.gkTopicName || '',
        gaokaoScoreWeight: r.gaokaoScoreWeight ?? null,
        gaokaoPct: r.gaokaoPct ?? null,
        lostScore: 0,
        count: 0,
        questions: [],
      }
    }
    byKp[kp].lostScore += r.lostScore
    byKp[kp].count += 1
    byKp[kp].questions.push(r.no)
  }
  // 排序：优先级 = 失分 × (1 + 高考权重占比)
  // 只按失分绝对值排会误导 —— 压轴题丢 10 分不比对高频基础点丢 8 分更值得优先补
  const kpRank = Object.values(byKp)
    .map((a) => ({
      ...a,
      priority: Math.round(a.lostScore * (1 + (a.gaokaoPct || 0) / 100) * 10) / 10,
      isSystemicGap: a.gaokaoPct != null && a.gaokaoPct >= 3,
    }))
    .sort((a, b) => b.priority - a.priority)

  // 难度维度失分
  const byDiff = {}
  for (const r of rows) {
    if (!r.lostScore) continue
    const lv = r.difficulty || '未分层'
    if (!byDiff[lv]) byDiff[lv] = { level: lv, lostScore: 0, count: 0, questions: [] }
    byDiff[lv].lostScore += r.lostScore
    byDiff[lv].count += 1
    byDiff[lv].questions.push(r.no)
  }

  // 高考对标
  let gaokao = null
  if (benchmark && meta_max(rows)) {
    gaokao = buildMathBenchmarkSummary({
      score: totalScore,
      avg: 0,
      max: meta_max(rows),
    })
  }

  return {
    totalScore,
    fullScore,
    rate: fullScore ? Math.round((totalScore / fullScore) * 1000) / 1000 : 0,
    questionCount: rows.length,
    wrongCount: rows.filter((r) => !r.correct).length,
    needConfirmCount: rows.filter((r) => r.needConfirm).length,
    errorRank,
    kpRank,
    difficultyRank: Object.values(byDiff).sort((a, b) => b.lostScore - a.lostScore),
    gaokao,
  }
}

function meta_max(rows) {
  return rows.reduce((s, r) => s + (r.fullScore || 0), 0)
}

/* ---------------------------------------------------------------- 多卷统一汇总 */

/**
 * 多张试卷的统一汇总（跨卷错因画像 + 共性薄弱点）
 * @param {Array} papers [{examName, examDate, subject, rows, summary}]
 */
export function mergePapers(papers) {
  if (!papers?.length) return null

  // ⚠️ paperCount 必须按「卷序号 index」去重，不能用 papers.push(examName)：
  //    同一份卷的 kpRank 若出现同知识点多条（不同题），旧实现会 push 两次 →
  //    commonWeakPoints 误判成「2 份卷共性」，频次统计整体失真（2026-11-24 修复）。
  const seenErrPaper = new Map()
  const seenKpPaper = new Map()
  const seenDiffPaper = new Map()

  // 1) 错因合并
  const errMap = {}
  // 2) 知识点合并
  const kpMap = {}
  // 3) 难度合并
  const diffMap = {}
  let totalScore = 0
  let fullScore = 0

  papers.forEach((p, pi) => {
    totalScore += p.summary?.totalScore || 0
    fullScore += p.summary?.fullScore || 0
    for (const e of p.summary?.errorRank || []) {
      if (!errMap[e.code]) {
        errMap[e.code] = { ...e, lostScore: 0, count: 0, papers: [], paperIdx: new Set() }
      }
      errMap[e.code].lostScore += e.lostScore
      errMap[e.code].count += e.count
      errMap[e.code].questions.push(...(e.questions || []))
      if (!seenErrPaper.has(`${pi}:${e.code}`)) {
        seenErrPaper.set(`${pi}:${e.code}`, true)
        errMap[e.code].paperIdx.add(pi)
        errMap[e.code].papers.push(p.examName)
      }
    }
    for (const k of p.summary?.kpRank || []) {
      const key = k.knowledgePoint
      if (!kpMap[key]) {
        kpMap[key] = { ...k, lostScore: 0, count: 0, papers: [], paperIdx: new Set(), topics: new Set() }
      }
      kpMap[key].lostScore += k.lostScore
      kpMap[key].count += k.count
      kpMap[key].questions.push(...(k.questions || []))
      if (!seenKpPaper.has(`${pi}:${key}`)) {
        seenKpPaper.set(`${pi}:${key}`, true)
        kpMap[key].paperIdx.add(pi)
        kpMap[key].papers.push(p.examName)
      }
      if (k.topic) kpMap[key].topics.add(k.topic)
    }
    for (const d of p.summary?.difficultyRank || []) {
      if (!diffMap[d.level]) {
        diffMap[d.level] = { level: d.level, lostScore: 0, count: 0, papers: [], paperIdx: new Set() }
      }
      diffMap[d.level].lostScore += d.lostScore
      diffMap[d.level].count += d.count
      if (!seenDiffPaper.has(`${pi}:${d.level}`)) {
        seenDiffPaper.set(`${pi}:${d.level}`, true)
        diffMap[d.level].paperIdx.add(pi)
        diffMap[d.level].papers.push(p.examName)
      }
    }
  })

  const errorRank = Object.values(errMap)
    .map((e) => ({ ...e, paperIdx: undefined, topics: undefined }))
    .sort((a, b) => b.lostScore - a.lostScore)
  const kpRank = Object.values(kpMap)
    .map((k) => ({ ...k, paperIdx: undefined, topic: [...k.topics].join('、'), topics: undefined }))
    .sort((a, b) => b.lostScore - a.lostScore)
  const diffRank = Object.values(diffMap)
    .map((d) => ({ ...d, paperIdx: undefined }))
    .sort((a, b) => b.lostScore - a.lostScore)

  // 共性问题：在 ≥2 份卷里都出现
  const commonKp = kpRank.filter((k) => k.papers.length >= 2)
  const commonErr = errorRank.filter((e) => e.papers.length >= 2)

  return {
    paperCount: papers.length,
    totalScore,
    fullScore,
    rate: fullScore ? Math.round((totalScore / fullScore) * 1000) / 1000 : 0,
    papers: papers.map((p) => ({
      examName: p.examName,
      examDate: p.examDate,
      subject: p.subject,
      totalScore: p.summary?.totalScore,
      fullScore: p.summary?.fullScore,
      rate: p.summary?.rate,
      wrongCount: p.summary?.wrongCount,
    })),
    errorRank,
    kpRank,
    diffRank,
    commonWeakPoints: commonKp,
    commonErrorPatterns: commonErr,
    diagnosis: buildCrossDiagnosis({ errorRank, kpRank, diffRank, commonKp, commonErr, papers }),
  }
}

/** 跨卷综合诊断结论（规则版，不依赖 AI） */
function buildCrossDiagnosis({ errorRank, kpRank, diffRank, commonKp, commonErr, papers }) {
  const out = []
  const totalLost = errorRank.reduce((s, e) => s + e.lostScore, 0)
  if (!totalLost) {
    out.push('本次分析未发现失分，表现优秀。建议保持并挑战更高难度题型的训练。')
    return out
  }

  // 主错因
  if (errorRank[0]) {
    const top = errorRank[0]
    out.push(
      `**首要问题：${top.name}**（失 ${top.lostScore} 分，占全部失分的 ${Math.round((top.lostScore / totalLost) * 100)}%）。` +
        `${LOSS_NATURE[top.code]?.advice || ''}`,
    )
  }
  // 次错因
  if (errorRank[1]) {
    const second = errorRank[1]
    out.push(
      `**次要问题：${second.name}**（失 ${second.lostScore} 分）。` +
        `首要与次要错因合计占失分 ${Math.round(((top_lost(errorRank) ) / totalLost) * 100)}%。`,
    )
  }
  // 难度维度
  if (diffRank[0]) {
    const d = diffRank[0]
    const advice =
      d.level === '基础'
        ? '基础题失分最致命，说明问题不在能力而在熟练度与习惯，必须优先清零'
        : d.level === '中档'
          ? '中档题是分数主战场，这一段的失分最值得投入时间'
          : '压轴题失分属正常，重点是保证过程分'
    out.push(`**失分集中在「${d.level}」题**（失 ${d.lostScore} 分）——${advice}。`)
  }
  // 共性薄弱点
  if (commonKp.length) {
    out.push(
      `**跨卷共性薄弱点**：${commonKp.slice(0, 5).map((k) => `${k.knowledgePoint}（${k.papers.length} 份卷均失分，累计 ${k.lostScore} 分）`).join('；')}。` +
        '这些是真正的漏洞，需要专项训练，而不是再刷整套卷。',
    )
  }
  if (commonErr.length) {
    out.push(
      `**跨卷共性错因**：${commonErr.map((e) => `${e.name}（${e.papers.length} 份卷）`).join('、')}。` +
        '同一类错误在多份卷里重复出现，说明是习惯或方法问题，不是偶发。',
    )
  }
  // 分数趋势
  if (papers.length >= 2) {
    const sorted = [...papers].sort((a, b) => (a.summary?.rate || 0) - (b.summary?.rate || 0))
    const lo = sorted[0]
    const hi = sorted[sorted.length - 1]
    if (hi !== lo) {
      const delta = Math.round(((hi.summary?.rate || 0) - (lo.summary?.rate || 0)) * 1000) / 10
      out.push(
        `**分数趋势**：${lo.examName}（${Math.round((lo.summary?.rate || 0) * 100)}%）→ ${hi.examName}（${Math.round((hi.summary?.rate || 0) * 100)}%），` +
          `${delta > 0 ? '上升' : '下降'} ${Math.abs(delta)} 个百分点。` +
          (delta > 0 ? '保持当前节奏并巩固薄弱专题。' : '需要立即回到错题订正，先稳住基本盘再谈拔高。'),
      )
    }
  }
  return out
}

function top_lost(errorRank) {
  return errorRank.slice(0, 2).reduce((s, e) => s + e.lostScore, 0)
}

/* ═══════════════════════════════════════════════════════════════════
 * buildCrossEvidence —— 跨卷融合的「权威事实层」（2026-11-24 新增）
 *
 * 设计铁律：所有跨卷统计量（出现卷数 / 累计失分 / 趋势 / 严重度 /
 * 三层占比 / 是否建议辅导）全部由本函数用代码算出，AI 只做解释引用，
 * 禁止自己在 prompt 里数卷、加总、判断"顽固薄弱"。
 * ═══════════════════════════════════════════════════════════════════ */

/** 错因 → 失分性质（与 errorTaxonomy.LOSS_NATURE / structuredGrading 口径对齐） */
const LOSS_NATURE_GROUP = {
  CONCEPT: 'knowledge', FORMULA: 'knowledge', KNOWLEDGE: 'knowledge',
  MISREAD: 'strategy', CARELESS: 'strategy', INCOMPLETE: 'strategy',
  STRATEGY: 'strategy', SLIP: 'strategy', TIME: 'strategy',
  NOVEL: 'ability', MODEL: 'ability', REASON: 'ability',
}

/** 按 examDate 升序排列的卷序列（无日期按原顺序） */
function orderPapersByDate(papers) {
  return papers
    .map((p, idx) => ({ p, idx, date: String(p.examDate || '') }))
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))
}

/**
 * 从逐卷 rows 聚合出跨卷频次证据。
 * @param {Array} papers 已完成 Step1 的 papers（含 rows / summary / examDate / deepReport）
 * @returns {object|null} crossEvidence —— 直接注入跨卷与辅导规划 Prompt
 */
export function buildCrossEvidence(papers) {
  if (!papers?.length) return null
  const ordered = orderPapersByDate(papers)

  // ── 1) 知识点频次：按卷去重计数，逐卷失分序列算趋势 ──
  const kpMap = new Map()
  for (const { p, idx } of ordered) {
    for (const r of p.rows || []) {
      const lost = Number(r.lostScore) || 0
      if (!(lost > 0)) continue
      const kp = r.knowledgePointStandard || r.knowledgePoint || r.topic || '未归类'
      if (!kpMap.has(kp)) {
        kpMap.set(kp, { knowledgePoint: kp, lostScore: 0, errorCount: 0, paperIdx: new Set(),
          perPaper: [], natureCount: { knowledge: 0, strategy: 0, ability: 0 },
          gaokaoScoreWeight: null, gaokaoPct: null, quotes: [] })
      }
      const k = kpMap.get(kp)
      k.lostScore += lost
      k.errorCount += 1
      k.paperIdx.add(idx)
      const group = LOSS_NATURE_GROUP[r.errorType] || 'ability'
      k.natureCount[group] += lost
      if (r.gaokaoScoreWeight != null) k.gaokaoScoreWeight = r.gaokaoScoreWeight
      if (r.gaokaoPct != null) k.gaokaoPct = r.gaokaoPct
      const quote = String(r.evidenceQuote || r.studentAnswer || '').replace(/\s+/g, ' ').slice(0, 120)
      if (quote && quote !== '（空白）' && k.quotes.length < 3) {
        k.quotes.push({ paper: idx + 1, no: r.no, quote })
      }
    }
  }
  // 逐卷失分（用 summary.kpRank 精确取，避免 rows 缺字段）
  for (const { p, idx } of ordered) {
    for (const k of p.summary?.kpRank || []) {
      const target = kpMap.get(k.knowledgePoint)
      if (target) target.perPaper.push({ paper: idx + 1, examName: p.examName, lost: k.lostScore, qnos: k.questions || [] })
    }
  }

  const kpFrequency = [...kpMap.values()].map((k) => {
    const paperCount = k.paperIdx.size
    const seq = k.perPaper.slice().sort((a, b) => a.paper - b.paper).map((x) => x.lost)
    let trend = 'stable'
    if (seq.length >= 2) {
      const first = seq[0], last = seq[seq.length - 1]
      const upDown = seq.some((v, i) => i > 0 && v > seq[i - 1]) && seq.some((v, i) => i > 0 && v < seq[i - 1])
      if (upDown && Math.abs(last - first) >= 2) trend = 'volatile'
      else if (last - first >= 1.5) trend = 'worsening'
      else if (first - last >= 1.5) trend = 'improving'
    }
    const nature = Object.entries(k.natureCount).sort((a, b) => b[1] - a[1])[0]?.[0] || 'ability'
    let severity = 'P2'
    if (paperCount >= 2 && nature === 'knowledge' && k.lostScore >= 6) severity = 'P0'
    else if (paperCount >= 2 && (trend === 'volatile' || trend === 'worsening')) severity = 'P1'
    return {
      knowledgePoint: k.knowledgePoint,
      paperCount, errorCount: k.errorCount, lostScore: Math.round(k.lostScore * 10) / 10,
      hitPapers: [...k.paperIdx].map((i) => i + 1),
      perPaper: k.perPaper,
      trend, severity, nature,
      gaokaoScoreWeight: k.gaokaoScoreWeight, gaokaoPct: k.gaokaoPct,
      evidenceQuotes: k.quotes,
    }
  }).sort((a, b) => {
    const rank = { P0: 0, P1: 1, P2: 2 }
    return rank[a.severity] - rank[b.severity] || b.lostScore - a.lostScore
  })

  // ── 2) 错因频次 ──
  const errMap = new Map()
  for (const { p, idx } of ordered) {
    for (const e of p.summary?.errorRank || []) {
      if (!errMap.has(e.code)) {
        errMap.set(e.code, { errorType: e.code, name: e.name, lostScore: 0, count: 0,
          paperIdx: new Set(), nature: LOSS_NATURE_GROUP[e.code] || 'ability' })
      }
      const x = errMap.get(e.code)
      x.lostScore += e.lostScore
      x.count += e.count
      x.paperIdx.add(idx)
    }
  }
  const errorFrequency = [...errMap.values()].map((e) => ({
    ...e, paperCount: e.paperIdx.size, lostScore: Math.round(e.lostScore * 10) / 10,
    hitPapers: [...e.paperIdx].map((i) => i + 1), paperIdx: undefined,
  })).sort((a, b) => b.lostScore - a.lostScore)

  // ── 3) 三层失分汇总（各卷已有代码算好的 threeLayer，直接相加）──
  const threeLayerTotals = { knowledge: 0, strategy: 0, ability: 0, totalLost: 0,
    knowledgePct: 0, strategyPct: 0, abilityPct: 0 }
  for (const p of papers) {
    const t = p.summary?.threeLayer
    if (!t) continue
    threeLayerTotals.knowledge += t.knowledge || 0
    threeLayerTotals.strategy += t.strategy || 0
    threeLayerTotals.ability += t.ability || 0
  }
  threeLayerTotals.totalLost = Math.round((threeLayerTotals.knowledge + threeLayerTotals.strategy + threeLayerTotals.ability) * 10) / 10
  if (threeLayerTotals.totalLost > 0) {
    for (const key of ['knowledge', 'strategy', 'ability']) {
      threeLayerTotals[`${key}Pct`] = Math.round(threeLayerTotals[key] / threeLayerTotals.totalLost * 1000) / 10
    }
  }

  // ── 4) 代码先算辅导建议（AI 只能引用 ruleId，不得自行判断）──
  const p0Count = kpFrequency.filter((k) => k.severity === 'P0').length
  let suggestedDecision
  if (threeLayerTotals.knowledgePct >= 40 && p0Count >= 2) {
    suggestedDecision = { level: '强烈建议一对一', ruleId: 'R1',
      reasons: [
        `三层失分中「知识性」占 ${threeLayerTotals.knowledgePct}%（≥40% 阈值）`,
        `跨卷顽固薄弱点（P0）共 ${p0Count} 个（≥2 阈值）`,
        `知识性失分 ${threeLayerTotals.knowledge} 分属知识空洞，无法靠自主刷题解决`,
      ] }
  } else if (threeLayerTotals.strategyPct >= 60 && threeLayerTotals.knowledgePct < 20) {
    suggestedDecision = { level: '暂不需要（自主刷题）', ruleId: 'R2',
      reasons: [
        `三层失分中「策略/习惯性」占 ${threeLayerTotals.strategyPct}%（≥60% 阈值）`,
        `知识性失分仅占 ${threeLayerTotals.knowledgePct}%（<20% 阈值）`,
        '失分主因是习惯问题而非知识空洞，无需报班，建议自主限时刷题 + 订正',
      ] }
  } else {
    suggestedDecision = { level: '建议短期专项', ruleId: 'R3',
      reasons: [
        `三层失分：知识性 ${threeLayerTotals.knowledgePct}% / 策略性 ${threeLayerTotals.strategyPct}% / 能力性 ${threeLayerTotals.abilityPct}%`,
        `跨卷顽固薄弱点（P0）${p0Count} 个，未同时满足「强烈建议」条件`,
        '存在明确的局部漏洞，适合 2-4 周针对性专项，暂不需要长期一对一',
      ] }
  }

  // ── 5) 每卷证据摘要（≤3 条 / 卷，替代 deepReport 全文）──
  const evidenceDigest = ordered.map(({ p, idx }) => {
    const wrong = (p.rows || []).filter((r) => r.correct === false && Number(r.lostScore) > 0)
      .sort((a, b) => (b.lostScore || 0) - (a.lostScore || 0))
    return {
      index: idx + 1,
      examName: p.examName || `试卷${idx + 1}`,
      examDate: p.examDate || '',
      totalScore: p.summary?.totalScore ?? null,
      fullScore: p.summary?.fullScore ?? null,
      rate: p.summary?.rate ?? null,
      wrongCount: p.summary?.wrongCount ?? 0,
      topWeakKps: (p.summary?.kpRank || []).slice(0, 2).map((k) => k.knowledgePoint),
      evidenceDigest: wrong.slice(0, 3).map((r) => ({
        no: r.no,
        kp: r.knowledgePointStandard || r.knowledgePoint || r.topic || '未归类',
        lost: r.lostScore,
        quote: String(r.evidenceQuote || r.studentAnswer || '无原文证据').replace(/\s+/g, ' ').slice(0, 120),
      })),
    }
  })

  const fullScores = papers.map((p) => Number(p.summary?.fullScore) || 0)
  const totalScores = papers.map((p) => Number(p.summary?.totalScore) || 0)
  const sumFull = fullScores.reduce((a, b) => a + b, 0)
  const sumGot = totalScores.reduce((a, b) => a + b, 0)

  return {
    meta: {
      paperCount: papers.length,
      subject: papers[0]?.subject || '数学',
      grade: papers[0]?.grade || '高三',
      timeSpan: {
        from: ordered[0]?.p?.examDate || '',
        to: ordered[ordered.length - 1]?.p?.examDate || '',
      },
    },
    papers: evidenceDigest,
    kpFrequency,
    errorFrequency,
    threeLayerTotals,
    suggestedDecision,
    totals: {
      totalScore: Math.round(sumGot * 10) / 10,
      fullScore: sumFull,
      rate: sumFull ? Math.round(sumGot / sumFull * 1000) / 10 : 0,
      totalLost: threeLayerTotals.totalLost,
    },
  }
}

/* ---------------------------------------------------------------- 解析 AI 结果 */

export function parseGradeJson(raw) {
  const text = String(raw || '').trim()
  if (!text) return []
  // 去掉 markdown 代码块
  const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1))
    return Array.isArray(obj?.results) ? obj.results : []
  } catch (err) {
    console.warn('[paperAnalysis] JSON 解析失败:', err?.message)
    return []
  }
}

/* ---------------------------------------------------------------- 表格渲染 */

/** 生成整卷逐题表（Markdown） */
export function renderFullTable(rows) {
  const lines = [
    '| 题号 | 题型 | 分值 | 知识点 | 考点 | 高考权重 | 考察方向 | 难度 | 学生答案 | 正确答案 | 得分 |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const r of rows) {
    // 解答题没有"标准答案"，展示参考解答要点摘要而不是"（未知）"
    const answerCell =
      r.standardAnswer ||
      (r.referenceSummary ? r.referenceSummary.slice(0, 80) : '（见参考解答）')
    const kpCell = r.knowledgePointStandard || r.knowledgePoint || '—'
    const epCell = r.examPointStandard || '—'
    const wCell =
      r.gaokaoScoreWeight != null ? `${r.gaokaoScoreWeight}分(${r.gaokaoPct}%)` : '—'
    lines.push(
      `| ${r.no} | ${r.qtype} | ${r.fullScore} | ${kpCell} | ${epCell} | ${wCell} | ` +
        `${r.examineDirection || r.topic || '—'} | ${r.difficulty || '—'} | ` +
        `${r.studentAnswer || '（空白）'} | ${answerCell} | ` +
        `${r.needConfirm ? '待确认' : r.score} |`,
    )
  }
  return lines.join('\n')
}

/** 生成错题错因表（Markdown）—— 对应课件的客观题/主观题两表 */
export function renderWrongTables(rows) {
  const objective = rows.filter(
    (r) => !r.correct && ['单选题', '多选题', '填空题'].includes(r.qtype),
  )
  const subjective = rows.filter(
    (r) => !r.correct && ['解答题'].includes(r.qtype),
  )

  const out = []
  if (objective.length) {
    out.push('#### 客观题错题分析')
    out.push('')
    out.push('| 题号 | 题型 | 分值 | 错误类型 | 深度原因分析 | 所涉知识点 |')
    out.push('|---|---|---|---|---|---|')
    for (const r of objective) {
      out.push(
        `| ${r.no} | ${r.qtype} | ${r.fullScore} | ${r.errorTypeName || '待确认'} | ` +
          `${(r.deepReason || r.confirmReason || '—').replace(/\n/g, '<br>')} | ${r.knowledgePoint || '—'} |`,
      )
    }
    out.push('')
  }
  if (subjective.length) {
    out.push('#### 主观题错题分析')
    out.push('')
    out.push('| 题号 | 题型 | 分值 | 错误类型 | 错误节点分析 | 所涉知识点 |')
    out.push('|---|---|---|---|---|---|')
    for (const r of subjective) {
      const steps = r.steps
        ? `①审题：${r.steps.step1 || '—'}<br>②思路：${r.steps.step2 || '—'}<br>③卡点：${r.steps.step3 || '—'}`
        : r.deepReason || '—'
      out.push(
        `| ${r.no} | ${r.qtype} | ${r.fullScore} | ${r.errorTypeName || '待确认'} | ` +
          `${steps.replace(/\n/g, '<br>')} | ${r.knowledgePoint || '—'} |`,
      )
    }
    out.push('')
  }
  return out.join('\n')
}

/** 生成汇总（错因排序 + 知识点排序） */
export function renderSummary(summary) {
  const out = ['#### 错因失分排序', '']
  if (!summary.errorRank.length) {
    out.push('本次无错题。')
  } else {
    out.push('| 排序 | 错误类型 | 失分 | 题数 | 涉及题号 | 失分性质 | 改进方向 |')
    out.push('|---|---|---|---|---|---|---|')
    summary.errorRank.forEach((e, i) => {
      out.push(
        `| ${i + 1} | ${e.name} | ${e.lostScore} | ${e.count} | ${e.questions.join('、')} | ${e.lossNature} | ${e.advice} |`,
      )
    })
  }
  out.push('')
  out.push('#### 知识点失分排序（按高考权重 × 失分 排优先级）')
  out.push('')
  if (!summary.kpRank.length) {
    out.push('本次无失分。')
  } else {
    out.push('| 排序 | 知识点 | 考点 | 高考专题 | 高考单卷分值 | 失分 | 题数 | 涉及题号 |')
    out.push('|---|---|---|---|---|---|---|---|')
    summary.kpRank.forEach((k, i) => {
      const w = k.gaokaoScoreWeight != null ? `${k.gaokaoScoreWeight}分` : '—'
      out.push(
        `| ${i + 1} | ${k.knowledgePoint} | ${k.examPoint || '—'} | ${k.gkTopicName || '—'} | ${w} | ` +
          `${k.lostScore} | ${k.count} | ${k.questions.join('、')} |`,
      )
    })
    out.push('')
    const systemic = summary.kpRank.filter((k) => k.isSystemicGap)
    if (systemic.length) {
      out.push(
        `> ⚠️ 高考高频但失分明显的知识点（需专项突破）：${systemic.map((k) => k.knowledgePoint).join('、')}`,
      )
    }
  }
  return out.join('\n')
}
