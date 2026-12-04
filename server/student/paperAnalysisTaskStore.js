/**
 * 试卷异步分析任务状态机（内存）
 *
 * 设计意图：把原本同步阻塞 1-4 分钟的 analyzePapers 改成「提交即返回 + 后台跑 + 前端轮询」。
 * 复用批量拆题的「任务状态机 + 轮询」范式，但存储层针对单实例 PM2 常驻进程简化为内存 Map：
 *   - 服务器是单实例 Express 常驻进程（非 Serverless），进程内 worker 与轮询天然共享同一份内存
 *   - 分析结果是即时消费的短生命周期数据，前端拿到 success 后立即渲染；已完成的报告另有
 *     前端 localStorage 持久化，不依赖服务端长期保存
 *   - 零迁移、零 RLS 风险、零磁盘 IO
 * 若未来需要跨重启持久化 / 多实例，可在此层加 DB 双写（035 表），上层接口无需改动。
 *
 * 状态机：pending → processing → success / failed
 * 阶段 stage：ocr（识别试卷与答题卷）→ grading（AI 逐题批改归因）→ report（生成深度报告）
 */

/** @type {Map<string, object>} */
const tasks = new Map()

const TTL_MS = 30 * 60 * 1000 // 任务保留 30 分钟
const MAX_TASKS = 200 // 最多 200 个任务，超出清理最旧的终态任务

function nowIso() {
  return new Date().toISOString()
}

function newTaskId() {
  return `pa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 清理过期/超额任务，避免内存无界增长 */
function sweep() {
  const now = Date.now()
  for (const [id, t] of tasks) {
    if (now - t._ts > TTL_MS) tasks.delete(id)
  }
  if (tasks.size > MAX_TASKS) {
    const terminal = [...tasks.entries()]
      .filter(([, t]) => t.status === 'success' || t.status === 'failed')
      .sort((a, b) => a[1]._ts - b[1]._ts)
    let need = tasks.size - MAX_TASKS
    for (const [id] of terminal) {
      if (need <= 0) break
      tasks.delete(id)
      need -= 1
    }
  }
}

/** 创建任务，返回 taskId（status=pending） */
export function createTask({ userId, paperCount }) {
  sweep()
  const taskId = newTaskId()
  tasks.set(taskId, {
    taskId,
    userId: String(userId || ''),
    paperCount: Number(paperCount) || 0,
    status: 'pending',
    stage: 'queued',
    progress: 0,
    message: '任务已提交，正在排队…',
    result: null,
    error: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    _ts: Date.now(),
  })
  return taskId
}

/** 更新进度（阶段/百分比/文案），status 自动进入 processing */
export function updateProgress(taskId, { stage, progress, message, status } = {}) {
  const t = tasks.get(taskId)
  if (!t) return null
  if (stage != null) t.stage = stage
  if (typeof progress === 'number') t.progress = Math.max(0, Math.min(100, Math.round(progress)))
  if (message != null) t.message = message
  if (status != null) t.status = status
  else if (t.status === 'pending') t.status = 'processing'
  t.updatedAt = nowIso()
  t._ts = Date.now()
  return t
}

/** 标记成功并存入完整结果 */
export function markSuccess(taskId, result) {
  const t = tasks.get(taskId)
  if (!t) return null
  t.status = 'success'
  t.stage = 'done'
  t.progress = 100
  t.message = '报告生成完成'
  t.result = result
  t.updatedAt = nowIso()
  t._ts = Date.now()
  return t
}

/** 标记失败 */
export function markFailed(taskId, errorMessage) {
  const t = tasks.get(taskId)
  if (!t) return null
  t.status = 'failed'
  t.message = '分析失败'
  t.error = String(errorMessage || '未知错误')
  t.updatedAt = nowIso()
  t._ts = Date.now()
  return t
}

/** 查询（内部用） */
export function getTask(taskId) {
  return tasks.get(taskId) || null
}

/** 转换成对外响应：success 时带 result，其余只带状态；不泄露 userId / 内部时间戳 */
export function toPublicView(task) {
  if (!task) return null
  const view = {
    taskId: task.taskId,
    status: task.status,
    stage: task.stage,
    progress: task.progress,
    message: task.message,
    paperCount: task.paperCount,
  }
  if (task.status === 'success') view.result = task.result
  if (task.status === 'failed') view.error = task.error
  return view
}
