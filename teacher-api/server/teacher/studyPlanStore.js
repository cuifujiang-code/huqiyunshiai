/**
 * 学涯规划引擎 · 存储层（本地 PostgreSQL）
 *
 * 三张表：student_profiles / study_plans / plan_nodes
 * 关键约束：同一学生只能有一份 active 规划（数据库唯一索引保证）
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let pg
try {
  pg = require('pg')
} catch {
  pg = require('../../teacher-api/node_modules/pg')
}
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 5,
})

/* ───────────── 学生档案 ───────────── */

export async function createProfile(teacherId, payload = {}) {
  const { rows } = await pool.query(
    `INSERT INTO student_profiles
       (teacher_id, name, grade, region, school, subject_plan, target_colleges,
        family_context, subjective_state, academic_baseline, profile_completeness)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11)
     RETURNING *`,
    [
      teacherId,
      String(payload.name || '未命名学生').slice(0, 60),
      String(payload.grade || '高一'),
      String(payload.region || '浙江'),
      payload.school || null,
      JSON.stringify(payload.subject_plan || {}),
      JSON.stringify(payload.target_colleges || []),
      JSON.stringify(payload.family_context || {}),
      JSON.stringify(payload.subjective_state || {}),
      JSON.stringify(payload.academic_baseline || {}),
      Number(payload.profile_completeness || 0),
    ],
  )
  return rows[0]
}

export async function listProfiles(teacherId, { limit = 20, offset = 0 } = {}) {
  const { rows } = await pool.query(
    `SELECT p.*,
            (SELECT count(*)::int FROM study_plans s WHERE s.student_id = p.id) AS plan_count,
            (SELECT s.id FROM study_plans s WHERE s.student_id = p.id AND s.status = 'active' LIMIT 1) AS active_plan_id
     FROM student_profiles p
     WHERE p.teacher_id = $1
     ORDER BY p.updated_at DESC
     LIMIT $2 OFFSET $3`,
    [teacherId, Math.min(limit, 50), Math.max(offset, 0)],
  )
  return rows
}

export async function getProfile(teacherId, id) {
  const { rows } = await pool.query(
    `SELECT * FROM student_profiles WHERE id = $1 AND teacher_id = $2`,
    [id, teacherId],
  )
  return rows[0] || null
}

/* ───────────── 规划 + 节点 ───────────── */

/**
 * 创建规划并批量写入节点（一个事务）。
 * nodes 结构：[{ node_type, title, description, period_start, period_end,
 *                granularity, metric, linked_materials, delivery_mode, sort_order }]
 */
export async function createPlanWithNodes(teacherId, payload = {}) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // 校验档案归属：有 teacherId 时必须匹配；无 teacherId（学生自助/系统生成）只校验存在
    const own = teacherId
      ? await client.query(
        `SELECT id FROM student_profiles WHERE id = $1 AND teacher_id = $2`,
        [payload.student_id, teacherId],
      )
      : await client.query(
        `SELECT id FROM student_profiles WHERE id = $1`,
        [payload.student_id],
      )
    if (!own.rows.length) {
      await client.query('ROLLBACK')
      return null
    }

    // 旧 active 规划归档（同一学生只能一份 active）
    if (payload.activate !== false) {
      await client.query(
        `UPDATE study_plans SET status = 'archived'
         WHERE student_id = $1 AND status = 'active'`,
        [payload.student_id],
      )
    }

    const planRes = await client.query(
      `INSERT INTO study_plans
         (student_id, plan_type, title, target, constraints, roadmap_summary,
          strategy_note, status, generated_by, ai_model)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        payload.student_id,
        String(payload.plan_type || 'score'),
        String(payload.title || '学涯规划').slice(0, 120),
        JSON.stringify(payload.target || {}),
        JSON.stringify(payload.constraints || {}),
        payload.roadmap_summary || null,
        payload.strategy_note || null,
        payload.activate === false ? 'draft' : 'active',
        String(payload.generated_by || 'ai'),
        payload.ai_model || null,
      ],
    )
    const plan = planRes.rows[0]

    const nodes = Array.isArray(payload.nodes) ? payload.nodes : []
    const saved = []
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i]
      const r = await client.query(
        `INSERT INTO plan_nodes
           (plan_id, node_type, title, description, period_start, period_end,
            granularity, metric, linked_materials, delivery_mode, sort_order, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)
         RETURNING *`,
        [
          plan.id,
          String(n.node_type || 'task'),
          String(n.title || '未命名节点').slice(0, 200),
          n.description || null,
          n.period_start,
          n.period_end,
          String(n.granularity || 'week'),
          n.metric ? JSON.stringify(n.metric) : null,
          JSON.stringify(n.linked_materials || []),
          n.delivery_mode || null,
          Number(n.sort_order ?? i),
          String(n.status || 'pending'),
        ],
      )
      saved.push(r.rows[0])
    }

    await client.query('COMMIT')
    return { plan, nodes: saved }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

export async function getPlanWithNodes(teacherId, planId) {
  const p = await pool.query(
    `SELECT s.*, p.name AS student_name, p.grade, p.academic_baseline, p.target_colleges
     FROM study_plans s
     JOIN student_profiles p ON p.id = s.student_id
     WHERE s.id = $1 AND p.teacher_id = $2`,
    [planId, teacherId],
  )
  if (!p.rows.length) return null
  const nodes = await pool.query(
    `SELECT * FROM plan_nodes WHERE plan_id = $1 ORDER BY period_start, sort_order`,
    [planId],
  )
  return { plan: p.rows[0], nodes: nodes.rows }
}

export async function listPlansByStudent(teacherId, studentId) {
  // studentId 为空时返回该老师名下全部规划（前端首次进入不必先拿 id）
  // 注意：前端可能拼出字符串 "undefined"/"null"，必须挡掉，否则 uuid 转换直接报错
  const sid = String(studentId ?? '').trim()
  const validSid = sid && sid !== 'undefined' && sid !== 'null' ? sid : ''
  const { rows } = validSid
    ? await pool.query(
      `SELECT s.* FROM study_plans s
       JOIN student_profiles p ON p.id = s.student_id
       WHERE s.student_id = $1 AND p.teacher_id = $2
       ORDER BY s.created_at DESC`,
      [validSid, teacherId],
    )
    : await pool.query(
      `SELECT s.*, p.name AS student_name FROM study_plans s
       JOIN student_profiles p ON p.id = s.student_id
       WHERE p.teacher_id = $1
       ORDER BY s.created_at DESC LIMIT 50`,
      [teacherId],
    )
  return rows
}

export async function updateNodeStatus(teacherId, nodeId, patch = {}) {
  const { rows } = await pool.query(
    `UPDATE plan_nodes n
     SET status = COALESCE($3, n.status),
         risk_level = COALESCE($4, n.risk_level),
         risk_reason = COALESCE($5, n.risk_reason),
         metric = COALESCE($6::jsonb, n.metric)
     FROM study_plans s, student_profiles p
     WHERE n.id = $1 AND n.plan_id = s.id AND s.student_id = p.id AND p.teacher_id = $2
     RETURNING n.*`,
    [
      nodeId, teacherId,
      patch.status || null, patch.risk_level || null, patch.risk_reason || null,
      patch.metric ? JSON.stringify(patch.metric) : null,
    ],
  )
  return rows[0] || null
}
