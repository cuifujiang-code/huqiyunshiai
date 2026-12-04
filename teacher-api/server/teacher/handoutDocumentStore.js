/**
 * 教辅排版工作台 · 文档存储层（本地 PostgreSQL）
 *
 * 数据契约：
 *   blocks_json  唯一真相（Tiptap JSON）
 *   blocks_html  渲染快照（列表缩略 / PDF 兜底）
 *   version      草稿不变；发布时 +1 并写版本表
 *
 * 安全：所有语句强制带 teacher_id，杜绝越权读写。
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

const LIST_COLS = `id, title, template, status, version, source_type, published_at, created_at, updated_at`

function normalizeBlocks(blocks) {
  if (!blocks) return { json: {}, html: '' }
  if (typeof blocks === 'string') {
    // 允许前端只传 HTML
    return { json: { type: 'doc', content: [] }, html: blocks }
  }
  return { json: blocks, html: '' }
}

export async function listDocuments(teacherId, { limit = 20, offset = 0 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 100)
  const off = Math.max(Number(offset) || 0, 0)
  const { rows } = await pool.query(
    `SELECT ${LIST_COLS} FROM handout_documents
     WHERE teacher_id = $1 AND status <> 'archived'
     ORDER BY updated_at DESC
     LIMIT $2 OFFSET $3`,
    [teacherId, lim, off],
  )
  const total = await pool.query(
    `SELECT count(*)::int AS n FROM handout_documents
     WHERE teacher_id = $1 AND status <> 'archived'`,
    [teacherId],
  )
  return { rows, total: total.rows[0]?.n || 0 }
}

export async function getDocument(teacherId, id) {
  const { rows } = await pool.query(
    `SELECT * FROM handout_documents WHERE id = $1 AND teacher_id = $2`,
    [id, teacherId],
  )
  return rows[0] || null
}

export async function createDocument(teacherId, payload = {}) {
  const title = String(payload.title || '未命名讲义').slice(0, 200)
  const template = payload.template === 'exam' ? 'exam' : 'handout'
  const blocksJson = payload.blocks_json && typeof payload.blocks_json === 'object'
    ? payload.blocks_json
    : normalizeBlocks(payload.blocks_html).json
  const blocksHtml = String(payload.blocks_html || '')

  const { rows } = await pool.query(
    `INSERT INTO handout_documents
       (teacher_id, title, template, blocks_json, blocks_html, source_type, source_question_ids)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::uuid[])
     RETURNING *`,
    [
      teacherId, title, template,
      JSON.stringify(blocksJson), blocksHtml,
      String(payload.source_type || 'manual'),
      Array.isArray(payload.source_question_ids) ? payload.source_question_ids : [],
    ],
  )
  return rows[0]
}

/**
 * 草稿保存：只更新内容，不动 version。
 * 乐观锁：带 expectedUpdatedAt 时，仅当库中 updated_at 与之一致才写入，
 * 否则抛 CONFLICT（说明另一个标签页已经改过）。
 */
export async function patchDocument(teacherId, id, payload = {}) {
  const sets = []
  const vals = []
  let i = 1

  if (payload.title !== undefined) { sets.push(`title = $${i++}`); vals.push(String(payload.title).slice(0, 200)) }
  if (payload.template !== undefined) { sets.push(`template = $${i++}`); vals.push(payload.template === 'exam' ? 'exam' : 'handout') }
  if (payload.blocks_json !== undefined) { sets.push(`blocks_json = $${i++}::jsonb`); vals.push(JSON.stringify(payload.blocks_json || {})) }
  if (payload.blocks_html !== undefined) { sets.push(`blocks_html = $${i++}`); vals.push(String(payload.blocks_html || '')) }

  if (!sets.length) return getDocument(teacherId, id)

  vals.push(id, teacherId)
  let where = `id = $${i++} AND teacher_id = $${i++}`
  if (payload.expectedUpdatedAt) {
    // 必须按毫秒级比对：pg 驱动把 timestamptz 转成 JS Date 再 JSON 序列化时只剩毫秒，
    // 而库里是微秒精度，直接等值比较永远不成立（会导致每次保存都误报冲突）。
    where += ` AND date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', $${i++}::timestamptz)`
    vals.push(payload.expectedUpdatedAt)
  }
  const { rows } = await pool.query(
    `UPDATE handout_documents SET ${sets.join(', ')}
     WHERE ${where}
     RETURNING ${LIST_COLS}, updated_at`,
    vals,
  )
  if (!rows.length) {
    // 区分「不存在」与「被别处改过」
    const exist = await pool.query(
      `SELECT updated_at FROM handout_documents WHERE id = $1 AND teacher_id = $2`,
      [id, teacherId],
    )
    if (exist.rows.length) {
      const err = new Error('文档已在其他地方更新，请刷新后再改')
      err.code = 'CONFLICT'
      err.currentUpdatedAt = exist.rows[0].updated_at
      throw err
    }
    return null
  }
  return rows[0]
}

/**
 * 发布：事务内 version+1 + 写版本快照。
 * 已发布文档再点发布 → 视为「发布新版本」。
 */
export async function publishDocument(teacherId, id) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const cur = await client.query(
      `SELECT * FROM handout_documents WHERE id = $1 AND teacher_id = $2 FOR UPDATE`,
      [id, teacherId],
    )
    const doc = cur.rows[0]
    if (!doc) {
      await client.query('ROLLBACK')
      return null
    }
    const nextVersion = Number(doc.version || 1) + 1
    const upd = await client.query(
      `UPDATE handout_documents
       SET status = 'published', version = $1, published_at = now()
       WHERE id = $2 AND teacher_id = $3
       RETURNING ${LIST_COLS}`,
      [nextVersion, id, teacherId],
    )
    await client.query(
      `INSERT INTO handout_document_versions
         (document_id, version, title, template, blocks_json, blocks_html)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (document_id, version) DO NOTHING`,
      [id, nextVersion, doc.title, doc.template, JSON.stringify(doc.blocks_json || {}), doc.blocks_html || ''],
    )
    await client.query('COMMIT')
    return upd.rows[0]
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

export async function listVersions(teacherId, id) {
  const own = await pool.query(
    `SELECT 1 FROM handout_documents WHERE id = $1 AND teacher_id = $2`,
    [id, teacherId],
  )
  if (!own.rows.length) return []
  const { rows } = await pool.query(
    `SELECT id, version, title, template, published_at
     FROM handout_document_versions
     WHERE document_id = $1
     ORDER BY version DESC`,
    [id],
  )
  return rows
}

export async function deleteDocument(teacherId, id) {
  const { rowCount } = await pool.query(
    `UPDATE handout_documents SET status = 'archived'
     WHERE id = $1 AND teacher_id = $2`,
    [id, teacherId],
  )
  return rowCount > 0
}
