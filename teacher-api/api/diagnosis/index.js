/**
 * api/diagnosis/index.js —— AI 精准对比诊断路由
 *
 * POST /api/diagnosis/submit        提交诊断任务（试卷 + 答题卡）
 * GET  /api/diagnosis/run-ocr        执行 OCR 阶段
 * GET  /api/diagnosis/run-analysis   执行 AI 分析阶段
 *
 * 任务载荷落磁盘（storage/diagnosis/tasks/<taskId>.json），
 * 诊断记录落 diagnosis_records 表（供历史趋势图使用）。
 */
import { createTaskId, saveTaskPayload, readTaskPayload, updateTaskPayload, deleteTaskPayload } from '../../server/diagnosis/diagnosisTaskStore.js'
import { runOcrPhase, runAnalysisPhase } from '../../server/diagnosis/diagnosisEngine.js'
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../../server/supabaseAdmin.js'
import { runInBackground } from '../../server/runInBackground.js'

const MAX_FILE_BYTES = 40 * 1024 * 1024
const MAX_IMAGES = 5

// ─── 异步任务进度（进程内内存，PM2 单实例常驻进程，无需落库）───
// report 体积大，成功后另存 payload（updateTaskPayload），内存只放状态与指针。
const asyncState = new Map() // taskId -> { status, stage, progress, message, report, error, _ts }
const ASYNC_TTL_MS = 30 * 60 * 1000

function sweepAsync(now = Date.now()) {
  for (const [id, s] of asyncState) {
    if (now - s._ts > ASYNC_TTL_MS) asyncState.delete(id)
  }
}

function setAsync(taskId, patch) {
  const prev = asyncState.get(taskId) || {}
  const next = { ...prev, ...patch, _ts: Date.now() }
  asyncState.set(taskId, next)
  return next
}

function ok(res, data) {
  return res.status(200).json({ success: true, ...data })
}

function fail(res, status, message, extra = {}) {
  return res.status(status).json({ success: false, message, ...extra })
}

/** 从 body 里取 base64（可能带 data: 前缀） */
function stripDataUrl(b64) {
  const s = String(b64 || '')
  const i = s.indexOf(',')
  return s.startsWith('data:') && i > 0 ? s.slice(i + 1) : s
}

async function handleSubmit(req, res) {
  const b = req.body && typeof req.body === 'object' ? req.body : {}
  const examFileBase64 = stripDataUrl(b.examFileBase64)
  const examFileName = String(b.examFileName || '').slice(0, 200)
  const answerImages = Array.isArray(b.answerImages) ? b.answerImages.slice(0, MAX_IMAGES) : []

  if (!examFileBase64 && !answerImages.length) {
    return fail(res, 400, '请至少上传标准试卷或学生答题卡')
  }
  // base64 长度 ≈ 原始字节 * 1.34
  if (examFileBase64.length > MAX_FILE_BYTES * 1.4) {
    return fail(res, 413, `试卷文件过大，请压缩后重试（上限 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB）`)
  }

  const taskId = createTaskId()
  const payload = {
    taskId,
    userId: String(b.userId || '').slice(0, 64),
    examType: String(b.examType || '模拟考').slice(0, 40),
    subject: String(b.subject || '数学').slice(0, 20),
    score: Number(b.score || 0),
    fullScore: Number(b.fullScore || 100),
    gradeRank: b.gradeRank ? Number(b.gradeRank) : null,
    confusion: String(b.confusion || '').slice(0, 2000),
    examFileBase64,
    examFileName,
    answerImages: answerImages.map((im) => ({
      name: String(im?.name || 'answer.jpg').slice(0, 200),
      base64: stripDataUrl(im?.base64),
      mimeType: String(im?.mimeType || 'image/jpeg').slice(0, 80),
    })),
    status: 'submitted',
    createdAt: Date.now(),
  }

  try {
    saveTaskPayload(taskId, payload)
  } catch (e) {
    console.error('[diagnosis] saveTaskPayload 失败', e)
    return fail(res, 500, '任务保存失败：' + (e?.message || '未知错误'))
  }

  console.log('[diagnosis] 任务已提交', { taskId, images: payload.answerImages.length, hasFile: !!examFileBase64 })
  return ok(res, { taskId, status: 'submitted', message: '诊断任务已提交' })
}

