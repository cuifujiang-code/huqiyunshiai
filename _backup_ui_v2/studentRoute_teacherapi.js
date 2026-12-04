import { setNoCacheHeaders } from './apiResponse.js'
import { runPhotoSearch } from './student/photoSearchService.js'
import {
  getPhotoSearchRecord,
  isPhotoSearchStoreConfigured,
  listPhotoSearchHistory,
} from './student/photoSearchStore.js'
import { generateExamReviewReport, listExamReviewHistory } from './student/examReviewService.js'
import { analyzePapers } from './student/paperAnalysisService.js'
import { listMistakes, getMistakeById, markMistakeMastered } from './student/mistakeBookStore.js'
import { generateMistakeVariant } from './student/mistakeVariantService.js'
import { buildRadarDimensions } from './student/knowledgeRadar.js'
import * as textbookAssignments from './teacher/textbook/textbookAssignmentStore.js'
import * as classStore from './teacher/classStore.js'
// ★ 主脑视觉复核队列（异步精修 needConfirm 题）
import { queueSummary, getReviewResult, setItemVerdict } from './student/brainVisionReview.js'

/** base64 字符串 → Buffer（支持 data URL 与裸 base64） */
function decodeFilePayload(payload) {
  if (!payload) return null
  if (payload.buffer) return Buffer.from(payload.buffer)
  const b64 = String(payload.base64 || '').replace(/^data:[^;]+;base64,/, '')
  if (!b64) return null
  return Buffer.from(b64, 'base64')
}

