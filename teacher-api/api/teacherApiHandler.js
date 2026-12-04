import { uploadQuestionImage } from '../server/supabaseAdmin.js'
import * as questionBank from '../server/teacher/questionBankStore.js'
import { importQuestionsFromExcel } from '../server/teacher/questionExcelImport.js'
import { splitExamToQuestions } from '../server/teacher/questionImportService.js'
import { orchestrateAITask } from '../server/aiOrchestrator.js'
import { listIntentTags, listIntentTagsForQuestions, replaceExamQuestion } from '../server/teacher/examBuilderService.js'
import * as lessonPlan from '../server/teacher/lessonPlanStore.js'
import * as handout from '../server/teacher/handoutStore.js'
import * as book from '../server/teacher/bookStore.js'
import * as bookAi from '../server/teacher/bookAi.js'
import { formatBookLayoutWithAi } from '../server/teacher/bookFormatAi.js'
import { callDeepSeekAI } from '../server/deepseekClient.js'
import { repairJSON } from '../server/batch/jsonRepairEngine.js'
import { normalizeTeacherPath } from '../server/urlUtil.js'

/**
 * 从 AI 原始输出稳健提取「单道题目对象」。
 * 背景：repairJSON 的 extractJsonBlock 会「数组优先」——只要文本里出现 options 的
 * `["A...","B..."]`，就先截取数组导致整个题目对象丢失（content 变空）。
 * 这里改为「对象优先 + 多字段兜底 + 逐字段正则」三级策略，专供题目生成使用。
 */
function parseGeneratedQuestion(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim()
    .replace(/```(?:json|JSON)?\s*/gi, '').replace(/```\s*/g, '').trim()
  const isQuestion = (o) => o && typeof o === 'object' && !Array.isArray(o) &&
    ['content', 'stem', 'question', '题干', 'question_text'].some(
      (k) => typeof o[k] === 'string' && o[k].trim()
    )

  // 1) 括号平衡扫描：取第一个完整的最外层 {...} 对象（正确跳过字符串内的括号）
  let depth = 0, start = -1, inStr = false, esc = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') { if (depth === 0) start = i; depth++; continue }
    if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start >= 0) {
        try { const o = JSON.parse(text.slice(start, i + 1)); if (isQuestion(o)) return o } catch { /* 继续兜底 */ }
        start = -1
      }
    }
  }

  // 2) repairJSON 兜底（只在结果是题目对象时接受，拒绝数组）
  try {
    const r = repairJSON(text)
    if (isQuestion(r)) return r
    if (Array.isArray(r)) { const o = r.find(isQuestion); if (o) return o }
  } catch { /* 继续兜底 */ }

  // 3) 逐字段正则兜底：正确反转义 \n \" \\ 等
  const field = (key) => {
    const m = text.match(new RegExp('"' + key + '"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"'))
    if (!m) return ''
    try { return JSON.parse('"' + m[1] + '"') } catch { return m[1] }
  }
  const obj = {
    content: field('content') || field('stem') || field('question') || field('题干') || field('question_text'),
    answer: field('answer'),
    analysis: field('analysis') || field('explanation') || field('解析'),
    knowledge_point: field('knowledge_point'),
    options: [],
  }
  const om = text.match(/"options"\s*:\s*\[([\s\S]*?)\]/)
  if (om) { try { obj.options = JSON.parse('[' + om[1] + ']') } catch { obj.options = [] } }
  return obj
}
/** 统一把任意字段名的题干归一到 content，供接口直接取用 */
function pickQuestionContent(q) {
  return q?.content || q?.stem || q?.question || q?.['题干'] || q?.question_text || ''
}
import { getStatsForQuestion, getAnalyticsDashboard } from '../server/teacher/questionStatsStore.js'
import { getStudentAnalytics } from '../server/teacher/studentAnalyticsStore.js'
import {
  generateVariantQuestionForId,
  recommendSimilarQuestionsForId,
  generateWrongAnswerExplanationForId,
  batchGenerateAnalysis,
} from '../server/teacher/questionAiService.js'
// ── 教辅书工坊 ──
import * as textbookTasks from '../server/teacher/textbook/textbookTaskStore.js'
import * as textbookDocs from '../server/teacher/textbook/textbookDocStore.js'
import * as textbookAssignments from '../server/teacher/textbook/textbookAssignmentStore.js'
import * as classStore from '../server/teacher/classStore.js'
import { runTextbookPipeline } from '../server/teacher/textbook/textbookPipeline.js'
import { runInBackground } from '../server/runInBackground.js'
import fs from 'node:fs'

function requireTeacher(body, query) {
  const teacherId = body?.teacherId?.trim() || query?.teacherId?.trim()
  if (!teacherId) throw new Error('缺少 teacherId')
  return teacherId
}

