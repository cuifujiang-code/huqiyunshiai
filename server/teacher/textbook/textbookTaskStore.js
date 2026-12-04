/**
 * 教辅书生成 · 内存任务状态机（PM2 单实例）
 * 参照 paperAnalysisTaskStore：pending → processing → success/failed
 * 真正的书稿内容落 textbook_docs 表，本 Map 只存进度指针。
 */

const tasks = new Map()
const TTL_MS = 30 * 60 * 1000
const MAX_TASKS = 200

function newTaskId() {
  return 'tb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

function sweep() {
  const now = Date.now()
  for (const [id, t] of tasks) {
    if (now - t._ts > TTL_MS) tasks.delete(id)
  }
  // 超量时淘汰最旧的终态任务
  if (tasks.size > MAX_TASKS) {
    const finished = [...tasks.entries()]
      .filter(([, t]) => t.status === 'success' || t.status === 'failed')
      .sort((a, b) => a[1]._ts - b[1]._ts)
    const toDelete = tasks.size - MAX_TASKS
    for (let i = 0; i < toDelete && i < finished.length; i++) tasks.delete(finished[i][0])
  }
}

export function createTask({ teacherId, fileName, sourceType }) {
  sweep()
  const taskId = newTaskId()
  const task = {
    taskId,
    teacherId: String(teacherId || ''),
    fileName: String(fileName || ''),
    sourceType: sourceType === 'docx' ? 'docx' : 'md',
    status: 'pending',
    stage: 'queued',
    progress: 0,
    message: '任务已提交，正在排队…',
    result: null,
    error: null,
    _ts: Date.now(),
  }
  tasks.set(taskId, task)
  return task
}

export function updateProgress(taskId, { stage, progress, message, status } = {}) {
  const t = tasks.get(taskId)
  if (!t) return null
  if (stage !== undefined) t.stage = stage
  if (progress !== undefined) t.progress = Math.max(0, Math.min(100, progress))
  if (message !== undefined) t.message = message
  if (status !== undefined) t.status = status
  else if (t.status === 'pending') t.status = 'processing'
  t._ts = Date.now()
  return t
}

export function markSuccess(taskId, result) {
  const t = tasks.get(taskId)
  if (!t) return null
  t.status = 'success'
  t.stage = 'done'
  t.progress = 100
  t.message = '教辅书生成完成'
  t.result = result
  t.error = null
  t._ts = Date.now()
  return t
}

export function markFailed(taskId, errorMessage) {
  const t = tasks.get(taskId)
  if (!t) return null
  t.status = 'failed'
  t.error = String(errorMessage || '生成失败')
  t.message = t.error
  t._ts = Date.now()
  return t
}

export function getTask(taskId) {
  return tasks.get(String(taskId || '')) || null
}

export function toPublicView(task) {
  if (!task) return null
  const view = {
    taskId: task.taskId,
    status: task.status,
    stage: task.stage,
    progress: task.progress,
    message: task.message,
  }
  if (task.status === 'success') view.result = task.result
  if (task.status === 'failed') view.error = task.error
  return view
}
