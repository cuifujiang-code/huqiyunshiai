/**
 * 学生试卷分析完整流程（编排层）
 *
 * 流程：
 *   1. 学生上传：试卷（必需）+ 答题卷（必需）+ 答案文件（可选）
 *   2. 识别试卷 → 题号/题型/题干/选项/分值
 *   3. 识别答题卷 → 学生每题作答
 *   4. 答案获取（优先级）：
 *        ① 上传的答案文件
 *        ② 试卷库 paper 表同一份卷的答案
 *        ③ 题库 teacher_question_bank 中的同一道题（题干相似度匹配）
 *        ④ 都没有 → 该题标记「待确认」，不强行判分
 *   5. 批改 + 错因归因（AI，失败则规则兜底）
 *   6. 输出：整卷逐题表 + 错因表 + 汇总
 *   7. 多份试卷 → 各自分析后统一汇总
 */
import {
  parseExamStructure,
  parseExamFromDocx,
  parseExamFromPdf,
  parseStudentAnswers,
  parseAnswerFile,
  extractStandardAnswers,
} from './paperRecognizer.js'
import { resolveAnswers } from './answerResolver.js'
import { injectInferredRubrics } from './rubricInference.js'
import {
  gradeAndAnalyze,
  mergePapers,
  buildCrossEvidence,
  renderFullTable,
  renderWrongTables,
  renderSummary,
} from './paperAnalysisEngine.js'
import {
  generateSinglePaperReport,
  generateCrossPaperReport,
  generateTutoringPlan,
  buildFallbackReport,
} from './paperDeepReport.js'
import { loadGaokaoBenchmark } from './gaokaoBenchmark.js'
import { getSolveScores, getExamQuestionKnowledge } from './knowledgeBenchmark.js'
import { saveMistakesFromAnalysis } from './mistakeBookStore.js'

/* ---------------------------------------------------------------- 主流程 */

/**
 * @param {object} input
 * @param {Array} input.papers [{
 *   examName, examDate, subject, grade,
 *   examFile?: {buffer, fileName},        // 试卷（原卷）
 *   examText?: string,                     // 或直接给文本
 *   answerSheet?: {buffer, fileName, mimeType}, // 答题卷
 *   answerSheetText?: string,              // 或直接给识别文本
 *   answerFile?: {buffer, fileName},       // 标准答案文件（可选）
 *   uploadedAnswers?: {题号: 答案},         // 或直接给答案映射
 * }]
 */
