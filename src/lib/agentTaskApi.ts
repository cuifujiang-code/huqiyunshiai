/**
 * 多智能体异步任务中枢 · 前端 API
 * 前台只做「下发 + 轮询」，长耗时计算全在后台 Worker。
 * 同源 /api/* 由 main.tsx 的 authFetchPatch 自动注入 Bearer。
 */
export type AgentTaskType = 'parse_document_lossless' | 'draw_geometry_ggb' | 'generate_study_report' | 'agent_run'
export type AgentTaskStatus = 'pending' | 'processing' | 'success' | 'failed'

export interface AgentTask {
  taskId: string
  ownerId?: string
  taskType: AgentTaskType | string
  status: AgentTaskStatus
  progress: number
  message: string
  params?: Record<string, any>
  result?: Record<string, any> | null
  resultPath?: string | null
  error?: { code: string; message: string } | null
  traceId?: string | null
  createdAt?: string | null
  startedAt?: string | null
  finishedAt?: string | null
}

export const TASK_TYPE_LABEL: Record<string, string> = {
  parse_document_lossless: '讲义无损解析',
  draw_geometry_ggb: '动态 GGB 几何',
  generate_study_report: '学情报告生成',
  agent_run: '主脑工具链',
}

function isTerminal(status: string) { return status === 'success' || status === 'failed' }
export { isTerminal }

async function json<T = any>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...options, headers: { Accept: 'application/json', ...(options?.headers || {}) } })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.success === false) {
    throw new Error(data?.message || `请求失败（${res.status}）`)
  }
  return data as T
}

/** 立刻受理，返回 taskId；服务端保证 <2 秒响应，不等待后台执行。 */
export async function submitAgentTask(taskType: AgentTaskType, params: Record<string, any> = {}): Promise<AgentTask> {
  const r = await json<{ taskId: string; status: AgentTaskStatus; message: string }>('/api/agent/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task_type: taskType, params }),
  })
  return {
    taskId: r.taskId,
    taskType,
    status: r.status,
    progress: 0,
    message: r.message || '任务已下发给对应部门',
    params,
  }
}

export async function fetchAgentTask(taskId: string): Promise<AgentTask> {
  const r = await json<{ task: AgentTask }>(`/api/agent/tasks/${encodeURIComponent(taskId)}`)
  return r.task
}

export async function listAgentTasks(limit = 30): Promise<AgentTask[]> {
  const r = await json<{ items: AgentTask[] }>(`/api/agent/tasks?limit=${limit}`)
  return Array.isArray(r.items) ? r.items : []
}

/** 递归轮询：只在有终态前的任务时继续；返回取消函数。 */
export function watchAgentTasks(
  ids: string[],
  onUpdate: (tasks: AgentTask[]) => void,
  onSettled?: (task: AgentTask) => void,
  intervalMs = 1800,
): () => void {
  let stopped = false
  const seen = new Set<string>()
  const tick = async () => {
    if (stopped || !ids.length) return
    try {
      const tasks = await Promise.all(ids.map((id) => fetchAgentTask(id).catch(() => null)))
      const valid = tasks.filter(Boolean) as AgentTask[]
      onUpdate(valid)
      for (const t of valid) {
        if (isTerminal(t.status) && !seen.has(t.taskId)) {
          seen.add(t.taskId)
          onSettled?.(t)
        }
      }
    } catch { /* 单轮失败不中断轮询 */ }
    if (!stopped) timer = window.setTimeout(tick, intervalMs)
  }
  let timer = window.setTimeout(tick, 300)
  return () => { stopped = true; window.clearTimeout(timer) }
}