/** 用意图库（清洗产物）按 md5 给题库行附加细粒度标签，零 API 调用 */
/** ★ 组卷失败退款：按扣费 refId 原路返还 */
async function refundExamCharge(charge, teacherId, reason) {
  if (!charge?.ok || !charge?.refId || charge.free || charge.duplicate) return false
  try {
    const { refundByConsumeRef } = await import('../server/teacher/walletStore.js')
    const r = await refundByConsumeRef({ userId: teacherId, consumeRefId: charge.refId })
    console.log('[teacherApi] 组卷失败退款完成:', reason, { teacherId, refId: charge.refId, ok: r.ok })
    return !!r.ok
  } catch (e) {
    console.error('[teacherApi] ⚠️ 组卷退款失败需人工介入:', reason, e?.message || e)
    return false
  }
}

function attachIntentTags(items) {
  if (!Array.isArray(items) || !items.length) return items
  try {
    const map = listIntentTagsForQuestions()
    if (!map) return items
    for (const q of items) {
      const id = String(q?.id || q?.md5 || q?.content_md5 || '')
      const hit = map.get(id)
      if (!hit) continue
      if (!q.intent_tag) q.intent_tag = hit.method || ''
      if (!q.intent_detail) q.intent_detail = hit.intent || ''
      if (!q.intent_depth) q.intent_depth = hit.depth || 0
      // 层级标签：[知识点] [意图方法1] [意图方法2]
      const methods = String(hit.method || q.intent_tag || '')
        .split(/\s*\+\s*|\s*[、，,／/·]\s*/).map((x) => x.trim()).filter(Boolean)
      q.intent_tags = [String(hit.kp || q.knowledge_point || '').trim(), ...methods].filter(Boolean).slice(0, 3)
    }
  } catch {}
  return items
}

