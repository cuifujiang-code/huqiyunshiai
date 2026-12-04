import * as questionBank from './teacher/questionBankStore.js'
import { importQuestionsFromExcel } from './teacher/questionExcelImport.js'
import { splitExamToQuestions } from './teacher/questionImportService.js'
import { buildSmartExam, listIntentTagsForQuestions, replaceExamQuestion } from './teacher/examBuilderService.js'
import * as lessonPlan from './teacher/lessonPlanStore.js'
import * as handout from './teacher/handoutStore.js'
import * as book from './teacher/bookStore.js'
import * as bookAi from './teacher/bookAi.js'
import { formatBookLayoutWithAi } from './teacher/bookFormatAi.js'
import { callDeepSeekAI, extractJson } from './deepseekClient.js'
import { getStatsForQuestion, getAnalyticsDashboard } from './teacher/questionStatsStore.js'
import {
  generateVariantQuestionForId,
  recommendSimilarQuestionsForId,
  generateWrongAnswerExplanationForId,
  batchGenerateAnalysis,
} from './teacher/questionAiService.js'

/** 从 AI 原始输出稳健提取单道题目对象（对象优先，兜底多字段名） */
function parseGeneratedQuestion(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim()
    .replace(/```(?:json|JSON)?\s*/gi, '').replace(/```\s*/g, '').trim()
  const isQuestion = (o) => o && typeof o === 'object' && !Array.isArray(o) &&
    ['content', 'stem', 'question', '题干', 'question_text'].some((k) => typeof o[k] === 'string' && o[k].trim())
  let depth = 0, start = -1, inStr = false, esc = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') { if (depth === 0) start = i; depth++; continue }
    if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start >= 0) {
        try { const o = JSON.parse(text.slice(start, i + 1)); if (isQuestion(o)) return o } catch { /* 兜底 */ }
        start = -1
      }
    }
  }
  const field = (key) => {
    const m = text.match(new RegExp('"' + key + '"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"'))
    if (!m) return ''
    try { return JSON.parse('"' + m[1] + '"') } catch { return m[1] }
  }
  const obj = {
    content: field('content') || field('stem') || field('question') || field('题干') || field('question_text'),
    answer: field('answer'), analysis: field('analysis') || field('解析'), knowledge_point: field('knowledge_point'), options: [],
  }
  const om = text.match(/"options"\s*:\s*\[([\s\S]*?)\]/)
  if (om) { try { obj.options = JSON.parse('[' + om[1] + ']') } catch { obj.options = [] } }
  return obj
}

/** ★ 组卷失败退款：按扣费 refId 原路返还 */
async function refundExamCharge(charge, teacherId, reason) {
  if (!charge?.ok || !charge?.refId || charge.free || charge.duplicate) return false
  try {
    const { refundByConsumeRef } = await import('./teacher/walletStore.js')
    const r = await refundByConsumeRef({ userId: teacherId, consumeRefId: charge.refId })
    console.log('[teacherApi] 组卷失败退款完成:', reason, { teacherId, refId: charge.refId, ok: r.ok })
    return !!r.ok
  } catch (e) {
    console.error('[teacherApi] ⚠️ 组卷退款失败需人工介入:', reason, e?.message || e)
    return false
  }
}

/** 用意图库按 md5 给题库行附加层级标签（零 API） */
function attachIntentTags(items) {
  if (!Array.isArray(items) || !items.length) return items
  try {
    const map = listIntentTagsForQuestions()
    if (!map) return items
    for (const q of items) {
      const hit = map.get(String(q?.id || q?.md5 || q?.content_md5 || ''))
      if (!hit) continue
      if (!q.intent_tag) q.intent_tag = hit.method || ''
      if (!q.intent_detail) q.intent_detail = hit.intent || ''
      if (!q.intent_depth) q.intent_depth = hit.depth || 0
      const methods = String(hit.method || q.intent_tag || '').split(/\s*\+\s*|\s*[、，,／/·]\s*/).map((x) => x.trim()).filter(Boolean)
      q.intent_tags = [String(hit.kp || q.knowledge_point || '').trim(), ...methods].filter(Boolean).slice(0, 3)
    }
  } catch {}
  return items
}