export async function analyzePapers(input) {
  const { papers = [], subject = '数学', grade = '高三', userId = '', onProgress } = input
  const benchmark = loadGaokaoBenchmark()
  // 异步任务模式下由 worker 注入；同步接口不传时为 no-op，业务逻辑零改动
  const emit = typeof onProgress === 'function' ? onProgress : () => {}

  // 进度埋点：三段式 emit(stage, progress, message)，同步接口不传 onProgress 时为 no-op。
  //   ocr(8) → grading(每卷 10~50) → report(每卷 55~92) → done(100, 由 worker 标记)
  const total = papers.length || 1
  emit('ocr', 8, '正在 OCR 识别试卷与答题卷…')
  const results = []
  for (let i = 0; i < papers.length; i++) {
    const p = papers[i]
    emit('grading', 10 + Math.round((40 * i) / total), `AI 正在逐题分析第 ${i + 1}/${total} 份试卷…`)
    try {
      const r = await analyzeOnePaper(p, { subject, grade, benchmark, userId })
      results.push(r)
    } catch (err) {
      console.error('[paperAnalysis] 单份试卷分析失败:', err?.message)
      results.push({
        examName: p.examName || '未命名试卷',
        examDate: p.examDate || '',
        subject: p.subject || subject,
        error: err?.message || String(err),
        rows: [],
        summary: null,
      })
    }
  }

  // ═══ Step 1：逐卷独立深度诊断 ═══
  // ⚠️ 上下文隔离（串号 Bug 修复）：每卷生成唯一的 sessionId，独立快照、独立会话，
  //    上一卷的 deepReport / 任何结果都绝不会进入下一卷的 prompt。
  // ⚠️ 串行执行：并发会同时打满配额并触发限流
  emit('report', 55, '正在生成逐卷深度诊断报告…')
  let deepIdx = 0
  for (const r of results) {
    if (r.error) continue
    deepIdx += 1
    emit('report', 55 + Math.round((30 * deepIdx) / total), `正在生成第 ${deepIdx}/${total} 份深度诊断报告…`)
    const sessionId = `deep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    try {
      const gen = await generateSinglePaperReport(r, {
        label: `PaperDeepReport:${(r.examName || '').slice(0, 20)}`,
        sessionId,
      })
      r.deepReport = gen.report || ''
      r.deepProvider = gen.provider || ''
      r.deepError = gen.error || ''
      r.deepMissing = gen.missing || []
      r.deepValidationFailed = !!gen.validationFailed
      if (!r.deepReport) {
        if (gen.validationFailed) {
          // 数据权威校验失败：这是硬错误，用结构化数据兜底正文，但保留失败标记，
          // 前端会显示「单卷分析生成失败」红标，绝不允许把错误的 AI 正文交出去。
          console.error(`[paperAnalysis] 单卷数据校验失败，改用结构化兜底：${gen.error}`)
          r.deepReport = buildFallbackReport(r)
          r.deepFallback = true
          r.dataConflict = true
        } else {
          // 普通 AI 故障 → 结构化兜底
          r.deepReport = buildFallbackReport(r)
          r.deepFallback = true
        }
      }

      // ═══ 错题本归集（诊断 → 错题本闭环）═══
      // 错题来源是判分引擎（不依赖 AI 报告），故普通兜底也照常写入；
      // 仅当 dataConflict（分数权威校验失败、数据不可信）时跳过。
      // 题干通过 r.questionStems 按题号透传；store 内部全链路降级，绝不卡死主流程。
      if (!r.dataConflict && userId) {
        try {
          const wrongRows = (r.rows || []).filter((q) => q && q.correct === false)
          r.mistakesSaved = await saveMistakesFromAnalysis(
            userId,
            { examName: r.examName, examDate: r.examDate, subject: r.subject, grade: r.grade },
            wrongRows,
            r.questionStems || {},
          )
        } catch (e) {
          // 双保险：即使 store 层抛出，也不影响分析报告返回
          console.warn('[paperAnalysis] 错题归集异常（已忽略，不影响分析）:', e?.message)
          r.mistakesSaved = 0
        }
      }
    } catch (err) {
      console.warn('[paperAnalysis] 单卷深度诊断异常:', err?.message)
      r.deepReport = buildFallbackReport(r)
      r.deepFallback = true
      r.deepError = err?.message || String(err)
    }
  }

  // ═══ Step 2：多卷对比分析 ═══
  // 输入 = 代码算好的 crossEvidence（频次/趋势/决策建议）+ 各卷精简证据摘要
  // ⚠️ 不再把单卷 deepReport 全文塞进 Prompt（控量 + 防模型自己数错频次）
  let crossReport = ''
  let crossError = ''
  let crossMissing = []
  let crossEvidence = null
  let tutoringPlan = null
  let tutoringReport = ''
  let tutoringError = ''
  let tutoringValidationFailed = false
  let tutoringFallback = false

  if (results.length > 1) {
    // 权威事实层：所有跨卷统计由代码算，AI 只引用
    crossEvidence = buildCrossEvidence(results)

    emit('report', 92, '正在生成多卷对比报告…')
    try {
      const cross = await generateCrossPaperReport(results, {
        label: 'PaperCrossReport',
        sessionId: `cross-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        crossEvidence,
      })
      crossReport = cross.report || ''
      crossError = cross.error || ''
      crossMissing = cross.missing || []
    } catch (err) {
      crossError = err?.message || String(err)
      console.warn('[paperAnalysis] 多卷对比分析异常:', crossError)
    }

    // ═══ Step 3：辅导规划（独立第三次 AI 调用）═══
    // 决策规则由代码先算（crossEvidence.suggestedDecision），AI 只解释；
    // 篡改决策/越界 → 自动重试 → 仍失败则结构化兜底，绝不把不可信结果交出去。
    const constraints = input.tutoringConstraints || undefined
    emit('report', 96, '正在生成辅导决策与排课计划…')
    try {
      const tutoring = await generateTutoringPlan(crossEvidence, {
        label: 'TutoringPlan',
        sessionId: `tutor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        tutoringConstraints: constraints,
      })
      tutoringPlan = tutoring.plan || null
      tutoringReport = tutoring.report || ''
      tutoringError = tutoring.error || ''
      tutoringValidationFailed = !!tutoring.validationFailed
      tutoringFallback = !!tutoring.fallback
    } catch (err) {
      tutoringError = err?.message || String(err)
      console.warn('[paperAnalysis] 辅导规划异常:', tutoringError)
    }
  }

  const merged = results.length > 1 ? mergePapers(results) : null
  if (merged) {
    merged.crossReport = crossReport
    merged.crossError = crossError
    merged.crossMissing = crossMissing
    merged.tutoringReport = tutoringReport
  }

  return {
    paperCount: results.length,
    papers: results.map((r) => ({
      examName: r.examName,
      examDate: r.examDate,
      subject: r.subject,
      error: r.error || null,
      rows: r.rows,
      summary: r.summary,
      tables: r.tables,
      answerSources: r.answerSources || {},
      unresolvedQuestions: r.unresolvedQuestions || [],
      visionGradedCount: r.visionGradedCount || 0,
      visionError: r.visionError || '',
      aiProvider: r.aiProvider || '',
      aiNotice: r.aiNotice || '',
      /** Step 1：单卷深度诊断全文（Markdown） */
      deepReport: r.deepReport || '',
      deepProvider: r.deepProvider || '',
      deepFallback: !!r.deepFallback,
      deepError: r.deepError || '',
      deepMissing: r.deepMissing || [],
      /** 数据权威校验失败（AI 正文与结构化分数冲突） */
      deepValidationFailed: !!r.deepValidationFailed,
      /** 数据存在异常，前端应显示红标提示核对原始试卷 */
      dataConflict: !!r.dataConflict,
      /** 本卷写入错题本的条数（0 表示无错题 / 未配置 DB / 数据冲突跳过） */
      mistakesSaved: r.mistakesSaved || 0,
      /** 解析层护栏：缺分题数 / 跳号标记（前端需显著提示核对） */
      parseDiagnostics: r.parseDiagnostics || { missingScoreCount: 0, jumpDetected: false, jumpGaps: [] },
      /** 细则推断护栏（仅非高三缺细则卷触发） */
      rubricMeta: r.rubricMeta || { enabled: false, injected: 0 },
      /** 主脑视觉复核状态（前端显示 AI 深度复核中）*/
      brainReview: r.brainReview || null,
    })),
    merged,
    /** Step 2：多卷对比分析全文（Markdown） */
    crossReport,
    crossError,
    crossMissing,
    /** 跨卷权威事实层（频次/趋势/决策建议；代码算，前端可用于结构化展示） */
    crossEvidence,
    /** Step 3：辅导决策与排课计划 */
    tutoringPlan,
    /** Step 3：辅导规划 Markdown 报告 */
    tutoringReport,
    tutoringError,
    tutoringValidationFailed,
    /** true=AI 连续失败/篡改，已用结构化兜底（前端应标注"降级生成"） */
    tutoringFallback,
    benchmarkVersion: benchmark?.version || null,
  }
}

/* ---------------------------------------------------------------- 单份试卷 */

async function analyzeOnePaper(paper, ctx) {
  // userId 必须由编排层透传：错题归集与诊断飞轮 hook 都依赖它
  const { userId = '' } = ctx
  const {
    examName = '未命名试卷',
    examDate = '',
    subject = ctx.subject,
    grade = ctx.grade,
  } = paper

  // ── 1. 识别试卷 ──
  // 分值四级来源的 ②③④ 层可由调用方注入（细则/AI/自定义兜底）。
  // ⚠️ 高一/高二不传默认兜底 → 缺分题会被标 missingScore，前端提示核对，绝不按高三模板硬填。
  const parseOpts = {
    grade,
    scoringRubricScores: paper.scoringRubricScores || null,
    aiScores: paper.aiScores || null,
    defaultScores: paper.defaultScores === undefined ? undefined : paper.defaultScores,
  }
  let questions = []
  let examText = paper.examText || ''
  let examIsScanned = false
  if (paper.examFile?.buffer) {
    const name = String(paper.examFile.fileName || '').toLowerCase()
    if (name.endsWith('.docx')) {
      const parsed = await parseExamFromDocx(paper.examFile.buffer, parseOpts)
      questions = parsed.questions
      examText = examText || parsed.text
    } else if (name.endsWith('.pdf')) {
      // PDF 必须走 pdf-parse 提取文字层，不能按 utf8 解码（那样全是乱码）
      const parsed = await parseExamFromPdf(paper.examFile.buffer, parseOpts)
      questions = parsed.questions
      examText = examText || parsed.text
      examIsScanned = !!parsed.isScanned
    } else if (name.endsWith('.txt') || name.endsWith('.md')) {
      examText = paper.examFile.buffer.toString('utf8')
      questions = parseExamStructure(examText, parseOpts)
    } else {
      examText = examText || paper.examFile.buffer.toString('utf8')
      questions = parseExamStructure(examText, parseOpts)
    }
  } else if (examText) {
    questions = parseExamStructure(examText, parseOpts)
  }
  // 解析层元数据：缺分/跳号标记，供报告页显著提示
  const parseDiagnostics = {
    missingScoreCount: questions.missingScoreCount || 0,
    jumpDetected: !!questions.jumpDetected,
    jumpGaps: questions.jumpGaps || [],
  }
  if (!questions.length) {
    if (examIsScanned) {
      throw new Error(
        '该试卷 PDF 没有文字层（扫描件），无法直接解析题目。' +
          '请上传可复制文字的 PDF，或改用「试卷原卷 + 答题卷照片」的方式。',
      )
    }
    throw new Error('未能从试卷中解析出题目结构（请确认上传的是可解析的试卷文件）')
  }

  // ── 2. 识别答题卷 ──
  let studentAnswers = {}
  const answerSheetImages = []
  /** OCR 逐页原文 —— 供视觉批改推断题号，省掉一次版面扫描调用 */
  let ocrParts = null

  if (paper.answerSheetImages?.length) {
    // 学生上传了答题卷照片 → 客观题用 OCR 抽选项，解答题走 AI 视觉批改
    answerSheetImages.push(...paper.answerSheetImages)
    try {
      const ocr = await recognizeAnswerSheetImages(answerSheetImages)
      studentAnswers = Object.fromEntries(ocr.answers || [])
      ocrParts = ocr.parts || null
    } catch (err) {
      console.warn('[paperAnalysis] 答题卷 OCR 失败（解答题仍走视觉批改）:', err?.message)
    }
  } else if (paper.answerSheetText) {
    studentAnswers = Object.fromEntries(parseStudentAnswers(paper.answerSheetText))
  } else if (paper.answerSheet?.buffer) {
    const name = String(paper.answerSheet.fileName || '').toLowerCase()
    if (name.endsWith('.txt') || name.endsWith('.md')) {
      studentAnswers = Object.fromEntries(
        parseStudentAnswers(paper.answerSheet.buffer.toString('utf8')),
      )
    } else if (name.endsWith('.docx')) {
      const { extractTextFromDocxBuffer } = await import('./docxTextExtract.js')
      studentAnswers = Object.fromEntries(
        parseStudentAnswers(await extractTextFromDocxBuffer(paper.answerSheet.buffer)),
      )
    } else {
      // 答题卷文件可能是 PDF（扫描版）或图片。
      // ⚠️ 不能直接把文件字节当图片 base64 送豆包 —— PDF 会触发
      //    Ark 的 "Invalid base64 image_url"（400），整份分析直接中断。
      //    必须先按真实格式分流：PDF → 逐页渲染成 PNG，再走视觉通道。
      const { isPdfBuffer, isImageBuffer, pdfBufferToImages } = await import('./pdfToImages.js')
      const buf = paper.answerSheet.buffer

      if (isPdfBuffer(buf)) {
        // PDF 答题卷：先看有没有文字层，有就直接取文本；没有（扫描件）则渲染成图片
        const pdfText = await extractPdfTextSafe(buf)
        if (pdfText && pdfText.trim().length >= 20) {
          studentAnswers = Object.fromEntries(parseStudentAnswers(pdfText))
        } else {
          const pages = await pdfBufferToImages(buf, { scale: 2, maxPages: 20 })
          answerSheetImages.push(...pages)
          const ocr = await recognizeAnswerSheetImages(answerSheetImages)
          studentAnswers = Object.fromEntries(ocr.answers || [])
          ocrParts = ocr.parts || null
        }
      } else if (isImageBuffer(buf)) {
        // 图片答题卷 → 手写 OCR
        const ocr = await recognizeAnswerSheetBuffer(paper.answerSheet)
        studentAnswers = Object.fromEntries(ocr.answers || [])
        ocrParts = ocr.parts || null
      } else {
        throw new Error(
          `答题卷格式无法识别：${name || '未知文件'}。` +
            '请上传图片（png/jpg/webp）、PDF 或 Word 答题卷；' +
            '扫描版 PDF 会自动转成图片后识别。',
        )
      }
    }
  }

  // ── 3. 答案获取 ──
  // 试卷本身若是「解析版」（含【答案】标记），直接从中取标准答案 —— 最准
  const extracted = extractStandardAnswers(examText)
  const referenceSolutions = extracted.__reference || {}
  delete extracted.__reference
  let uploadedAnswerMap = extracted
  if (paper.answerFile?.buffer) {
    const parsed = await parseAnswerFile(paper.answerFile.buffer, paper.answerFile.fileName)
    uploadedAnswerMap = parsed.answers || {}
  }
  if (paper.uploadedAnswers) {
    for (const [k, v] of Object.entries(paper.uploadedAnswers)) {
      if (v !== undefined && v !== null && String(v).trim()) {
        uploadedAnswerMap[String(Number(k))] = String(v).trim()
      }
    }
  }

  const qWithAns = questions.map((q) => ({
    ...q,
    uploadedAnswer: uploadedAnswerMap[String(q.no)] || '',
  }))

  const { answers, sources, unresolved } = await resolveAnswers(qWithAns, {
    subject,
    title: examName,
    grade,
  })

  // ── 4. 合并标准答案 + 标注来源 ──
  const enriched = qWithAns.map((q) => {
    const a = answers.get(q.no)
    const match = a?.match || null
    // 解答题分值：试卷只给总分，缺每题分 → 用官方评分细则的分值表补全
    let score = q.score || 0
    if (!score && q.qtype === '解答题') {
      const ss = getSolveScores(examName)
      score = Number(ss[String(q.no)] || 0)
    }
    // 知识点：优先题库匹配结果；没有则用真题逐题标准知识点兜底
    let kp = match?.knowledgePoint || q.knowledgePoint || ''
    let examPoint = ''
    let gkTopicName = ''
    let examineDirection = q.examineDirection || ''
    if (!kp) {
      const ek = getExamQuestionKnowledge(examName, q.no)
      if (ek) {
        kp = ek.epName || ek.kpName
        examPoint = ek.epName
        gkTopicName = ek.gkTopicName
      }
    }
    if (!examineDirection) {
      const ek2 = getExamQuestionKnowledge(examName, q.no)
      const goal = ek2?.goal || ''
      if (goal) examineDirection = goal.split(/[。；]/)[0].slice(0, 60)
    }
    return {
      ...q,
      score,
      answer: a?.answer || '',
      answerSource: a?.source || '未获取',
      knowledgePoint: kp,
      examPointHint: examPoint,
      gkTopicHint: gkTopicName,
      examineDirection,
      topic: match?.topic || q.topic || '',
      difficulty: match?.difficulty || q.difficulty || '',
      studentAnswer: studentAnswers[String(q.no)] ?? '',
      referenceSolution: referenceSolutions[String(q.no)] || '',
    }
  })

  // ── 4.5 无细则卷：推断评分细则草案（仅非高三、缺细则主观题） ──
  // 高三默认跳过（已有官方细则，避免多余调用与回归风险）；
  // 草案经三重校验（Σ=满分/每点<=满分/客观题分值匹配）后才注入判卷 Prompt。
  let rubricMeta = { enabled: false, injected: 0 }
  let rubricQuestions = enriched
  try {
    const injected = await injectInferredRubrics(enriched, {
      enable: paper.enableRubricInference,
      grade,
      label: 'RubricInference',
    })
    rubricQuestions = injected.questions
    rubricMeta = injected.meta
    if (rubricMeta.injected > 0) {
      console.log('[paperAnalysis] 细则草案已注入', {
        count: rubricMeta.injected,
        source: rubricMeta.source,
      })
    }
  } catch (err) {
    console.warn('[paperAnalysis] 细则推断异常（不影响原判卷链路）:', err?.message)
  }

  // ── 5. 解答题 AI 视觉批改（仅当上传了答题卷照片） ──
  // 手写数学解答的 OCR 会断掉推导链，因此解答题直接看原图判分；
  // 客观题仍走精确匹配（answerResolver），两者互不干扰。
  const visionGrades = new Map()
  let visionError = ''
  /** 兜底分值要回写到题目上，否则逐题表里解答题满分显示 0 */
  const scoreFix = new Map()

  if (answerSheetImages.length) {
    // ⚠️ 不要再用 score > 0 卡准入：很多试卷只给「解答题共 34 分」的总分，
    //    逐题分值是 0，此时若直接跳过，解答题就完全不会被 AI 批改。
    //    这里对缺分值的解答题补一个兜底分值（见 fallbackSubjectiveScore）。
    const subjective = rubricQuestions
      .filter((q) => q.qtype === '解答题')
      .map((q) => {
        if (q.score > 0) return q
        const fixed = fallbackSubjectiveScore(q, rubricQuestions, examName)
        scoreFix.set(Number(q.no), fixed)
        return { ...q, score: fixed }
      })
    if (subjective.length) {
      try {
        const { gradeSubjectiveWithVision } = await import('./visualGrading.js')
        const res = await gradeSubjectiveWithVision({
          subjectiveQuestions: subjective,
          answerSheetImages,
          detectedQnos: Object.keys(studentAnswers).map(Number),
          ocrParts,
          onProgress: paper.onProgress,
        })
        for (const [k, v] of res.entries()) visionGrades.set(k, v)
      } catch (err) {
        visionError = err?.message || String(err)
        console.error('[paperAnalysis] 解答题视觉批改失败:', visionError)
      }
    }
  }

  // 把兜底分值回写（逐题表满分、汇总失分都要用）
  const enrichedWithScore = rubricQuestions.map((q) => {
    const fixed = scoreFix.get(Number(q.no))
    return fixed ? { ...q, score: fixed } : q
  })

  // 把视觉批改结果写回题目（覆盖 studentAnswer/答案，供引擎批改与归因）
  const mergedEnriched = enrichedWithScore.map((q) => {
    const vg = visionGrades.get(q.no)
    if (!vg) return q
    return {
      ...q,
      studentAnswer: vg.studentWork || q.studentAnswer,
      visionGrade: vg,
      // 视觉已判分 → 直接给出得分，避免重复走文本比对
      pregraded: {
        score: vg.score,
        maxScore: vg.maxScore,
        errorType: vg.errorType,
        errorNode: vg.errorNode,
        steps: vg.steps,
        correctParts: vg.correctParts,
        missingParts: vg.missingParts,
        comment: vg.comment,
      },
    }
  })

  // ── 6. 批改 + 归因 ──
  const graded = await gradeAndAnalyze({
    questions: mergedEnriched,
    meta: { examName, examDate, subject, grade },
    benchmark: ctx.benchmark,
  })

  // ── 6. 渲染表格 ──
  const tables = {
    full: renderFullTable(graded.rows),
    wrong: renderWrongTables(graded.rows),
    summary: renderSummary(graded.summary),
  }

  // ★ 题干透传（错题本闭环）：engine 输出的 graded.rows 不含题干，
  //   但上游 mergedEnriched（questions 解析结果）里有 stem。
  //   这里构造 no → stem 映射，供 Step1 写入错题表时按题号匹配。
  const questionStems = {}
  for (const q of mergedEnriched) {
    const no = String(q.no ?? '')
    if (!no) continue
    const stem = String(q.stem ?? '').trim()
    if (stem) questionStems[no] = stem
  }

  // ─── 诊断完成 → 异步同步到家长端规划（不阻塞学生看报告）───
  // 提取本次薄弱知识点，更新学生档案，并把命中知识点的 plan_nodes 置红。
  try {
    // 只取当前这份卷的判分结果（analyzeOnePaper 内没有外层的 results）
    const flat = Array.isArray(graded?.rows) ? graded.rows : []
    import('../teacher/diagnosisToPlanSync.js')
      .then((m) => m.syncDiagnosisToPlan({ userId, results: [{ rows: flat }] }))
      .then((r) => { if (r && !r.skipped) console.log('[paperAnalysis] 家长端红灯同步完成', r) })
      .catch((e) => console.warn('[paperAnalysis] 红灯同步失败', e?.message || e))
  } catch (e) {
    console.warn('[paperAnalysis] 红灯同步调度失败', e?.message || e)
  }

  return {
    examName,
    examDate,
    subject,
    grade,
    rows: graded.rows,
    summary: graded.summary,
    /** no → 题干文本（仅内部写入错题本用，不返回前端） */
    questionStems,
    tables,
    answerSources: Object.fromEntries(sources),
    unresolvedQuestions: unresolved,
    /** 解析层护栏：缺分题数 / 跳号标记（前端需显著提示核对） */
    parseDiagnostics,
    /** 细则推断护栏（仅非高三缺细则卷触发） */
    rubricMeta,
    aiError: graded.aiError || '',
    aiProvider: graded.aiProvider || '',
    aiNotice: buildAiNotice(graded),
    visionGradedCount: visionGrades.size,
    visionError,
    /** 主脑视觉复核队列（needConfirm 题异步精修）*/
    brainReview: graded.brainReview || null,
  }
}

/**
 * 生成 AI 降级提示
 * 某服务欠费/故障时会自动换用其它服务 —— 结果依然可用，
 * 但要明确告诉用户「哪部分精度下降」，避免误判为系统故障。
 */
function buildAiNotice(graded) {
  const notes = []
  if (graded.aiProvider && graded.aiProvider !== 'deepseek') {
    notes.push('错因归因由豆包模型完成')
  }
  if (graded.aiError) {
    notes.push('文本 AI 归因不可用，错因已按规则推断（精度略降）')
  }
  return notes.join('；')
}

/* ---------------------------------------------------------------- 答题卷图片 OCR */

/**
 * 解答题缺分值时的兜底分值
 *
 * 场景：试卷只写「解答题共 34 分」，逐题分值解析为 0。
 * 此时若不给分值，AI 视觉批改就没有「满分」参照，判分无从谈起，
 * 甚至整道题会被直接跳过。
 *
 * 兜底策略（按优先级）：
 *   ① 官方评分细则里有这道题的分值 → 直接用（getSolveScores）
 *   ② 按「解答题总分 ÷ 解答题题数」均分
 *   ③ 都没有 → 用高考常见解答题分值 12 分
 */
function fallbackSubjectiveScore(question, allQuestions, examName) {
  const ss = getSolveScores(examName || '')
  const known = Number(ss[String(question.no)] || 0)
  if (known > 0) return known

  const subjectiveNos = allQuestions.filter((q) => q.qtype === '解答题').map((q) => Number(q.no))
  if (subjectiveNos.length > 1) {
    const total = subjectiveNos.reduce((s, n) => {
      const q = allQuestions.find((x) => Number(x.no) === n)
      const explicit = Number(q?.score || 0)
      return s + explicit
    }, 0)
    // 已知总分可推算；否则用高考解答题常见总分 34 分的均分
    const assumeTotal = total > 0 ? total : 34
    const avg = Math.round((assumeTotal / subjectiveNos.length) * 2) / 2
    if (avg > 0) return avg
  }
  return 12
}

/**
 * 提取 PDF 文字层（失败返回空串，不抛错）
 * 扫描版 PDF 没有文字层 → 返回空 → 调用方改走「渲染成图片」路径。
 */
async function extractPdfTextSafe(buffer) {
  try {
    const { extractPdfText } = await import('./paperRecognizer.js')
    return (await extractPdfText(buffer)) || ''
  } catch (err) {
    console.warn('[paperAnalysis] PDF 文字层提取失败：', err?.message || err)
    return ''
  }
}

/** 多张答题卷图片 → 手写 OCR 文本 → 题号/答案映射（双通道，见 paperRecognizer.ocrAnswerSheetImages） */
async function recognizeAnswerSheetImages(images) {
  const { ocrAnswerSheetImages: ocr } = await import('./paperRecognizer.js')
  const res = await ocr(images)
  const merged = typeof res === 'string' ? res : res.combinedText
  return {
    answers: parseStudentAnswers(merged),
    rawText: merged,
    parts: typeof res === 'string' ? null : res.parts || null,
  }
}

async function recognizeAnswerSheetBuffer(answerSheet) {
  const { ocrAnswerSheetImages: ocr } = await import('./paperRecognizer.js')
  const buf = answerSheet.buffer
  const mime = answerSheet.mimeType || 'image/jpeg'
  const images = [
    {
      base64: Buffer.isBuffer(buf) ? buf.toString('base64') : String(buf),
      name: answerSheet.fileName || 'answer-sheet.jpg',
      mimeType: mime,
    },
  ]
  const res = await ocr(images)
  const merged = typeof res === 'string' ? res : res.combinedText
  return {
    answers: parseStudentAnswers(merged),
    rawText: merged,
    parts: typeof res === 'string' ? null : res.parts || null,
  }
}