/** 独立教师 API 路由（部署于 api.huqiyunshiai.online；数据层一律走本地 PostgreSQL） */
export async function handleTeacherApi(req, res, pathSegments = []) {
  const method = req.method
  const path = normalizeTeacherPath(pathSegments)
  const body = req.body ?? {}
  const query = req.query ?? {}

  console.log('[teacherApi] 路由', { method, path, rawSegments: pathSegments, url: req.url })

  if (!path) {
    return res.status(404).json({ success: false, message: '未知路由: （空路径）' })
  }

  try {
    // 学科网式深筛：真实查询本地 PG 7.9 万题库（public 卷库 + 本人题库）
    if (path === 'questions/search' && method === 'GET') {
      const teacherId = String(query.teacherId || body.teacherId || '')
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      try {
        const { searchQuestionsDeep } = await import('../server/teacher/questionFilterStore.js')
        const result = await searchQuestionsDeep({
          ...query,
          teacherId,
          knowledgePoints: query.knowledgePoints
            ? String(query.knowledgePoints).split(',').map((s) => s.trim()).filter(Boolean)
            : (query.knowledge_point ? String(query.knowledge_point).split(',') : []),
        })
        return res.status(200).json({ success: true, ...result })
      } catch (e) {
        console.error('[questions/search] 深筛失败', e?.message || e)
        return res.status(500).json({ success: false, message: e?.message || '题库深筛失败' })
      }
    }

    if (path === 'questions/filter-options' && method === 'GET') {
      try {
        const { getQuestionFilterOptions } = await import('../server/teacher/questionFilterStore.js')
        const options = await getQuestionFilterOptions()
        return res.status(200).json({ success: true, options })
      } catch (e) {
        console.error('[questions/filter-options] 失败', e?.message || e)
        return res.status(500).json({ success: false, message: e?.message || '筛选项加载失败' })
      }
    }

    if (path === 'questions/dirty-stats' && method === 'GET') {
      try {
        const { getDirtyQuestionStats } = await import('../server/teacher/questionFilterStore.js')
        const stats = await getDirtyQuestionStats()
        return res.status(200).json({ success: true, stats })
      } catch (e) {
        console.error('[questions/dirty-stats] 失败', e?.message || e)
        return res.status(500).json({ success: false, message: e?.message || '脏题统计失败' })
      }
    }

    if (path === 'exam-export/v2' && method === 'POST') {
      const payload = body || {}
      if (!payload.title || !Array.isArray(payload.sections)) {
        return res.status(400).json({ success: false, message: '缺少 title 或 sections' })
      }
      // ★ 商业底线：导出接口服务端强制扣费（前端不可绕过）
      // 与 exam-builder 同构：enforceCredits 失败（余额不足/钱包异常）直接回 402/503，
      // 绝不生成文件；月卡用户由 walletStore 自动判为 0 额 free 流水。
      const teacherId = requireTeacher(body, query)
      const { enforceCredits } = await import('../server/teacher/walletGuard.js')
      const charge = await enforceCredits(req, res, 'exam_build_docx', teacherId)
      if (!charge) return
      try {
        const { exportExamDocumentV2 } = await import('../server/paperTools/examExportEngine.js')
        const out = await exportExamDocumentV2(payload)
        const encoded = encodeURIComponent(out.filename)
        res.setHeader('Content-Type', out.mime)
        res.setHeader('Content-Disposition', `attachment; filename="export"; filename*=UTF-8''${encoded}`)
        res.setHeader('Content-Length', String(out.buffer.length))
        res.setHeader('X-Formula-Count', String(out.formulaCount || 0))
        res.setHeader('X-Qr-Count', String(out.qrCount || 0))
        res.setHeader('X-Answer-Position', encodeURIComponent(out.answerPosition || ''))
        res.setHeader('X-Charge-Amount', String(charge.amount ?? 0))
        res.setHeader('X-Charge-Free', String(charge.free ? 1 : 0))
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, X-Formula-Count, X-Qr-Count, X-Answer-Position, X-Charge-Amount, X-Charge-Free')
        return res.status(200).send(out.buffer)
      } catch (e) {
        // ★ 导出异常：原路退还本次积分（refId 幂等，绝不重复退）
        await refundExamCharge(charge, teacherId, '导出异常')
        console.error('[exam-export/v2] 导出失败已退款', e?.message || e, { teacherId, refId: charge.refId })
        return res.status(500).json({ success: false, code: 'EXPORT_FAILED_REFUNDED', message: '导出失败，积分已原路退还', refunded: !charge.free && !charge.duplicate })
      }
    }

    if (path === 'questions' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      console.log('[teacherApi] 查询题库', { teacherId, query })
      const result = await questionBank.listQuestions(teacherId, query)
      if (result && Array.isArray(result.items)) result.items = attachIntentTags(result.items)
      console.log('[teacherApi] 题库结果', { teacherId, total: result.total, itemCount: result.items?.length ?? 0 })
      return res.status(200).json({ success: true, ...result })
    }

    if (path === 'exam-builder/replace' && method === 'POST') {
      const teacherId = body?.teacherId?.trim() || query?.teacherId?.trim()
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const q = await replaceExamQuestion(teacherId, body.config || {}, body)
      return res.status(200).json({ success: true, question: q })
    }

    if (path === 'analytics/dashboard' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const data = await getAnalyticsDashboard(teacherId, query)
      return res.status(200).json({ success: true, ...data })
    }

    // 学生学情监控：聚合 student_mistake_book（当前无师生绑定表 → 全量聚合）
    if (path === 'student-analytics' && method === 'GET') {
      const data = await getStudentAnalytics({
        subject: query.subject || '', classId: query.classId || '', teacherId: query.teacherId || '',
      })
      return res.status(200).json({ success: true, ...data })
    }

    // 学生个人学情详情（老师点进某个学生，必须先校验绑定）
    if (path.startsWith('student-analytics/') && method === 'GET') {
      const uid = path.split('/')[1]
      const { getStudentDetail } = await import('../server/teacher/studentAnalyticsStore.js')
      const data = await getStudentDetail(String(query.teacherId || ''), uid)
      if (!data) return res.status(404).json({ success: false, message: '该学生未绑定到你' })
      return res.status(200).json({ success: true, ...data })
    }

    if (path === 'questions/ai/batch-analysis' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const result = await batchGenerateAnalysis(teacherId, body.ids ?? [])
      return res.status(200).json({ success: true, ...result })
    }

    if (path === 'questions' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const data = await questionBank.createQuestion(teacherId, body)
      return res.status(200).json({ success: true, question: data })
    }

    const questionPathParts = path.split('/')
    if (questionPathParts[0] === 'questions' && questionPathParts.length >= 3) {
      const qid = questionPathParts[1]
      const subPath = questionPathParts.slice(2).join('/')

      if (subPath === 'versions' && method === 'GET') {
        const teacherId = query.teacherId
        if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
        const versions = await questionBank.fetchQuestionVersions(teacherId, qid)
        return res.status(200).json({ success: true, versions })
      }

      if (subPath === 'versions/restore' && method === 'POST') {
        const teacherId = requireTeacher(body, query)
        const versionId = body.versionId?.trim()
        if (!versionId) return res.status(400).json({ success: false, message: '缺少 versionId' })
        const question = await questionBank.restoreQuestionToVersion(teacherId, qid, versionId)
        return res.status(200).json({ success: true, question })
      }

      if (subPath === 'stats' && method === 'GET') {
        const teacherId = query.teacherId
        if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
        const stats = await getStatsForQuestion(qid)
        return res.status(200).json({ success: true, stats })
      }

      if (subPath === 'ai/variant' && method === 'POST') {
        const teacherId = requireTeacher(body, query)
        const variant = await generateVariantQuestionForId(teacherId, qid)
        return res.status(200).json({ success: true, variant })
      }

      if (subPath === 'ai/similar' && method === 'GET') {
        const teacherId = query.teacherId
        if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
        const limit = query.limit ? Number(query.limit) : 8
        const similar = await recommendSimilarQuestionsForId(teacherId, qid, limit)
        return res.status(200).json({ success: true, similar })
      }

      if (subPath === 'ai/explanation' && method === 'POST') {
        const teacherId = requireTeacher(body, query)
        const explanation = await generateWrongAnswerExplanationForId(teacherId, qid)
        return res.status(200).json({ success: true, explanation })
      }
    }

    if (path.startsWith('questions/') && method === 'PUT') {
      const id = path.split('/')[1]
      const teacherId = requireTeacher(body, query)
      const data = await questionBank.updateQuestion(teacherId, id, body)
      return res.status(200).json({ success: true, question: data })
    }

    if (path === 'questions' && method === 'DELETE') {
      const teacherId = requireTeacher(body, query)
      await questionBank.deleteQuestions(teacherId, body.ids ?? [])
      return res.status(200).json({ success: true })
    }

    if (path === 'questions/batch-tags' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      await questionBank.updateQuestionsTags(teacherId, body.ids ?? [], body.tags ?? [])
      return res.status(200).json({ success: true })
    }

    if (path === 'questions/batch-visibility' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const vis = body.visibility === 'public' ? 'public' : 'personal'
      await questionBank.updateQuestionsVisibility(teacherId, body.ids ?? [], vis)
      return res.status(200).json({ success: true })
    }

    if (path === 'questions/batch' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const result = await questionBank.createQuestionsBatch(teacherId, body.questions ?? [])
      const questions = Array.isArray(result) ? result : result.items
      const topicTagging = Array.isArray(result) ? undefined : result.topicTagging
      return res.status(200).json({ success: true, questions, topicTagging })
    }

    if (path === 'questions/import' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const { fileBase64, fileName } = body
      if (!fileBase64) {
        return res.status(400).json({ success: false, message: '请上传 Excel 文件' })
      }
      const buffer = Buffer.from(fileBase64, 'base64')
      const result = await importQuestionsFromExcel(teacherId, buffer)
      return res.status(200).json({ success: true, ...result })
    }

    if (path === 'questions-import/split' && method === 'POST') {
      const { examFileBase64, examFileName, subject, grade } = body
      if (!examFileBase64 || !examFileName) {
        return res.status(400).json({ success: false, message: '请上传试卷文件' })
      }
      const buffer = Buffer.from(examFileBase64, 'base64')
      const questions = await splitExamToQuestions(buffer, examFileName, { subject, grade })
      return res.status(200).json({ success: true, questions })
    }

    if (path === 'questions/upload-image' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const { fileBase64, fileName, mimeType } = body
      if (!fileBase64) {
        return res.status(400).json({ success: false, message: '缺少 fileBase64' })
      }
      const buffer = Buffer.from(fileBase64, 'base64')
      const url = await uploadQuestionImage(teacherId, buffer, mimeType || 'image/png', fileName || 'image.png')
      return res.status(200).json({ success: true, url })
    }

    if (path === 'questions/ocr-correct' && method === 'POST') {
      const { content, options, answer, analysis, subject, grade, question_type } = body
      const system = `你是 K12 题目 OCR/LaTeX 校正专家。修复 OCR 乱码、错误字符、缺失标点、LaTeX 公式格式（行内 $...$，独立 $$...$$），保留原意与选项结构。只输出 JSON：{"content":"...","options":["..."],"answer":"...","analysis":"..."}`
      const user = JSON.stringify({ content, options, answer, analysis, subject, grade, question_type })
      const raw = await callDeepSeekAI(system, user)
      const fixed = repairJSON(raw)
      return res.status(200).json({
        success: true,
        question: {
          content: String(fixed.content ?? content ?? ''),
          options: Array.isArray(fixed.options) ? fixed.options.map(String) : (options ?? []),
          answer: String(fixed.answer ?? answer ?? ''),
          analysis: String(fixed.analysis ?? analysis ?? ''),
        },
      })
    }

    if (path === 'questions/topics' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const subject = query.subject || undefined
      const grade = query.grade || undefined
      const result = await questionBank.listTopics(teacherId, subject, grade)
      return res.status(200).json({ success: true, ...result })
    }

    if (path === 'questions/stats' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const stats = await questionBank.getQuestionStats(teacherId)
      return res.status(200).json({ success: true, stats })
    }

    if (path === 'questions/generate' && method === 'POST') {
      const { subject, grade, question_type, difficulty, knowledge_point } = body
      const prompt = `生成一道${grade}${subject}${question_type}，难度${difficulty}，知识点${knowledge_point}。
严格只返回一个 JSON 对象，不要输出多余文字、不要用代码块包裹。
字段必须齐全：{"content":"题干正文（可含 $...$ LaTeX 公式）","options":["A. ..."],"answer":"答案","analysis":"解析","knowledge_point":"知识点"}`
      const content = await callDeepSeekAI('只输出 JSON', prompt)
      const q = parseGeneratedQuestion(content)
      const questionText = pickQuestionContent(q)
      return res.status(200).json({
        success: true,
        question: {
          subject,
          grade,
          question_type,
          difficulty,
          knowledge_point: q.knowledge_point || knowledge_point,
          content: questionText,
          options: q.options ?? [],
          answer: q.answer,
          analysis: q.analysis,
          source: 'AI生成',
          tags: [],
        },
      })
    }

    // 按考察意图组卷：标签列表（零 API，从清洗产物 intent_index.json 读取）
    if (path === 'intent-tags' && method === 'GET') {
      try {
        const tags = listIntentTags()
        return res.status(200).json({ success: true, tags, total: tags.reduce((s, t) => s + t.count, 0) })
      } catch (e) {
        return res.status(200).json({ success: true, tags: [], total: 0 })
      }
    }

    if (path === 'exam-builder' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      // 商业闭环：组卷扣 5 积分；教师月卡由 walletStore 自动判为免费；失败必退款
      const { enforceCredits } = await import('../server/teacher/walletGuard.js')
      const charge = await enforceCredits(req, res, 'exam_build_docx', teacherId)
      if (!charge) return
      try {
        const outcome = await orchestrateAITask('exam-builder', { teacherId, config: body })
        if (!outcome.success) {
          await refundExamCharge(charge, teacherId, outcome.error || '组卷失败')
          return res.status(502).json({ success: false, code: 'GENERATION_FAILED_REFUNDED', message: '组卷失败，已退还积分', refunded: true })
        }
        return res.status(200).json({
          success: true,
          exam: outcome.result?.exam,
          reviewRequired: outcome.result?.reviewRequired ?? false,
          validation: outcome.result?.validation,
          meta: outcome.meta,
        })
      } catch (e) {
        await refundExamCharge(charge, teacherId, '组卷异常')
        throw e
      }
    }

    if (path === 'lesson-plans' && method === 'GET') {
      const data = await lessonPlan.listLessonPlans(query.teacherId)
      return res.status(200).json({ success: true, plans: data })
    }

    if (path === 'lesson-plans' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const data = await lessonPlan.saveLessonPlan(teacherId, body)
      return res.status(200).json({ success: true, plan: data })
    }

    if (path.startsWith('lesson-plans/') && method === 'DELETE') {
      const id = path.split('/')[1]
      await lessonPlan.deleteLessonPlan(body.teacherId || query.teacherId, id)
      return res.status(200).json({ success: true })
    }

    if (path === 'handouts' && method === 'GET') {
      const data = await handout.listHandouts(query.teacherId)
      return res.status(200).json({ success: true, handouts: data })
    }

    if (path.startsWith('handouts/') && method === 'GET') {
      const id = path.split('/')[1]
      const data = await handout.getHandout(query.teacherId, id)
      return res.status(200).json({ success: true, handout: data })
    }

    if (path === 'handouts' && method === 'POST') {
      if (body.action === 'generate') {
        const draft = await handout.generateHandoutDraft(body.mode, body)
        return res.status(200).json({ success: true, draft })
      }
      if (body.action === 'knowledge-summary') {
        const summary = await handout.generateKnowledgeSummary(body)
        return res.status(200).json({ success: true, summary })
      }
      const teacherId = requireTeacher(body, query)
      const data = await handout.saveHandout(teacherId, body)
      return res.status(200).json({ success: true, handout: data })
    }

    if (path.startsWith('handouts/') && method === 'DELETE') {
      const id = path.split('/')[1]
      await handout.deleteHandout(body.teacherId || query.teacherId, id)
      return res.status(200).json({ success: true })
    }

    if (path === 'books' && method === 'GET') {
      const data = await book.listBooks(query.teacherId)
      return res.status(200).json({ success: true, books: data })
    }

    if (path.startsWith('books/') && method === 'GET') {
      const id = path.split('/')[1]
      const data = await book.getBook(query.teacherId, id)
      return res.status(200).json({ success: true, book: data })
    }

    if (path === 'books/knowledge-graph' && method === 'POST') {
      requireTeacher(body, query)
      const graph = await bookAi.generateKnowledgeGraph(body.questions ?? [])
      return res.status(200).json({ success: true, graph })
    }

    if (path === 'books/foreword-epilogue' && method === 'POST') {
      requireTeacher(body, query)
      const { foreword, epilogue } = await bookAi.generateForewordEpilogue(body)
      return res.status(200).json({ success: true, foreword, epilogue })
    }

    if (path === 'books/format-layout' && method === 'POST') {
      requireTeacher(body, query)
      const chapters = await formatBookLayoutWithAi({
        chapters: body.chapters ?? [],
        subject: body.subject,
        title: body.title,
        grade: body.grade,
        level: body.level,
      })
      return res.status(200).json({ success: true, chapters })
    }

    if (path === 'exam-export/docx' && method === 'POST') {
      // 试卷导出为真 .docx —— 公式是 Word 原生 OMML，可在 Word 里双击编辑
      const payload = body || {}
      if (!payload.title || !Array.isArray(payload.sections)) {
        return res.status(400).json({ success: false, message: '缺少 title 或 sections' })
      }
      try {
        const { exportExamDocx } = await import('../server/teacher/examDocxExporter.js')
        const { buffer, formulaCount } = await exportExamDocx(payload)
        const filename = `${payload.title || '试卷'}.docx`
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        )
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="export.docx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        res.setHeader('X-Formula-Count', String(formulaCount || 0))
        res.setHeader('Content-Length', buffer.length)
        return res.status(200).send(buffer)
      } catch (err) {
        console.error('[exam-export/docx] 导出失败:', err?.message || err)
        return res.status(503).json({
          success: false,
          message: `导出服务不可用：${err?.message || err}`,
        })
      }
    }

    if (path === 'books/export-pdf' && method === 'POST') {
      const { html, title, coverStyle, outline, studentHtml, teacherHtml } = body || {}
      if (!html && !studentHtml && !teacherHtml) {
        return res.status(400).json({ error: '缺少 html 参数' })
      }

      const options = { title: title || '教辅书', coverStyle: coverStyle || 'academic', outline: outline || [] }

      try {
        const { generateBookPdf, generateBookDualPdf } = await import('../server/teacher/bookPdfExporter.js')

        // 双版本导出
        if (studentHtml && teacherHtml) {
          const { studentBuffer, teacherBuffer } = await generateBookDualPdf({
            htmlStudent: studentHtml,
            htmlTeacher: teacherHtml,
            options,
          })
          return res.status(200).json({
            success: true,
            studentBase64: studentBuffer.toString('base64'),
            teacherBase64: teacherBuffer.toString('base64'),
          })
        }

        // 单版本导出
        const pdfBuffer = await generateBookPdf({ html, options })
        res.setHeader('Content-Type', 'application/pdf')
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(options.title)}.pdf"`)
        res.setHeader('Content-Length', pdfBuffer.length)
        return res.status(200).send(pdfBuffer)
      } catch (err) {
        console.error('[books/export-pdf] 导出失败:', err.message)
        // PDF 引擎缺失 → 503 + code，前端可据此降级为 html2canvas 导出
        if (err?.code === 'PDF_ENGINE_UNAVAILABLE') {
          return res.status(503).json({
            success: false,
            code: 'PDF_ENGINE_UNAVAILABLE',
            message: '服务器 PDF 引擎未安装，请稍后重试；也可在前端使用降级导出（图片版 PDF）',
          })
        }
        return res.status(503).json({
          success: false,
          code: 'PDF_EXPORT_ERROR',
          message: `PDF 导出服务不可用: ${err.message}`,
        })
      }
    }

    if (path === 'books' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const data = await book.saveBook(teacherId, body)
      return res.status(200).json({ success: true, book: data })
    }

    if (path.startsWith('books/') && method === 'DELETE') {
      const id = path.split('/')[1]
      await book.deleteBook(body.teacherId || query.teacherId, id)
      return res.status(200).json({ success: true })
    }

    // ══════════════ 教辅书工坊 · 异步任务 ══════════════
    // POST /api/teacher/textbook/generate —— 接收 base64 Word/MD，返回 taskId（202）
    if (path === 'textbook/generate' && method === 'POST') {
      const teacherId = String(body.teacherId || query.teacherId || '')
      const fileName = String(body.fileName || '讲义')
      const sourceType = String(body.sourceType || (/\.docx$/i.test(fileName) ? 'docx' : 'md'))
      const withExerciseAnswers = Boolean(body.withExerciseAnswers)
      let fileBuffer = null
      let rawText = ''

      try {
        if (sourceType === 'docx') {
          const b64 = String(body.fileBase64 || '').replace(/^data:[^;]+;base64,/, '')
          if (!b64) return res.status(400).json({ success: false, message: '缺少 Word 文件内容' })
          fileBuffer = Buffer.from(b64, 'base64')
          if (fileBuffer.length > 40 * 1024 * 1024) {
            return res.status(413).json({ success: false, message: 'Word 文件不能超过 40MB' })
          }
        } else {
          rawText = typeof body.content === 'string'
            ? body.content
            : String(body.fileBase64 ? Buffer.from(String(body.fileBase64).replace(/^data:[^;]+;base64,/, ''), 'base64').toString('utf8') : '')
          if (!rawText.trim()) return res.status(400).json({ success: false, message: 'Markdown 内容为空' })
        }
      } catch (e) {
        return res.status(400).json({ success: false, message: `文件解码失败: ${e.message}` })
      }

      const task = textbookTasks.createTask({ teacherId, fileName, sourceType })
      // 先写一条 pending 记录，前端即使立刻查 status 也有库记录
      await textbookDocs.upsertDoc(task.taskId, {
        status: 'pending', stage: 'queued', progress: 0, message: '任务已提交',
        file_name: fileName, source_type: sourceType,
        with_exercise_answers: withExerciseAnswers,
      }, { teacherId }).catch(() => {})

      runInBackground(() => runTextbookPipeline({
        taskId: task.taskId, teacherId, fileName, sourceType,
        fileBuffer, rawText, withExerciseAnswers,
      }))

      return res.status(202).json({
        success: true,
        taskId: task.taskId,
        status: 'pending',
        stage: 'queued',
        progress: 0,
        message: '任务已提交，正在后台生成',
        pollIntervalMs: 2500,
      })
    }

    // GET /api/teacher/textbook/status?taskId=xxx
    if (path === 'textbook/status' && method === 'GET') {
      const taskId = String(query.taskId || '')
      if (!taskId) return res.status(400).json({ success: false, message: '缺少 taskId' })
      const task = textbookTasks.getTask(taskId)
      if (task) {
        return res.status(200).json({ success: true, ...textbookTasks.toPublicView(task) })
      }
      // 内存丢失（PM2 重启）→ 从 DB 恢复
      const row = await textbookDocs.getDocByTaskId(taskId)
      if (!row) return res.status(404).json({ success: false, status: 'expired', message: '任务不存在或已过期' })
      const status = row.status === 'success' ? 'success' : row.status === 'failed' ? 'failed' : 'processing'
      const view = {
        taskId, status, stage: row.stage, progress: row.progress,
        message: row.message || '',
      }
      if (status === 'success') {
        view.result = {
          taskId, title: row.title, chapters: row.doc?.chapters?.length || 0,
          exercises: row.doc?.exercises?.length || 0,
          reviewItems: [],
        }
        view.doc = row.doc
        view.markdown = row.markdown
      }
      if (status === 'failed') view.error = row.error || '生成失败'
      return res.status(200).json({ success: true, ...view })
    }

    // GET /api/teacher/textbook/doc?taskId=xxx —— 取完整 TextbookDoc（前端预览/核对用）
    if (path === 'textbook/doc' && method === 'GET') {
      const taskId = String(query.taskId || '')
      if (!taskId) return res.status(400).json({ success: false, message: '缺少 taskId' })
      const row = await textbookDocs.getDocByTaskId(taskId)
      if (!row) return res.status(404).json({ success: false, message: '书稿不存在' })
      return res.status(200).json({
        success: true,
        taskId,
        title: row.title,
        doc: row.doc,
        markdown: row.markdown,
        status: row.status,
      })
    }

    // GET /api/teacher/textbook/download?taskId=xxx —— 下载生成的 Word
    if (path === 'textbook/download' && method === 'GET') {
      const taskId = String(query.taskId || '')
      if (!taskId) return res.status(400).json({ success: false, message: '缺少 taskId' })
      const row = await textbookDocs.getDocByTaskId(taskId)
      if (!row) return res.status(404).json({ success: false, message: '书稿不存在' })
      if (row.status !== 'success' || !row.docx_path) {
        return res.status(409).json({ success: false, message: 'Word 尚未生成完成' })
      }
      try {
        const buf = fs.readFileSync(row.docx_path)
        const filename = encodeURIComponent(`${row.title || '教辅讲义'}.docx`)
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        res.setHeader('Content-Length', buf.length)
        return res.status(200).send(buf)
      } catch (e) {
        return res.status(404).json({ success: false, message: `Word 文件已失效: ${e.message}` })
      }
    }

    // POST /api/teacher/textbook/answer —— 人工核对后写回答案/解析
    if (path === 'textbook/answer' && method === 'POST') {
      const taskId = String(body.taskId || query.taskId || '')
      const questionId = String(body.questionId || '')
      if (!taskId || !questionId) return res.status(400).json({ success: false, message: '缺少 taskId 或 questionId' })
      const result = await textbookDocs.reviseQuestionAnswer(taskId, questionId, {
        answer: body.answer,
        analysis: body.analysis,
        needsReview: body.needsReview,
      })
      if (!result.ok) return res.status(400).json({ success: false, message: result.reason })
      return res.status(200).json({ success: true, doc: result.doc })
    }

    // POST /api/teacher/textbook/derive-answer —— AI 推导缺失答案（不自动写库，供老师核对）
    if (path === 'textbook/derive-answer' && method === 'POST') {
      const taskId = String(body.taskId || query.taskId || '')
      const questionId = String(body.questionId || '')
      if (!taskId || !questionId) return res.status(400).json({ success: false, message: '缺少 taskId 或 questionId' })
      const row = await textbookDocs.getDocByTaskId(taskId)
      if (!row?.doc) return res.status(404).json({ success: false, message: '书稿不存在' })
      // 找到该题
      let question = null
      const find = (q) => { if (q?.id === questionId) question = q }
      for (const ex of row.doc.exercises || []) find(ex)
      for (const ch of row.doc.chapters || []) for (const sec of ch.sections || []) for (const tp of sec.topics || []) {
        for (const b of tp.blocks || []) if (b.type === 'example') find(b.question)
      }
      if (!question) return res.status(404).json({ success: false, message: '找不到该题' })

      try {
        const { callText } = await import('../server/student/aiProvider.js')
        const optionsText = (question.options || []).map((o) => `${o.key}. ${o.text}`).join('\n')
        const sys = '你是一位资深高中数学老师。请解答下面这道题，给出标准答案与简洁解析。答案必须准确；公式用 LaTeX（行内 $...$）。只输出 JSON：{"answer":"...","analysis":"..."}'
        const user = `题型：${question.qtype || '解答题'}\n题干：${question.stem || ''}\n${optionsText ? '选项：\n' + optionsText + '\n' : ''}${row.doc.meta?.subject || '数学'} · ${row.doc.meta?.grade || ''}`
        const aiResult = await callText(sys, user, {
          temperature: 0.2, maxTokens: 1500, cacheBypass: true,
          sessionId: `textbook-derive-${taskId}-${questionId}`, label: 'textbook-derive',
        })
        let parsed = { answer: '', analysis: '' }
        try {
          const raw = String(aiResult.content || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
          const a = raw.indexOf('{'), b = raw.lastIndexOf('}')
          parsed = JSON.parse(a >= 0 && b > a ? raw.slice(a, b + 1) : raw)
        } catch {
          const txt = String(aiResult.content || '').trim()
          parsed = { answer: txt.slice(0, 200), analysis: txt }
        }
        return res.status(200).json({
          success: true,
          answer: parsed.answer || '',
          analysis: parsed.analysis || '',
          provider: aiResult.provider || '',
          note: 'AI 推导结果仅供老师参考，需确认后才会写入书稿',
        })
      } catch (e) {
        return res.status(503).json({ success: false, message: `AI 推导失败: ${e.message}` })
      }
    }

    // ══════════════ 教辅书分发：发布为班级讲义 ══════════════
    // POST /api/teacher/textbook/publish —— 生成分享码 或 班级定向分发
    if (path === 'textbook/publish' && method === 'POST') {
      const taskId = String(body.taskId || query.taskId || '')
      const teacherId = String(body.teacherId || query.teacherId || '')
      const className = String(body.className || '')
      const classId = String(body.classId || '')
      if (!taskId || !teacherId) {
        return res.status(400).json({ success: false, message: '缺少 taskId 或 teacherId' })
      }
      try {
        // 校验书稿归属
        const doc = await textbookDocs.getDocByTaskId(taskId)
        if (!doc || String(doc.teacher_id || '') !== teacherId) {
          return res.status(404).json({ success: false, message: '书稿不存在或无权发布' })
        }
        // 待核对题未清零时禁止发布（与前端同门槛，防未补答案讲义流入学生端）
        const exercises = doc.doc?.exercises || []
        const examples = (doc.doc?.chapters || []).flatMap(ch => (ch.sections || [])
          .flatMap(sec => (sec.topics || []).flatMap(tp => (tp.blocks || [])
            .filter(b => b.type === 'example' && b.question?.missingAnswer).map(b => b.question))))
        const pending = exercises.filter(q => q.missingAnswer || q.needsReview).length + examples.length
        if (pending > 0) {
          return res.status(409).json({ success: false, message: `还有 ${pending} 题待核对，补齐后再发布`, pending })
        }
        // 班级定向：校验班级归属并取 active 成员 ID
        let classStudentIds = []
        let effectiveClassName = className
        if (classId) {
          const cls = await classStore.getClassById(classId)
          if (!cls || String(cls.teacher_id || '') !== teacherId || cls.status !== 'active') {
            return res.status(404).json({ success: false, message: '班级不存在或无权分发' })
          }
          const members = await classStore.listMembers(classId, teacherId)
          classStudentIds = members.filter(m => m.status === 'active').map(m => m.student_id)
          if (!effectiveClassName) effectiveClassName = cls.name
        }
        const r = await textbookAssignments.publishDoc({
          taskId, teacherId, className: effectiveClassName, classId, classStudentIds,
        })
        if (!r.ok) return res.status(409).json({ success: false, message: r.reason })
        return res.status(200).json({
          success: true,
          shareCode: r.shareCode,
          sharePath: `/student/handout/${r.shareCode}`,
          publishedAt: r.publishedAt,
          title: r.title,
          classId: classId || '',
          classCreated: r.classCreated || 0,
        })
      } catch (e) {
        return res.status(500).json({ success: false, message: `发布失败: ${e.message}` })
      }
    }

    // ══════════════ To B 班级管理（教师）══════════════
    if (path === 'classes/create' && method === 'POST') {
      const teacherId = String(body.teacherId || query.teacherId || '')
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const r = await classStore.createClass({
        teacherId, name: String(body.name || ''), grade: String(body.grade || ''), subject: String(body.subject || '数学'),
      })
      return r.ok ? res.status(200).json({ success: true, class: r.class }) : res.status(409).json({ success: false, message: r.reason })
    }
    if (path === 'classes/list' && method === 'GET') {
      const teacherId = String(query.teacherId || '')
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const classes = await classStore.listClassesForTeacher(teacherId)
      return res.status(200).json({ success: true, classes, total: classes.length })
    }
    if (path === 'classes/members' && method === 'GET') {
      const classId = String(query.classId || '')
      const teacherId = String(query.teacherId || '')
      if (!classId) return res.status(400).json({ success: false, message: '缺少 classId' })
      const members = await classStore.listMembers(classId, teacherId)
      return res.status(200).json({ success: true, members, total: members.length })
    }
    if (path === 'classes/approve' && method === 'POST') {
      const r = await classStore.approveMember(String(body.classId || ''), String(body.studentId || ''), String(body.teacherId || ''))
      if (!r.ok) return res.status(409).json({ success: false, message: r.reason })
      // 审批通过后补插该班历史讲义
      const hist = await textbookAssignments.materializeClassHistory({ classId: String(body.classId), studentId: String(body.studentId) })
      return res.status(200).json({ success: true, backfilled: hist.created || 0 })
    }
    if (path === 'classes/remove' && method === 'POST') {
      const r = await classStore.removeMember(String(body.classId || ''), String(body.studentId || ''), String(body.teacherId || ''))
      return r.ok ? res.status(200).json({ success: true }) : res.status(409).json({ success: false, message: r.reason })
    }
    if (path === 'classes/archive' && method === 'POST') {
      const r = await classStore.archiveClass(String(body.classId || ''), String(body.teacherId || ''))
      return r.ok ? res.status(200).json({ success: true }) : res.status(409).json({ success: false, message: r.reason })
    }

    return res.status(404).json({ success: false, message: `未知路由: ${path}` })
  } catch (error) {
    console.error('[teacherApi]', path, error)
    return res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : '服务器错误',
    })
  }
}