function requireTeacher(body, query) {
  const teacherId = body?.teacherId?.trim() || query?.teacherId?.trim()
  if (!teacherId) throw new Error('缺少 teacherId')
  return teacherId
}

/** Vercel / Express 统一教师 API 路由（数据层一律走本地 PostgreSQL） */
export async function handleTeacherApi(req, res, pathSegments = []) {
  const method = req.method
  const path = pathSegments.join('/')
  const body = req.body ?? {}
  const query = req.query ?? {}

  try {
    // GET /questions
    if (path === 'questions' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const result = await questionBank.listQuestions(teacherId, query)
      if (result && Array.isArray(result.items)) result.items = attachIntentTags(result.items)
      return res.status(200).json({ success: true, ...result })
    }

    if (path === 'exam-builder/replace' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const q = await replaceExamQuestion(teacherId, body.config || {}, body)
      return res.status(200).json({ success: true, question: q })
    }

    if (path === 'analytics/dashboard' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const data = await getAnalyticsDashboard(teacherId, query)
      return res.status(200).json({ success: true, ...data })
    }

    if (path === 'questions/ai/batch-analysis' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const result = await batchGenerateAnalysis(teacherId, body.ids ?? [])
      return res.status(200).json({ success: true, ...result })
    }

    // POST /questions
    if (path === 'questions' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const data = await questionBank.createQuestion(teacherId, body)
      return res.status(200).json({ success: true, question: data })
    }

    // GET /questions/:id/versions
    // POST /questions/:id/versions/restore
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

    // PUT /questions/:id
    if (path.startsWith('questions/') && method === 'PUT') {
      const id = path.split('/')[1]
      const teacherId = requireTeacher(body, query)
      const data = await questionBank.updateQuestion(teacherId, id, body)
      return res.status(200).json({ success: true, question: data })
    }

    // DELETE /questions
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

    if (path === 'questions/batch' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      const data = await questionBank.createQuestionsBatch(teacherId, body.questions ?? [])
      return res.status(200).json({ success: true, questions: data })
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

    if (path === 'questions/topics' && method === 'GET') {
      const teacherId = query.teacherId
      if (!teacherId) return res.status(400).json({ success: false, message: '缺少 teacherId' })
      const subject = query.subject || ''
      const topics = await questionBank.listTopics(teacherId, subject || undefined)
      return res.status(200).json({ success: true, topics })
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
严格只返回一个 JSON 对象，字段齐全：{"content":"题干正文","options":[],"answer":"","analysis":"","knowledge_point":""}`
      const content = await callDeepSeekAI('只输出 JSON', prompt)
      const q = parseGeneratedQuestion(content)
      const questionText = q.content || q.stem || q.question || q['题干'] || ''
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

    if (path === 'exam-builder' && method === 'POST') {
      const teacherId = requireTeacher(body, query)
      // 商业闭环：组卷扣 5 积分（教师月卡免费）；失败必退款
      const { enforceCredits } = await import('../teacher/walletGuard.js')
      const charge = await enforceCredits(req, res, 'exam_build_docx', teacherId)
      if (!charge) return
      try {
        const exam = await buildSmartExam(teacherId, body)
        // 空试卷视为生成失败
        if (!exam || (Array.isArray(exam.questions) && !exam.questions.length)) {
          await refundExamCharge(charge, teacherId, '组卷结果为空')
          return res.status(502).json({ success: false, code: 'GENERATION_FAILED_REFUNDED', message: '组卷失败，已退还积分', refunded: true })
        }
        return res.status(200).json({ success: true, exam })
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
      const questions = body.questions ?? []
      const graph = await bookAi.generateKnowledgeGraph(questions)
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

    return res.status(404).json({ success: false, message: `未知路由: ${path}` })
  } catch (error) {
    console.error('[teacherApi]', path, error)
    return res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : '服务器错误',
    })
  }
}
