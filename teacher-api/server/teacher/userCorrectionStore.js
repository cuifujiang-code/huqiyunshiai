/**
 * 纠错语料飞轮 · 存储层
 *
 * 所有写入均为「静默」：埋点失败只打日志，绝不向调用方抛错。
 * 身份由后端从 req.identity.id 传入，前端传来的 user_id 一律忽略。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../node_modules/pg') }
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})

/** 允许的操作类型（防止脏数据混入微调集） */
export const ACTION_TYPES = new Set([
  'geometry_redraw', 'formula_edit', 'plan_reject', 'plan_regenerate', 'question_fix',
])

const MAX_CONTENT = 20000 // 单条语料上限，GGB XML 可能在几 KB 量级

const clip = (v, n = MAX_CONTENT) => (v == null ? null : String(v).slice(0, n))

/**
 * 静默写入一条纠错记录。
 * @param {string} userId        后端解析出的真实用户 id
 * @param {object} payload
 * @returns {Promise<{id:string}|null>} 失败返回 null
 */
export async function createCorrection(userId, payload = {}) {
  const action = String(payload.action_type || '')
  if (!userId || !ACTION_TYPES.has(action)) return null
  const before = clip(payload.before_content)
  const after = clip(payload.after_content)
  // 无任何实质变化、也没有原因说明的记录没有训练价值
  if (before === after && !String(payload.reason || '').trim()) return null
  try {
    const { rows } = await pool.query(
      `INSERT INTO user_corrections
        (user_id, action_type, before_content, after_content, reason,
         subject, grade_level, province, context_type, context_id, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
       RETURNING id`,
      [userId, action, before, after, clip(payload.reason, 2000),
        String(payload.subject || '数学').slice(0, 40),
        String(payload.grade_level || '高中').slice(0, 40),
        String(payload.province || '浙江').slice(0, 40),
        clip(payload.context_type, 80), clip(payload.context_id, 120),
        JSON.stringify(payload.metadata || {})],
    )
    return rows[0] || null
  } catch (e) {
    console.warn('[correction] 静默埋点写入失败', e.message)
    return null
  }
}

/** 一次业务动作写多条（如家长驳回 + 重新生成），全部静默 */
export async function createCorrections(userId, items = []) {
  const out = []
  for (const item of items) {
    const r = await createCorrection(userId, item)
    if (r) out.push(r)
  }
  return out
}

/**
 * 增量拉取待导出语料（供每周 JSONL 打包脚本使用）。
 * @param {{limit?:number, sinceDays?:number, actionType?:string}} opts
 */
export async function listUnexported(opts = {}) {
  const limit = Math.min(Number(opts.limit) || 5000, 50000)
  const params = [limit]
  let where = 'exported_at IS NULL'
  if (opts.sinceDays) {
    params.push(`${opts.sinceDays} days`)
    where += ` AND created_at >= now() - $${params.length}::interval`
  }
  if (opts.actionType) {
    params.push(String(opts.actionType))
    where += ` AND action_type = $${params.length}`
  }
  const sql = `SELECT id, user_id, action_type, before_content, after_content, reason,
                      subject, grade_level, province, context_type, context_id, metadata, created_at
               FROM user_corrections WHERE ${where}
               ORDER BY created_at ASC LIMIT $1`
  const { rows } = await pool.query(sql, params)
  return rows
}

/** 全量拉取（--all 强制重建数据集时使用） */
export async function listAll(opts = {}) {
  const limit = Math.min(Number(opts.limit) || 50000, 50000)
  const { rows } = await pool.query(
    `SELECT id, user_id, action_type, before_content, after_content, reason,
            subject, grade_level, province, context_type, context_id, metadata, created_at
     FROM user_corrections ORDER BY created_at ASC LIMIT $1`,
    [limit],
  )
  return rows
}

/** 标记已导出，避免下一期重复打包 */
export async function markExported(ids = []) {
  const list = ids.filter(Boolean).map(String)
  if (!list.length) return 0
  try {
    const { rowCount } = await pool.query(
      'UPDATE user_corrections SET exported_at = now() WHERE id = ANY($1::uuid[])',
      [list],
    )
    return rowCount || 0
  } catch (e) {
    console.warn('[correction] 标记导出失败', e.message)
    return 0
  }
}

/** 运营/审计用：按操作类型统计 */
export async function stats() {
  const { rows } = await pool.query(
    `SELECT action_type, subject, count(*)::int AS n,
            count(*) FILTER (WHERE exported_at IS NOT NULL)::int AS exported
     FROM user_corrections GROUP BY action_type, subject ORDER BY n DESC`,
  )
  return rows
}

export default { createCorrection, createCorrections, listUnexported, listAll, markExported, stats, ACTION_TYPES }