async function handleRunOcr(req, res) {
  const taskId = String(req.query?.taskId || req.body?.taskId || '')
  const payload = readTaskPayload(taskId)
  if (!payload) return fail(res, 404, '诊断任务不存在或已过期，请重新提交')

  try {
    const ocr = await runOcrPhase(payload)
    updateTaskPayload(taskId, {
      status: 'ocr_done',
      // 必须保存完整 OCR 结果（含题目解析与学生作答切分），
      // 否则 run-analysis 阶段拿不到内容会误报「未能解析出任何内容」
      ocr: {
        paperText: ocr.paperText,
        paperSource: ocr.paperSource,
        ocrText: ocr.ocrText,
        ocrSource: ocr.ocrSource,
        questions: ocr.questions,
        studentAnswers: ocr.studentAnswers,
        ocrIncomplete: ocr.ocrIncomplete,
      },
    })
    // 落库诊断任务状态（可选，失败不阻塞）
    try {
      if (isSupabaseAdminConfigured()) {
        const admin = getSupabaseAdmin()
        await admin.from('diagnosis_tasks').insert({
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ocr_result: JSON.stringify(ocr.ocrText || '').slice(0, 100000),
        })
      }
    } catch (e) {
      console.warn('[diagnosis] 写 diagnosis_tasks 失败（不阻塞）', e?.message)
    }

    const answerCount = ocr.studentAnswers instanceof Map ? ocr.studentAnswers.size : (ocr.studentAnswers || []).length
    console.log('[diagnosis] OCR 阶段完成', {
      taskId,
      paper: ocr.paperSource,
      ocr: ocr.ocrSource,
      questions: ocr.questions.length,
      answers: answerCount,
    })
    return ok(res, {
      taskId,
      status: 'ocr_done',
      message: ocr.ocrIncomplete
        ? '识别完成，但内容不完整，分析结果请结合实际情况参考'
        : '答题卡识别完成',
      summary: {
        paperSource: ocr.paperSource,
        ocrSource: ocr.ocrSource,
        questionCount: ocr.questions.length,
        studentAnswerCount: answerCount,
        ocrIncomplete: ocr.ocrIncomplete,
      },
    })
  } catch (e) {
    console.error('[diagnosis] OCR 阶段失败', e)
    return fail(res, 500, 'OCR 识别失败：' + (e?.message || '未知错误'))
  }
}

async function handleRunAnalysis(req, res) {
  const taskId = String(req.query?.taskId || req.body?.taskId || '')
  const payload = readTaskPayload(taskId)
  if (!payload) return fail(res, 404, '诊断任务不存在或已过期，请重新提交')

  try {
    // 若 OCR 阶段未跑过，先补跑
    let ocr = payload.ocr
    if (!ocr) {
      ocr = await runOcrPhase(payload)
    }
    const report = await runAnalysisPhase(payload, ocr)
    updateTaskPayload(taskId, { status: 'done', report })

    // 落库诊断记录（供历史趋势）
    try {
      if (isSupabaseAdminConfigured()) {
        const admin = getSupabaseAdmin()
        await admin.from('diagnosis_records').insert({
          student_user_id: payload.userId || null,
          student_name: null,
          exam_type: payload.examType,
          subject: payload.subject,
          score: payload.score,
          full_score: payload.fullScore,
          grade_rank: payload.gradeRank,
          class_rank: null,
          percentile: report.scoreOverview?.percentile ?? null,
          report_data: JSON.stringify(report),
        })
      }
    } catch (e) {
      console.warn('[diagnosis] 写 diagnosis_records 失败（不阻塞）', e?.message)
    }

    console.log('[diagnosis] 分析阶段完成', {
      taskId,
      wrong: report.wrongQuestions.length,
      weak: report.weakPoints.length,
      recommended: report.recommendedExercises.length,
    })
    return ok(res, {
      taskId,
      status: 'done',
      message: '诊断报告生成成功',
      report,
      isMockFallback: false,
      debugSource: 'server-ai',
    })
  } catch (e) {
    console.error('[diagnosis] 分析阶段失败', e)
    return fail(res, 500, 'AI 分析失败：' + (e?.message || '未知错误'), {
      errorDetail: { message: e?.message || String(e) },
    })
  }
}