export function registerStudentRoutes(app) {
  app.post('/api/student/photo-search', async (req, res) => {
    setNoCacheHeaders(res)
    const { userId, imageBase64, imageName } = req.body ?? {}

    if (!imageBase64?.trim()) {
      return res.status(400).json({ success: false, message: '请上传题目图片' })
    }

    try {
      const result = await runPhotoSearch({
        userId: userId?.trim() || null,
        imageBase64,
        imageName: imageName?.trim() || 'photo.jpg',
      })
      return res.json({
        success: true,
        message: result.source === 'bank' ? '已从题库匹配标准答案' : '搜题完成',
        result,
      })
    } catch (error) {
      console.error('[student/photo-search]', error)
      const searchStatus = (error && typeof error === 'object' && 'searchStatus' in error)
        ? error.searchStatus
        : undefined
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '拍照搜题失败',
        searchStatus,
      })
    }
  })

  app.get('/api/student/photo-search/history', async (req, res) => {
    setNoCacheHeaders(res)
    if (!isPhotoSearchStoreConfigured()) {
      return res.status(503).json({
        success: false,
        message: '历史记录服务未配置 Supabase',
      })
    }

    const userId = String(req.query.userId || '').trim()
    if (!userId) {
      return res.status(400).json({ success: false, message: '缺少 userId' })
    }

    try {
      const data = await listPhotoSearchHistory(userId, {
        page: req.query.page,
        pageSize: req.query.pageSize,
      })
      return res.json({ success: true, ...data })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '加载历史失败',
      })
    }
  })

  app.get('/api/student/photo-search/history/:id', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.query.userId || '').trim()
    const { id } = req.params

    try {
      const row = await getPhotoSearchRecord(userId, id)
      if (!row) return res.status(404).json({ success: false, message: '记录不存在' })
      return res.json({ success: true, item: row })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '加载记录失败',
      })
    }
  })

  /** 错题本列表：试卷诊断后归集的错题（按更新时间倒序） */
  app.get('/api/student/mistake-book', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.query.userId || '').trim()
    if (!userId) {
      return res.status(400).json({ success: false, message: '缺少 userId' })
    }
    try {
      const items = await listMistakes(userId, {
        subject: String(req.query.subject || ''),
        knowledgePoint: String(req.query.knowledgePoint || ''),
        limit: req.query.limit,
      })
      return res.json({ success: true, items, total: items.length })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '加载错题失败',
      })
    }
  })

  /** 知识掌握雷达：聚合错题 -> 6 大板块掌握度 */
  app.get('/api/student/knowledge-radar', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.query.userId || '').trim()
    if (!userId) return res.status(400).json({ success: false, message: '缺少 userId' })
    const subject = String(req.query.subject || '').trim()
    try {
      const mistakes = await listMistakes(userId, { limit: 1000, subject })
      const dimensions = buildRadarDimensions(mistakes)
      return res.json({ success: true, subject: subject || '全部', totalMistakes: mistakes.length, dimensions })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '加载知识雷达失败' })
    }
  })

  /** 举一反三：基于错题生成同知识点变式题（不落库） */
  app.post('/api/student/mistake-book/:id/variant', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.body?.userId || req.query?.userId || '').trim()
    if (!userId) return res.status(400).json({ success: false, message: '缺少 userId' })
    const id = String(req.params.id || '').trim()
    if (!id) return res.status(400).json({ success: false, message: '缺少错题 id' })
    try {
      const mistake = await getMistakeById(userId, id)
      if (!mistake) return res.status(404).json({ success: false, message: '错题不存在' })
      const variant = await generateMistakeVariant(mistake)
      return res.json({ success: true, variant })
    } catch (error) {
      console.error('[student/mistake-variant]', error)
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '生成变式题失败' })
    }
  })

  /** 标记错题已掌握（correct=true 写 mastered_at；false 仅记录练习痕迹） */
  app.post('/api/student/mistake-book/:id/mastered', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.body?.userId || '').trim()
    if (!userId) return res.status(400).json({ success: false, message: '缺少 userId' })
    const id = String(req.params.id || '').trim()
    if (!id) return res.status(400).json({ success: false, message: '缺少错题 id' })
    const correct = req.body?.correct !== false
    try {
      const result = await markMistakeMastered(userId, id, { correct })
      if (!result.ok) return res.status(400).json({ success: false, message: result.reason || '标记失败' })
      return res.json({ success: true, item: result.item })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '标记失败' })
    }
  })

  // ══════════════ 教辅书讲义：领取 / 我的讲义 / 详情 / 提交作答 ══════════════

  /** 凭分享码领取讲义（学生输入码或扫码后调用） */
  app.post('/api/student/textbook/claim', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.body?.studentId || '').trim()
    const shareCode = String(req.body?.shareCode || '').trim()
    if (!studentId) return res.status(400).json({ success: false, message: '缺少学生 ID' })
    if (!shareCode) return res.status(400).json({ success: false, message: '缺少分享码' })
    try {
      const r = await textbookAssignments.claimAssignment({ shareCode, studentId })
      if (!r.ok) return res.status(400).json({ success: false, message: r.reason })
      return res.json({ success: true, taskId: r.taskId, title: r.title, alreadyClaimed: r.alreadyClaimed })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '领取失败' })
    }
  })

  /** 我的讲义列表（已领取） */
  app.get('/api/student/textbook/list', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.query.studentId || '').trim()
    if (!studentId) return res.status(400).json({ success: false, message: '缺少学生 ID' })
    try {
      const items = await textbookAssignments.listForStudent(studentId)
      return res.json({ success: true, items, total: items.length })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '加载讲义失败' })
    }
  })

  /** 讲义详情（校验领取关系）：返回完整 TextbookDoc 供在线阅读与练习 */
  app.get('/api/student/textbook/detail', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.query.studentId || '').trim()
    const taskId = String(req.query.taskId || '').trim()
    if (!studentId || !taskId) return res.status(400).json({ success: false, message: '缺少 studentId 或 taskId' })
    try {
      const detail = await textbookAssignments.getDetailForStudent(studentId, taskId)
      if (!detail) return res.status(404).json({ success: false, message: '讲义不存在或未领取，请先凭分享码领取' })
      return res.json({ success: true, ...detail })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '加载讲义失败' })
    }
  })

  /** 提交练习作答：后端重新判题，答错归入错题本 */
  app.post('/api/student/textbook/submit', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.body?.studentId || '').trim()
    const taskId = String(req.body?.taskId || '').trim()
    if (!studentId || !taskId) return res.status(400).json({ success: false, message: '缺少 studentId 或 taskId' })
    try {
      const r = await textbookAssignments.submitAnswers({
        studentId, taskId,
        assignmentTitle: String(req.body?.assignmentTitle || ''),
        subject: String(req.body?.subject || '数学'),
        answers: req.body?.answers || [],
      })
      if (!r.ok) return res.status(400).json({ success: false, message: r.reason })
      return res.json({
        success: true,
        total: r.total, correct: r.correct, wrong: r.wrong,
        skipped: r.skipped, mistakesSaved: r.mistakesSaved,
        results: (r.graded || []).map(g => ({
          questionId: g.questionId, correct: g.correct,
          errorTypeName: g.errorTypeName || '', unverifiable: !!g.unverifiable,
        })),
      })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '提交失败' })
    }
  })

  // ══════════════ 班级组织：学生入班 / 我的班级 ══════════════

  /** 按邀请码预览班级（学生输入码后确认） */
  app.get('/api/student/classes/by-code', async (req, res) => {
    setNoCacheHeaders(res)
    const code = String(req.query.code || '').trim()
    if (!code) return res.status(400).json({ success: false, message: '请输入邀请码' })
    try {
      const cls = await classStore.getClassByJoinCode(code)
      if (!cls) return res.status(404).json({ success: false, message: '邀请码无效或班级已归档' })
      return res.json({ success: true, class: { id: cls.id, name: cls.name, grade: cls.grade, subject: cls.subject } })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '查询失败' })
    }
  })

  /** 按邀请码申请入班（pending，待老师审批） */
  app.post('/api/student/classes/join-code', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.body?.studentId || '').trim()
    const code = String(req.body?.code || '').trim()
    if (!studentId || !code) return res.status(400).json({ success: false, message: '缺少学生 ID 或邀请码' })
    try {
      const cls = await classStore.getClassByJoinCode(code)
      if (!cls) return res.status(404).json({ success: false, message: '邀请码无效或班级已归档' })
      const r = await classStore.joinClass({ classId: cls.id, studentId, source: 'code' })
      if (!r.ok) return res.status(409).json({ success: false, message: r.reason })
      return res.json({ success: true, classId: cls.id, className: cls.name, status: r.status, alreadyJoined: r.alreadyJoined })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '申请入班失败' })
    }
  })

  /** 按免审批链接 token 入班（active 直接生效），并补插历史讲义 */
  app.post('/api/student/classes/join-link', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.body?.studentId || '').trim()
    const token = String(req.body?.token || '').trim()
    if (!studentId || !token) return res.status(400).json({ success: false, message: '缺少学生 ID 或链接' })
    try {
      const cls = await classStore.getClassByLinkToken(token)
      if (!cls) return res.status(404).json({ success: false, message: '班级链接无效或已归档' })
      const r = await classStore.joinClass({ classId: cls.id, studentId, source: 'link' })
      if (!r.ok) return res.status(409).json({ success: false, message: r.reason })
      // 补插该班历史已发布讲义
      const hist = await textbookAssignments.materializeClassHistory({ classId: cls.id, studentId })
      return res.json({
        success: true, classId: cls.id, className: cls.name, status: r.status,
        alreadyJoined: r.alreadyJoined, backfilled: hist.created || 0,
      })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '入班失败' })
    }
  })

  /** 我的班级列表（active） */
  app.get('/api/student/classes/my', async (req, res) => {
    setNoCacheHeaders(res)
    const studentId = String(req.query.studentId || '').trim()
    if (!studentId) return res.status(400).json({ success: false, message: '缺少学生 ID' })
    try {
      const items = await classStore.getMyClasses(studentId)
      return res.json({ success: true, items, total: items.length })
    } catch (error) {
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '加载班级失败' })
    }
  })

  app.post('/api/student/exam-review/generate', async (req, res) => {
    setNoCacheHeaders(res)
    const {
      userId,
      examName,
      examDate,
      scoresJson,
      lossReasons,
      selectedSubjects,
    } = req.body ?? {}

    if (!userId?.trim()) {
      return res.status(400).json({ success: false, message: '缺少 userId' })
    }
    if (!examDate?.trim()) {
      return res.status(400).json({ success: false, message: '请填写考试日期' })
    }
    if (!scoresJson || typeof scoresJson !== 'object') {
      return res.status(400).json({ success: false, message: '请填写各科成绩' })
    }

    try {
      const report = await generateExamReviewReport({
        studentUserId: userId.trim(),
        examName: examName?.trim() || '期中考试',
        examDate: examDate.trim(),
        scoresJson,
        lossReasons: Array.isArray(lossReasons) ? lossReasons : [],
        selectedSubjects,
      })
      return res.json({ success: true, message: '复盘报告已生成', report })
    } catch (error) {
      console.error('[student/exam-review/generate]', error)
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '生成复盘报告失败',
      })
    }
  })

  // ★ 学生试卷批改分析（支持多份试卷一并上传，统一汇总）
  app.post('/api/student/paper-analysis', async (req, res) => {
    setNoCacheHeaders(res)
    const {
      userId,
      subject = '数学',
      grade = '高三',
      papers = [],
    } = req.body ?? {}

    if (!userId?.trim()) {
      return res.status(400).json({ success: false, message: '缺少 userId' })
    }
    if (!Array.isArray(papers) || !papers.length) {
      return res.status(400).json({ success: false, message: '请至少上传一份试卷' })
    }

    // 商业闭环：服务端权威扣费（前端预检可被绕过，这里才是真正拦截点）
    const { enforceCredits } = await import('./teacher/walletGuard.js')
    if (!(await enforceCredits(req, res, 'paper_deep_analysis', userId))) return

    try {
      const normalized = papers.map((p) => ({
        examName: p.examName?.trim() || '未命名试卷',
        examDate: p.examDate?.trim() || '',
        subject: p.subject || subject,
        grade: p.grade || grade,
        examText: p.examText || '',
        answerSheetText: p.answerSheetText || '',
        uploadedAnswers: p.uploadedAnswers || null,
        // ── 分值四级来源 + rubric推断开关（P0/P1 护栏）──
        scoringRubricScores: p.scoringRubricScores || null,
        aiScores: p.aiScores || null,
        defaultScores: p.defaultScores === undefined ? undefined : p.defaultScores,
        enableRubricInference: p.enableRubricInference,
        examFile: p.examFile
          ? { buffer: decodeFilePayload(p.examFile), fileName: p.examFile.fileName }
          : null,
        answerSheet: p.answerSheet
          ? {
              buffer: decodeFilePayload(p.answerSheet),
              fileName: p.answerSheet.fileName,
              mimeType: p.answerSheet.mimeType,
            }
          : null,
        answerFile: p.answerFile
          ? { buffer: decodeFilePayload(p.answerFile), fileName: p.answerFile.fileName }
          : null,
        // 答题卷照片（多张）：解答题走 AI 视觉批改
        answerSheetImages: Array.isArray(p.answerSheetImages)
          ? p.answerSheetImages
              .filter((img) => img?.base64)
              .map((img, i) => ({
                base64: img.base64,
                name: img.name || `answer-sheet-${i + 1}.jpg`,
                mimeType: img.mimeType || 'image/jpeg',
              }))
          : [],
      })).filter((p) => p.examFile?.buffer || p.examText)

      if (!normalized.length) {
        return res.status(400).json({
          success: false,
          message: '试卷内容为空，请上传试卷文件或提供试卷文本',
        })
      }

      const result = await analyzePapers({
        papers: normalized,
        subject,
        grade,
        userId: userId.trim(),
      })
      return res.json({ success: true, message: '试卷分析完成', result })
    } catch (error) {
      console.error('[student/paper-analysis]', error)
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '试卷分析失败',
      })
    }
  })

  app.get('/api/student/ai-health', async (req, res) => {
    setNoCacheHeaders(res)
    try {
      const { getProviderHealth } = await import('./student/aiProvider.js')
      const { getCacheStats } = await import('./aiCache.js')
      const health = getProviderHealth()
      const dead = Object.entries(health).filter(([, v]) => v.dead)
      return res.json({
        success: true,
        health,
        primary: process.env.PAPER_AI_PRIMARY || 'deepseek',
        cache: getCacheStats(),
        // 有 provider 欠费下线时给出可操作提示
        notice: dead.length
          ? `${dead.map(([k]) => k).join('、')} 不可用（余额不足或鉴权失败），已自动切换到可用服务，请尽快充值/更换密钥`
          : '',
      })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '获取 AI 健康状态失败',
      })
    }
  })

  // 清空 AI 响应缓存（改了 prompt / 模型后需要让旧结果失效时用）
  app.post('/api/student/ai-cache/clear', async (req, res) => {
    setNoCacheHeaders(res)
    try {
      const { clearCache } = await import('./aiCache.js')
      const removed = clearCache()
      return res.json({ success: true, message: `已清空 AI 缓存：${removed} 个磁盘条目`, removed })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '清空缓存失败',
      })
    }
  })

  app.get('/api/student/exam-review/history', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.query.userId || '').trim()
    if (!userId) {
      return res.status(400).json({ success: false, message: '缺少 userId' })
    }
    try {
      const history = await listExamReviewHistory(userId, 20)
      return res.json({ success: true, history })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '加载历史失败',
      })
    }
  })

  // ── 主脑视觉复核：前端轮询状态 ──
  app.get('/api/student/brain-vision/status', async (req, res) => {
    setNoCacheHeaders(res)
    const reviewId = String(req.query.reviewId || '').trim()
    if (!reviewId) return res.status(400).json({ success: false, message: '缺少 reviewId' })
    try {
      const summary = queueSummary(reviewId)
      const result = getReviewResult(reviewId)
      return res.json({
        success: true,
        reviewId,
        status: summary.status,
        done: summary.done,
        total: summary.total,
        correctedCount: result.correctedCount || 0,
        rows: result.rows || [],
      })
    } catch (error) {
      return res.status(500).json({ success: false, message: error?.message || '状态查询失败' })
    }
  })

  // ── 主脑视觉复核：写入权威结论（会话内主脑认读后调用）──
  app.post('/api/student/brain-vision/verdict', async (req, res) => {
    setNoCacheHeaders(res)
    const { reviewId, qno, verdict } = req.body ?? {}
    if (!reviewId || qno === undefined || qno === null) {
      return res.status(400).json({ success: false, message: '缺少 reviewId 或 qno' })
    }
    try {
      const out = setItemVerdict(String(reviewId), String(qno), verdict || {})
      if (!out.ok) return res.status(404).json({ success: false, message: out.error })
      const summary = queueSummary(String(reviewId))
      return res.json({ success: true, ...out, status: summary.status })
    } catch (error) {
      return res.status(500).json({ success: false, message: error?.message || '回写失败' })
    }
  })

}
