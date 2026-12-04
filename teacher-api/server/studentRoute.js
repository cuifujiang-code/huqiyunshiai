import { setNoCacheHeaders } from './apiResponse.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
let _pg
try { _pg = _require('pg') } catch { _pg = _require('../teacher-api/node_modules/pg') }
const _practicePool = new _pg.Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 3,
})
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

/** ★ 生成失败退款：按扣费 refId 原路返还，并冲正已发的「以考养学」奖励，失败仅告警不掩盖主错误 */
async function refundCharge(charge, userId, reason) {
  if (!charge?.ok || !charge?.refId || charge.free || charge.duplicate) return false
  let ok = false
  try {
    const { refundByConsumeRef, revokeStudyReward } = await import('./teacher/walletStore.js')
    const r = await refundByConsumeRef({ userId, consumeRefId: charge.refId })
    console.log('[studentRoute] 生成失败退款完成:', reason, { userId, refId: charge.refId, ok: r.ok, amount: r.refundedAmount })
    ok = !!r.ok
    // ★ 关键：退 10 的同时必须冲正 +2 奖励，否则学生白拿 2 分（退款路径不能发奖励）
    if (ok) {
      try {
        const rev = await revokeStudyReward({ userId, consumeRefId: charge.refId })
        console.log('[studentRoute] 学情奖励冲正:', { userId, refId: charge.refId, revokedAmount: rev.revokedAmount, duplicate: rev.duplicate })
      } catch (revErr) {
        console.error('[studentRoute] ⚠️ 学情奖励冲正失败需人工介入:', revErr?.message || revErr, { userId, refId: charge.refId })
      }
    }
  } catch (e) {
    console.error('[studentRoute] ⚠️ 退款失败需人工介入:', reason, e?.message || e, { userId, refId: charge.refId })
  }
  return ok
}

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

  /**
   * 同知识点 3 题即时练（题库优先，AI 兜底）
   * 学生点「举一反三」后可直接拿到 3 道同知识点题立刻练，而不是只看一道生成题。
   */
  app.post('/api/student/mistake-book/:id/practice-set', async (req, res) => {
    setNoCacheHeaders(res)
    const userId = String(req.body?.userId || req.query?.userId || '').trim()
    const id = String(req.params.id || '').trim()
    if (!userId || !id) return res.status(400).json({ success: false, message: '缺少必要参数' })
    try {
      const mistake = await getMistakeById(userId, id)
      if (!mistake) return res.status(404).json({ success: false, message: '错题不存在' })
      const kp = String(mistake.knowledge_point || mistake.topic || '').trim()
      const shortKp = kp.slice(0, 5)
      const questions = []

      if (shortKp) {
        const { rows } = await _practicePool.query(
          `SELECT id, content, options, answer, analysis, knowledge_point, difficulty
           FROM teacher_question_bank
           WHERE is_invalid = false AND is_dirty = false
             AND visibility = 'public'
             AND (knowledge_point ILIKE $1 OR kp_path ILIKE $1 OR content ILIKE $2)
           ORDER BY random() LIMIT 3`,
          [`%${shortKp}%`, `%${shortKp}%`],
        )
        for (const r of rows) {
          let opts = []
          try {
            const raw = typeof r.options === 'string' ? JSON.parse(r.options) : r.options
            if (Array.isArray(raw)) opts = raw.map((o) => String(typeof o === 'object' ? (o?.content || o?.text || o?.label || '') : o))
            else if (raw && typeof raw === 'object') opts = Object.entries(raw).map(([k, v]) => `${k}. ${v}`)
          } catch { opts = [] }
          questions.push({
            id: String(r.id), stem: String(r.content || ''), options: opts,
            answer: String(r.answer || ''), analysis: String(r.analysis || ''),
            knowledgePoint: r.knowledge_point || kp, source: '题库',
          })
        }
      }

      // 题库命中不足 3 道时，AI 补位（保证学生永远有 3 题可练）
      if (questions.length < 3) {
        for (let i = questions.length; i < 3; i += 1) {
          try {
            const v = await generateMistakeVariant(mistake)
            questions.push({
              id: `ai-${Date.now()}-${i}`, stem: v.stem, options: v.options || [],
              answer: v.answer || '', analysis: v.analysis || '',
              knowledgePoint: v.knowledgePoint || kp, source: 'AI 生成',
            })
          } catch (e) {
            console.warn('[practice-set] AI 补位失败', e?.message || e)
            break
          }
        }
      }

      if (!questions.length) throw new Error('暂时没有可用的同知识点题目，请稍后再试')
      console.log('[practice-set]', userId, kp, questions.length, '题', questions.map((q) => q.source).join('/'))
      return res.json({ success: true, questions, knowledgePoint: kp || '未标注' })
    } catch (error) {
      console.error('[student/practice-set]', error)
      return res.status(500).json({ success: false, message: error instanceof Error ? error.message : '加载练习失败' })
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
      subject = '数学',
      grade = '高三',
      papers = [],
    } = req.body ?? {}

    // ★ IDOR 加固：身份一律来自 Bearer token，不再信任 body.userId
    const { resolveIdentity } = await import('./teacher/identityGuard.js')
    const identity = await resolveIdentity(req, res)
    if (!identity) return
    const userId = identity.id

    if (!Array.isArray(papers) || !papers.length) {
      return res.status(400).json({ success: false, message: '请至少上传一份试卷' })
    }

    // 商业闭环：服务端权威扣费（fail-close），拿到 refId 用于失败退款
    const { enforceCredits } = await import('./teacher/walletGuard.js')
    const charge = await enforceCredits(req, res, 'paper_deep_analysis', userId)
    if (!charge) return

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
        userId,
      })

      // ★ 生成失败必退款：AI 降级兜底 / 数据权威校验失败 = 未交付真实服务，原路退积分并拒绝交付
      const items = Array.isArray(result?.items) ? result.items : []
      const degraded = items.some((it) =>
        it?.deepFallback === true || it?.dataConflict === true || it?.deepValidationFailed === true
        || !it?.deepReport
      )
      if (degraded) {
        await refundCharge(charge, userId, '深度诊断 AI 降级/校验失败')
        return res.status(502).json({
          success: false,
          code: 'GENERATION_DEGRADED_REFUNDED',
          message: '本次深度诊断未能生成可信报告，已原路退还所扣积分，请稍后重试',
          refunded: true,
        })
      }

      // ★ 以考养学：扣 10 成功后紧邻发放 +2 奖励（幂等键 study:<charge.refId>）。
      //   与 walletRoute /api/wallet/consume 共用同一函数，杜绝链路分裂。
      //   降级/异常分支已走 refundCharge（含冲正），不会走到这里发奖励。
      let studyReward = null
      try {
        const { grantStudyReward } = await import('./teacher/walletStore.js')
        studyReward = await grantStudyReward({
          userId,
          consumeRefId: charge.refId,
          isStudent: identity.role === 'student',
        })
      } catch (rewardErr) {
        // 奖励失败不影响已生成的报告，只日志告警（宁可少给不多给）
        console.error('[studentRoute] 学情奖励发放失败:', rewardErr?.message || rewardErr)
      }

      return res.json({ success: true, message: '试卷分析完成', result, studyReward })
    } catch (error) {
      // ★ 异常必退款
      await refundCharge(charge, userId, '深度诊断异常')
      console.error('[student/paper-analysis]', error)
      return res.status(500).json({
        success: false,
        code: 'GENERATION_FAILED_REFUNDED',
        message: error instanceof Error ? error.message : '试卷分析失败，已退还积分',
        refunded: true,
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

  // ★ 全站智能客服 Copilot（复用 aiProvider，独立模块，不动核心业务）
  app.post('/api/student/copilot/chat', async (req, res) => {
    setNoCacheHeaders(res)
    try {
      const { askCopilot, COPILOT_QUICK_QUESTIONS } = await import('./student/copilotService.js')
      const { message, history } = req.body ?? {}
      if (!message || typeof message !== 'string' || message.length > 1000) {
        return res.status(400).json({ success: false, message: '问题不能为空且不能超过 1000 字' })
      }
      const result = await askCopilot(message, Array.isArray(history) ? history : [])
      return res.json({ success: true, ...result, quickQuestions: COPILOT_QUICK_QUESTIONS })
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : '智能客服暂时不可用',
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



  // ── 规划任务勾选进度（GET/POST）——线上 Express 入口直注册，兼容本地 PG / Supabase ──
  app.get('/api/student/planning-progress', async (req, res) => {
    setNoCacheHeaders(res)
    const planId = String(req.query?.planId || '')
    const userId = String(req.query?.userId || '')
    if (!planId) return res.status(400).json({ success: false, message: '缺少 planId' })
    try {
      const { getSupabaseAdmin } = await import('./supabaseAdmin.js')
      const admin = getSupabaseAdmin()
      let q = admin.from('planning_task_progress').select('*').eq('plan_id', planId)
      if (userId) q = q.eq('student_user_id', userId)
      const { data, error } = await q.order('phase_index', { ascending: true }).order('task_index', { ascending: true })
      if (error) throw error
      return res.json({ success: true, items: data || [], progress: data || [] })
    } catch (e) {
      return res.status(500).json({ success: false, message: e?.message || '读取进度失败' })
    }
  })

  app.post('/api/student/planning-progress', async (req, res) => {
    setNoCacheHeaders(res)
    const { planId, userId, phaseIndex, taskIndex, taskName, completed, notes } = req.body || {}
    if (!planId || !userId) return res.status(400).json({ success: false, message: '缺少 planId 或 userId' })
    try {
      const { getSupabaseAdmin } = await import('./supabaseAdmin.js')
      const admin = getSupabaseAdmin()
      const taskKey = `${phaseIndex}_${taskIndex}`
      const record = {
        plan_id: String(planId), student_user_id: String(userId),
        phase_index: Number(phaseIndex) || 0, task_index: Number(taskIndex) || 0,
        task_key: taskKey, task_name: String(taskName || '').slice(0, 500),
        completed: !!completed, completed_at: completed ? new Date().toISOString() : null,
        notes: String(notes || '').slice(0, 1000), updated_at: new Date().toISOString(),
      }
      const { data: existing } = await admin.from('planning_task_progress').select('id')
        .eq('plan_id', record.plan_id).eq('student_user_id', record.student_user_id).eq('task_key', taskKey).maybeSingle()
      const result = existing
        ? await admin.from('planning_task_progress').update(record).eq('id', existing.id).select().single()
        : await admin.from('planning_task_progress').insert(record).select().single()
      if (result.error) throw result.error
      return res.json({ success: true, progress: result.data })
    } catch (e) {
      return res.status(500).json({ success: false, message: e?.message || '保存进度失败' })
    }
  })
}