/** 后台流水线：OCR → AI 分析，全程把阶段/进度写回内存状态 */
async function runAsyncPipeline(taskId, payload) {
  try {
    setAsync(taskId, {
      status: 'processing', stage: 'ocr', progress: 10,
      message: '正在 OCR 识别试卷与答题卡…',
    })
    const ocr = await runOcrPhase(payload)
    updateTaskPayload(taskId, {
      status: 'ocr_done',
      ocr: {
        paperText: ocr.paperText,
        paperSource: ocr.paperSource,
        ocrText: ocr.ocrText,
        ocrSource: ocr.ocrSource,
        questions: ocr.questions,
        studentAnswers: ocr.studentAnswers,
        ocrIncomplete: ocr.ocrIncomplete,
      },
    })

    setAsync(taskId, {
      status: 'processing', stage: 'analysis', progress: 55,
      message: 'AI 正在逐题对比诊断与归因…',
    })
    const report = await runAnalysisPhase(payload, ocr)
    updateTaskPayload(taskId, { status: 'done', report })

    // 落库诊断记录（供历史趋势；失败不阻塞）
    try {
      if (isSupabaseAdminConfigured()) {
        const admin = getSupabaseAdmin()
        await admin.from('diagnosis_records').insert({
          student_user_id: payload.userId || null,
          student_name: null,
          exam_type: payload.examType,
          subject: payload.subject,
          score: payload.score,
          full_score: payload.fullScore,
          grade_rank: payload.gradeRank,
          class_rank: null,
          percentile: report?.scoreOverview?.percentile ?? null,
          report_data: JSON.stringify(report),
        })
      }
    } catch (e) {
      console.warn('[diagnosis] 写 diagnosis_records 失败（不阻塞）', e?.message)
    }

    setAsync(taskId, {
      status: 'success', stage: 'done', progress: 100,
      message: '诊断报告生成完成', report, isMockFallback: false,
    })
    console.log('[diagnosis] 异步分析完成', {
      taskId,
      wrong: report?.wrongQuestions?.length ?? 0,
      weak: report?.weakPoints?.length ?? 0,
    })
  } catch (e) {
    console.error('[diagnosis] 异步分析失败', taskId, e?.message || e)
    setAsync(taskId, {
      status: 'failed', stage: 'failed', message: '诊断失败',
      error: e?.message || String(e),
    })
  }
}

/** POST /api/diagnosis/run-async —— 立即返回，AI 在后台跑（解决 3-4 分钟阻塞） */
async function handleRunAsync(req, res) {
  const taskId = String(req.query?.taskId || req.body?.taskId || '')
  const payload = readTaskPayload(taskId)
  if (!payload) return fail(res, 404, '诊断任务不存在或已过期，请重新提交', { status: 'expired' })

  // 幂等：已在跑/已完成则直接返回当前状态，避免重复触发
  sweepAsync()
  const existing = asyncState.get(taskId)
  if (existing && (existing.status === 'processing' || existing.status === 'success')) {
    return res.status(202).json({
      success: true, taskId, status: existing.status,
      stage: existing.stage, progress: existing.progress,
      message: existing.message, pollIntervalMs: 3000,
    })
  }

  setAsync(taskId, {
    status: 'pending', stage: 'queued', progress: 0,
    message: '任务已受理，正在排队…', report: null, error: null,
  })
  runInBackground(() => runAsyncPipeline(taskId, payload))

  return res.status(202).json({
    success: true, taskId, status: 'pending',
    stage: 'queued', progress: 0,
    message: '任务已提交，正在后台分析', pollIntervalMs: 3000,
  })
}

/** GET /api/diagnosis/status —— 轮询进度/结果 */
async function handleStatus(req, res) {
  const taskId = String(req.query?.taskId || req.body?.taskId || '')
  if (!taskId) return fail(res, 400, '缺少 taskId')

  sweepAsync()
  const s = asyncState.get(taskId)
  if (s) {
    const view = {
      taskId, status: s.status, stage: s.stage, progress: s.progress, message: s.message,
    }
    if (s.status === 'success') view.report = s.report
    if (s.status === 'failed') view.error = s.error
    return ok(res, view)
  }

  // 内存无（进程重启）→ 读 payload 兜底：已完成的任务仍可取回报告
  const payload = readTaskPayload(taskId)
  if (payload?.status === 'done' && payload.report) {
    return ok(res, {
      taskId, status: 'success', stage: 'done', progress: 100,
      message: '诊断报告生成完成', report: payload.report,
    })
  }
  return fail(res, 404, '任务不存在或已过期，请重新提交', { status: 'expired' })
}

export default async function diagnosisHandler(req, res) {
  const raw = req.originalUrl || req.url || ''
  const pathname = raw.split('?')[0].replace(/\/+$/, '') || '/'
  const method = (req.method || 'GET').toUpperCase()

  try {
    if (pathname === '/api/diagnosis/submit' && method === 'POST') return await handleSubmit(req, res)
    if (pathname === '/api/diagnosis/run-ocr' && (method === 'GET' || method === 'POST')) return await handleRunOcr(req, res)
    if (pathname === '/api/diagnosis/run-analysis' && (method === 'GET' || method === 'POST')) return await handleRunAnalysis(req, res)
    if (pathname === '/api/diagnosis/run-async' && method === 'POST') return await handleRunAsync(req, res)
    if (pathname === '/api/diagnosis/status' && method === 'GET') return await handleStatus(req, res)
    return fail(res, 404, `未知的诊断接口：${pathname}`)
  } catch (e) {
    console.error('[diagnosis] handler 未捕获异常', e)
    return fail(res, 500, '诊断服务异常：' + (e?.message || '未知错误'))
  }
}
