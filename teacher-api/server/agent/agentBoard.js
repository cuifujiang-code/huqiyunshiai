/**
 * server/agent/agentBoard.js —— 智能体运行看板数据（供 W 页面）
 *
 * 输出每个智能体的三个字段：
 *   - running：运行中（pending + processing）任务数
 *   - failed：最近 24h 失败任务数
 *   - recentMetrics：最近指标（近 24h 成功数/总数/成功率/平均耗时/最近活动时间/任务类型分布）
 *
 * 数据源：agent_tasks（PostgreSQL）。数据库不可用时返回 { available:false }，不抛错。
 */
import { createRequire } from 'node:module'
import { getPipelineMetrics } from './pipelineMetrics.js'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../../teacher-api/node_modules/pg') }
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
  idleTimeoutMillis: 8000,
})

const SQL = `
SELECT owner_id AS agent_id,
       COUNT(*) FILTER (WHERE status IN ('pending','processing')) AS running,
       COUNT(*) FILTER (WHERE status = 'failed' AND finished_at > NOW() - INTERVAL '24 hours') AS failed_24h,
       COUNT(*) FILTER (WHERE status = 'success' AND finished_at > NOW() - INTERVAL '24 hours') AS success_24h,
       COUNT(*) FILTER (WHERE status IN ('success','failed') AND finished_at > NOW() - INTERVAL '24 hours') AS done_24h,
       MAX(COALESCE(finished_at, heartbeat_at, started_at, created_at)) AS last_activity,
       AVG(EXTRACT(EPOCH FROM (finished_at - started_at)))
         FILTER (WHERE status = 'success' AND finished_at > NOW() - INTERVAL '24 hours') AS avg_duration_sec,
       jsonb_object_agg(task_type, cnt) AS by_task_type
FROM (
  SELECT owner_id, status, task_type, finished_at, heartbeat_at, started_at, created_at,
         COUNT(*) OVER (PARTITION BY owner_id, task_type) AS cnt
  FROM agent_tasks
) t
GROUP BY owner_id
ORDER BY last_activity DESC NULLS LAST
LIMIT 100
`

export async function getAgentBoard() {
  const generatedAt = new Date().toISOString()
  try {
    const { rows } = await pool.query(SQL)
    const agents = rows.map((r) => {
      const success = Number(r.success_24h) || 0
      const done = Number(r.done_24h) || 0
      return {
        agentId: r.agent_id,
        running: Number(r.running) || 0,
        failed: Number(r.failed_24h) || 0,
        recentMetrics: {
          successLast24h: success,
          totalLast24h: done,
          successRate: done ? Math.round((success / done) * 1000) / 10 : null,
          avgDurationSec: r.avg_duration_sec != null ? Math.round(Number(r.avg_duration_sec) * 10) / 10 : null,
          lastActivity: r.last_activity ? new Date(r.last_activity).toISOString() : null,
          byTaskType: r.by_task_type || {},
        },
      }
    })
    return { available: true, generatedAt, agents, pipelines: getPipelineMetrics().pipelines }
  } catch (e) {
    return { available: false, generatedAt, agents: [], pipelines: getPipelineMetrics().pipelines, error: String(e?.message || e).slice(0, 300) }
  }
}
