/**
 * 辅导书 Word 导入 —— 异步任务接口
 *
 * POST /api/teacher/book/docx-import/submit   提交文件 → 立即返回 taskId
 * GET  /api/teacher/book/docx-import/status?taskId=xxx   轮询进度与结果
 * POST /api/teacher/book/docx-import/retry    失败重试
 *
 * ⚠️ 原来的同步接口 /api/teacher/book/docx-import 保留（兼容旧调用），
 *    但新前端一律走 submit + 轮询，避免大文件 180s 超时。
 */
import {
  createBookImportTask,
  startBookImportTask,
  getBookImportTask,
  formatBookImportProgress,
} from './bookImportTaskStore.js'

function requireTeacher(req, res) {
  const teacherId =
    req.body?.teacherId || req.body?.userId || req.query?.teacherId || req.query?.userId || ''
  if (!teacherId) {
    res.status(400).json({ success: false, message: '缺少 teacherId' })
    return null
  }
  return String(teacherId)
}

export function registerBookImportRoutes(app) {
  // ── 提交 ────────────────────────────────────────────────────────
  app.post('/api/teacher/book/docx-import/submit', async (req, res) => {
    const teacherId = requireTeacher(req, res)
    if (!teacherId) return

    try {
      const fileBase64 = req.body?.docxBase64 || req.body?.fileBase64
      if (!fileBase64) {
        return res.status(400).json({ success: false, message: '未找到 DOCX 文件（请传 docxBase64）' })
      }
      const buffer = Buffer.from(String(fileBase64), 'base64')
      if (buffer.length > 50 * 1024 * 1024) {
        return res.status(400).json({ success: false, message: 'DOCX 文件过大（最大 50MB）' })
      }

      const { taskId } = await createBookImportTask({
        teacherId,
        fileName: req.body?.fileName || 'import.docx',
        fileBase64,
      })

      // 立刻启动后台清洗
      await startBookImportTask(taskId, teacherId)

      return res.status(202).json({
        success: true,
        taskId,
        status: 'running',
        message: '已提交，正在后台清洗（可离开页面，完成后回来查看）',
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[book-import/submit]', message)
      return res.status(500).json({ success: false, message })
    }
  })

  // ── 轮询 ────────────────────────────────────────────────────────
  app.get('/api/teacher/book/docx-import/status', async (req, res) => {
    const teacherId = requireTeacher(req, res)
    if (!teacherId) return

    try {
      const taskId = String(req.query?.taskId || req.query?.batchId || '')
      if (!taskId) {
        return res.status(400).json({ success: false, message: '缺少 taskId' })
      }
      const task = await getBookImportTask(taskId, teacherId)
      if (!task) {
        return res.status(404).json({ success: false, message: '任务不存在或无权访问' })
      }
      return res.json({ success: true, progress: formatBookImportProgress(task) })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[book-import/status]', message)
      return res.status(500).json({ success: false, message })
    }
  })

  // ── 重试 ────────────────────────────────────────────────────────
  app.post('/api/teacher/book/docx-import/retry', async (req, res) => {
    const teacherId = requireTeacher(req, res)
    if (!teacherId) return

    try {
      const taskId = String(req.body?.taskId || req.body?.batchId || '')
      if (!taskId) {
        return res.status(400).json({ success: false, message: '缺少 taskId' })
      }
      const task = await getBookImportTask(taskId, teacherId)
      if (!task) {
        return res.status(404).json({ success: false, message: '任务不存在或无权访问' })
      }
      if (task.status === 'running' || task.status === 'pending') {
        return res.status(409).json({ success: false, message: '任务正在进行中，无需重试' })
      }
      const result = await startBookImportTask(taskId, teacherId)
      return res.json({ success: true, ...result, message: '已重新开始清洗' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[book-import/retry]', message)
      return res.status(500).json({ success: false, message })
    }
  })
}
