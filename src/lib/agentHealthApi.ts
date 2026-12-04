/**
 * 多智能体状态感知 · 前端 API
 * ------------------------------------------------------------------
 * 「活着的多智能体协同」：各部门并行运转、各自负责、互相兜底。
 * 本模块把后台任务队列翻译成一张「活跃智能体状态看板」，并支持
 * 严重错误 → 标记降级 → 通知主脑干预。
 */
import { listAgentTasks, TASK_TYPE_LABEL, type AgentTask } from './agentTaskApi'
import { isRendererDegraded } from './dataSchemaAdapter'

export type AgentHealthState = 'normal' | 'busy' | 'degraded' | 'idle'

export interface AgentHealthRow {
  key: string
  name: string
  state: AgentHealthState
  stateLabel: string
  running: number
  queued: number
  succeeded: number
  failed: number
  successRate: number | null
  lastMessage: string
  updatedAt: string | null
}

const STATE_LABEL: Record<AgentHealthState, string> = {
  normal: '正常',
  busy: '运行中',
  degraded: '降级运行',
  idle: '空闲',
}

/** 按 taskType 聚合任务列表 → 各智能体状态 */
export function aggregateAgentHealth(tasks: AgentTask[], frontendDegraded = false): AgentHealthRow[] {
  const groups = new Map<string, AgentTask[]>()
  for (const t of tasks || []) {
    const k = t.taskType || 'unknown'
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(t)
  }

  const rows: AgentHealthRow[] = []
  for (const [key, list] of groups) {
    const running = list.filter((t) => t.status === 'processing').length
    const queued = list.filter((t) => t.status === 'pending').length
    const succeeded = list.filter((t) => t.status === 'success').length
    const failed = list.filter((t) => t.status === 'failed').length
    const done = succeeded + failed
    const successRate = done ? Math.round((succeeded / done) * 100) : null
    // 降级判定：失败率 > 50% 且样本 ≥ 3
    const degraded = (done >= 3 && failed / done > 0.5)
      || (key === 'agent_run' && frontendDegraded)
    const state: AgentHealthState = degraded ? 'degraded'
      : running > 0 ? 'busy'
        : list.length > 0 ? 'normal' : 'idle'
    const last = [...list].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0]
    rows.push({
      key,
      name: TASK_TYPE_LABEL[key] || key,
      state,
      stateLabel: STATE_LABEL[state],
      running, queued, succeeded, failed, successRate,
      lastMessage: String(last?.message || last?.error?.message || '').slice(0, 80),
      updatedAt: last?.createdAt || null,
    })
  }

  // 四大核心智能体永远在册（即使当前无任务），状态由队列数据推断。
  // 这样看板不会因某一部门暂无任务而"少一个引擎"，符合「各部门并行运转」的全局视角。
  const CORE: Array<{ key: string; name: string; idleMessage: string }> = [
    { key: 'parse_document_lossless', name: '无损解析引擎', idleMessage: '待命 · 解析通道正常' },
    { key: 'draw_geometry_ggb', name: 'GGB 动态几何引擎', idleMessage: '待命 · 渲染通道正常' },
    { key: 'agent_run', name: '主脑调度中枢', idleMessage: '待命 · 工具链就绪' },
    { key: 'frontend_renderer', name: '前端渲染器', idleMessage: '防御性渲染 + 数据契约已上线' },
  ]
  for (const c of CORE) {
    if (rows.some((r) => r.key === c.key)) continue
    rows.push({
      key: c.key,
      name: c.name,
      state: c.key === 'frontend_renderer' && frontendDegraded ? 'degraded' : 'idle',
      stateLabel: c.key === 'frontend_renderer' && frontendDegraded ? '降级运行' : '空闲',
      running: 0, queued: 0, succeeded: 0, failed: 0, successRate: null,
      lastMessage: c.key === 'frontend_renderer' && frontendDegraded ? '检测到结构断层警报，已通知主脑' : c.idleMessage,
      updatedAt: new Date().toISOString(),
    })
  }
  // 前端渲染器始终反映真实降级状态（即使队列里有它的记录也覆盖）
  const fr = rows.find((r) => r.key === 'frontend_renderer')
  if (fr && frontendDegraded) { fr.state = 'degraded'; fr.stateLabel = '降级运行' }

  return rows
}

/** 拉取并聚合当前活跃智能体状态 */
export async function fetchAgentHealth(frontendDegraded?: boolean): Promise<AgentHealthRow[]> {
  const degraded = frontendDegraded ?? isRendererDegraded()
  const tasks = await listAgentTasks(60)
  return aggregateAgentHealth(tasks, degraded)
}

/** 通知主脑干预：下发一个 agent_run 任务（fire-and-forget） */
export async function notifyBrainIntervention(reason: string): Promise<void> {
  try {
    const { submitAgentTask } = await import('./agentTaskApi')
    await submitAgentTask('agent_run', {
      instruction: `【前端体验智能体告警·主脑干预】${reason}。请检查数据格式契约与渲染链路，返回修复建议。`,
    })
  } catch { /* 通知失败不影响主链 */ }
}
