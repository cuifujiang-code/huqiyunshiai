/**
 * 老师待办中心
 * 家长端提交补救审核 → 写入本表 → 老师端红点 + 待办列表 → 通过/驳回
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi', user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 5,
})

export async function createTask(payload = {}) {
  const { rows } = await pool.query(
    `INSERT INTO teacher_tasks
       (teacher_id, student_id, parent_user_id, task_type, title, detail, related_plan_node_id)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
     RETURNING *`,
    [
      payload.teacher_id, payload.student_id || null, payload.parent_user_id || null,
      String(payload.task_type || 'remedy_review'),
      String(payload.title || '待办').slice(0, 200),
      JSON.stringify(payload.detail || {}),
      payload.related_plan_node_id || null,
    ],
  )
  return rows[0]
}

export async function listTasks(teacherId, { status = 'pending', limit = 30 } = {}) {
  const { rows } = await pool.query(
    `SELECT t.*, p.name AS student_name
     FROM teacher_tasks t
     LEFT JOIN student_profiles p ON p.id = t.student_id
     WHERE t.teacher_id = $1 AND ($2 = 'all' OR t.status = $2)
     ORDER BY t.created_at DESC LIMIT $3`,
    [teacherId, status, Math.min(limit, 100)],
  )
  return rows
}

export async function countPending(teacherId) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM teacher_tasks WHERE teacher_id = $1 AND status = 'pending'`,
    [teacherId],
  )
  return rows[0]?.n || 0
}

export async function handleTask(teacherId, taskId, action) {
  const status = action === 'approve' ? 'done' : 'rejected'
  const { rows } = await pool.query(
    `UPDATE teacher_tasks SET status = $3, handled_at = now()
     WHERE id = $1 AND teacher_id = $2 RETURNING *`,
    [taskId, teacherId, status],
  )
  return rows[0] || null
}
