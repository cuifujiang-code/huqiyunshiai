/**
 * 家长-学生绑定 · 存储层
 *
 * 安全底线：家长端所有查询都必须以 parent_user_id 为起点 JOIN parent_student_bindings，
 * 拿不到绑定关系就返回空/403，绝不接受前端自报的 studentId。
 */
import { createRequire } from 'node:module'
import { assertStudentRole, assertNotSelf } from './bindingRoleGuard.js'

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

/** 家长绑定孩子：用绑定码（老师建档时生成） */
export async function bindByCode(parentUserId, bindCode, relation = '家长') {
  const code = String(bindCode || '').trim().toUpperCase()
  if (!code) throw new Error('请输入绑定码')

  const found = await pool.query(
    `SELECT id, name, grade FROM student_profiles WHERE upper(bind_code) = $1 LIMIT 1`,
    [code],
  )
  const profile = found.rows[0]
  if (!profile) throw new Error('绑定码不存在，请向老师确认')

  // 数据纯净底线：教师账号绝不能被当成孩子绑定；也禁止自己绑自己
  await assertStudentRole(profile.student_user_id, '家长绑定孩子')
  assertNotSelf(parentUserId, profile.student_user_id, '不能把自己绑定为自己的孩子')

  const { rows } = await pool.query(
    `INSERT INTO parent_student_bindings (parent_user_id, student_profile_id, bind_status, bind_method, relation)
     VALUES ($1, $2, 'active', 'code', $3)
     ON CONFLICT (parent_user_id, student_profile_id)
     DO UPDATE SET bind_status = 'active', updated_at = now()
     RETURNING *`,
    [parentUserId, profile.id, relation],
  )
  return { binding: rows[0], student: profile }
}

export async function listBindings(parentUserId) {
  const { rows } = await pool.query(
    `SELECT b.*, p.name AS student_name, p.grade, p.academic_baseline
     FROM parent_student_bindings b
     JOIN student_profiles p ON p.id = b.student_profile_id
     LEFT JOIN profiles role_p ON role_p.id = p.student_user_id
     LEFT JOIN auth_accounts role_a ON role_a.id = p.student_user_id
     WHERE b.parent_user_id = $1 AND b.bind_status = 'active'
       AND COALESCE(role_p.role, role_a.role, 'student') <> 'teacher'
     ORDER BY b.created_at DESC`,
    [parentUserId],
  )
  return rows
}

export async function unbind(parentUserId, bindingId) {
  const { rowCount } = await pool.query(
    `UPDATE parent_student_bindings SET bind_status = 'revoked'
     WHERE id = $1 AND parent_user_id = $2`,
    [bindingId, parentUserId],
  )
  return rowCount > 0
}

/**
 * 家长视角：绑定的孩子 + 当前 active 规划 + 节点
 * 未绑定返回 { bound: false }，不泄露任何学生数据。
 */
export async function getParentDashboard(parentUserId) {
  const bindings = await listBindings(parentUserId)
  if (!bindings.length) return { bound: false, students: [] }

  const students = []
  for (const b of bindings) {
    const planRes = await pool.query(
      `SELECT * FROM study_plans WHERE student_id = $1 AND status = 'active' LIMIT 1`,
      [b.student_profile_id],
    )
    const plan = planRes.rows[0] || null
    let nodes = []
    if (plan) {
      const n = await pool.query(
        `SELECT * FROM plan_nodes WHERE plan_id = $1 AND visible_to_parent = true
         ORDER BY period_start, sort_order`,
        [plan.id],
      )
      nodes = n.rows
    }
    // 是否绑定了老师（决定家长能否“发送给老师审核”）
    const t = await pool.query(
      `SELECT 1 FROM teacher_student_bindings
       WHERE student_profile_id = $1 AND bind_status = 'active' LIMIT 1`,
      [b.student_profile_id],
    )
    students.push({
      binding_id: b.id,
      hasTeacher: t.rows.length > 0,
      profile: {
        id: b.student_profile_id,
        name: b.student_name,
        grade: b.grade,
        academic_baseline: b.academic_baseline,
      },
      plan,
      nodes,
    })
  }
  return { bound: true, students }
}

/** 校验：该学生是否确实绑定到当前家长（任何家长端写操作前必须调） */
export async function assertBound(parentUserId, studentProfileId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM parent_student_bindings b
     JOIN student_profiles sp ON sp.id = b.student_profile_id
     LEFT JOIN profiles role_p ON role_p.id = sp.student_user_id
     LEFT JOIN auth_accounts role_a ON role_a.id = sp.student_user_id
     WHERE b.parent_user_id = $1 AND b.student_profile_id = $2 AND b.bind_status = 'active'
       AND COALESCE(role_p.role, role_a.role, 'student') <> 'teacher'`,
    [parentUserId, studentProfileId],
  )
  return rows.length > 0
}
