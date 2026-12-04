/**
 * 全站异步通知中枢（系统底层活物化 · 任务二）
 * 所有写入都带 ref_type/ref_id，用唯一索引保证业务事件幂等。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})

/**
 * @param {object} n {userId,type,title,content,link,actorId,refType,refId}
 * @returns {object|null} 新建的通知；重复事件返回 null
 */
export async function createNotification(n = {}) {
  if (!n.userId) return null
  try {
    const { rows } = await pool.query(
      `INSERT INTO notifications(user_id,type,title,content,link,actor_id,ref_type,ref_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [n.userId, n.type || 'system', String(n.title || '').slice(0, 120), String(n.content || '').slice(0, 1000),
        n.link || null, n.actorId || null, n.refType || null, n.refId ? String(n.refId) : null],
    )
    return rows[0] || null
  } catch (e) {
    console.warn('[notify] 写入失败', e.message)
    return null
  }
}

export async function listNotifications(userId, { limit = 30, offset = 0, unreadOnly = false } = {}) {
  if (!userId) return { items: [], total: 0, unread: 0 }
  const where = unreadOnly ? 'user_id=$1 AND is_read=false' : 'user_id=$1'
  const [rows, total, unread] = await Promise.all([
    pool.query(
      `SELECT id,type,title,content,link,is_read,created_at
       FROM notifications WHERE ${where}
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [userId, Math.min(Number(limit) || 30, 100), Math.max(Number(offset) || 0, 0)],
    ),
    pool.query(`SELECT count(*)::int AS n FROM notifications WHERE ${where}`, [userId]),
    pool.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND is_read=false`, [userId]),
  ])
  return {
    items: rows.rows.map((r) => ({ ...r, created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at })),
    total: total.rows[0]?.n || 0,
    unread: unread.rows[0]?.n || 0,
  }
}

/** 从学生档案 id 反查登录账号 id（禁止信任前端传 userId） */
export async function resolveStudentUserId(profileId) {
  if (!profileId) return null
  const { rows } = await pool.query(
    `SELECT student_user_id FROM student_profiles WHERE id = $1 LIMIT 1`, [profileId],
  )
  return rows[0]?.student_user_id || null
}

/** 从学生档案 id 反查已绑定家长账号（用于诊断红灯通知） */
export async function resolveParentUserIds(profileId) {
  if (!profileId) return []
  const { rows } = await pool.query(
    `SELECT parent_user_id FROM parent_student_bindings WHERE student_profile_id = $1 AND bind_status = 'active'`,
    [profileId],
  )
  return rows.map((r) => r.parent_user_id).filter(Boolean)
}

export async function unreadCount(userId) {
  if (!userId) return 0
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND is_read=false`, [userId],
  )
  return rows[0]?.n || 0
}

export async function markRead(userId, ids = []) {
  if (!userId) return 0
  if (!Array.isArray(ids) || ids.length === 0) {
    const r = await pool.query(
      `UPDATE notifications SET is_read=true, read_at=now() WHERE user_id=$1 AND is_read=false`, [userId],
    )
    return r.rowCount || 0
  }
  const clean = ids.filter((x) => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)).slice(0, 100)
  if (!clean.length) return 0
  const r = await pool.query(
    `UPDATE notifications SET is_read=true, read_at=now()
     WHERE user_id=$1 AND id = ANY($2::uuid[])`, [userId, clean],
  )
  return r.rowCount || 0
}

export default { createNotification, listNotifications, unreadCount, markRead, resolveStudentUserId, resolveParentUserIds }
