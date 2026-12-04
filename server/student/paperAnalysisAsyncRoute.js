/**
 * 试卷分析「异步任务」路由
 *
 * POST /api/student/paper-analysis/submit   提交后立即返回 taskId（不阻塞连接）
 * GET  /api/student/paper-analysis/status   轮询进度/结果 ?taskId=xxx
 *
 * worker：进程内 Promise（runInBackground），服务器是 PM2 单实例常驻 Express 进程，
 *   没有 Serverless 生命周期限制，因此不需要批量拆题那套「HTTP 自调用 worker」。
 *   仍沿用其「状态机 + 轮询」范式，进度通过 analyzePapers 的 onProgress 回调驱动。
 */
import { setNoCacheHeaders } from '../apiResponse.js'
import { runInBackground } from '../runInBackground.js'
import { analyzePapers } from './paperAnalysisService.js'
import { normalizeAnalysisBody } from './paperAnalysisNormalize.js'
import {
  createTask,
  updateProgress,
  markSuccess,
  markFailed,
  getTask,
  toPublicView,
} from './paperAnalysisTaskStore.js'

/** 后台执行体：调用 analyzePapers，实时把阶段写回任务状态 */
async function runWorker(taskId, { normalized, subject, grade, userId }) {
  updateProgress(taskId, {
    status: 'processing', stage: 'ocr', progress: 5, message: '任务已开始，正在准备试卷…',
  })
  try {
    const result = await analyzePapers({
      papers: normalized,
      subject,
      grade,
      userId,
      // 编排层回调：emit(stage, progress, message)，按卷粒度单调推进
      onProgress: (stage, progress, message) => {
        updateProgress(taskId, { stage, progress, message })
      },
    })
    markSuccess(taskId, result)
    console.log(`[paperAnalysisAsync] 任务 ${taskId} 完成`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[paperAnalysisAsync] 任务 ${taskId} 失败:`, msg)
    markFailed(taskId, msg)
  }
}

export function registerPaperAnalysisAsyncRoutes(app) {
  // ── 提交：立即返回 taskId ──
  app.post('/api/student/paper-analysis/submit', async (req, res) => {
    setNoCacheHeaders(res)
    try {
      const { userId, subject, grade, normalized } = normalizeAnalysisBody(req.body)
      const taskId = createTask({ userId, paperCount: normalized.length })
      // 进程内后台启动，不 await —— 连接立刻释放，多人并发不再被拖死
      runInBackground(() => runWorker(taskId, { normalized, subject, grade, userId }))
      return res.status(202).json({
        success: true,
        taskId,
        status: 'pending',
        message: '任务已提交，请轮询查询进度',
        pollIntervalMs: 3000,
      })
    } catch (error) {
      const status = error?.status && Number(error.status) < 500 ? error.status : 500
      return res.status(status).json({
        success: false,
        message: error instanceof Error ? error.message : '提交分析任务失败',
      })
    }
  })

  // ── 轮询：进度/结果 ──
  app.get('/api/student/paper-analysis/status', async (req, res) => {
    setNoCacheHeaders(res)
    const taskId = String(req.query.taskId || '').trim()
    if (!taskId) {
      return res.status(400).json({ success: false, message: '缺少 taskId' })
    }
    const task = getTask(taskId)
    if (!task) {
      // 任务不存在（过期 / 进程重启 / 伪造 id）
      return res.status(404).json({
        success: false,
        message: '任务不存在或已过期，请重新提交',
        status: 'expired',
      })
    }
    return res.json({ success: true, ...toPublicView(task) })
  })
}
