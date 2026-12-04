/**
 * server/paperTools/questionFiguresStore.js —— 组卷图资产门禁（只取 approved）
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../../teacher-api/node_modules/pg') }
const pool = new pg.Pool({
  host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi', user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 4, idleTimeoutMillis: 8000,
})

/** 组卷唯一入口：只返回 approved 图资产；pending/missing/rejected 一律不返给组卷。 */
export async function listApprovedFigures(questionIds = []) {
  if (!Array.isArray(questionIds) || !questionIds.length) return []
  const ids = questionIds.map(String)
  const { rows } = await pool.query(
    `SELECT id, question_id, seq, type, source, confidence, spec, image_url, source_file, page, bbox, width, height
       FROM question_figures
      WHERE question_id = ANY($1::uuid[]) AND status = 'approved'
      ORDER BY question_id, seq`, [ids])
  return rows.map((r) => ({
    id: r.id, questionId: r.question_id, seq: r.seq, type: r.type, source: r.source,
    confidence: Number(r.confidence), spec: r.spec || null, imageUrl: r.image_url,
    sourceFile: r.source_file || null, page: r.page, bbox: r.bbox || null,
    width: r.width, height: r.height, status: 'approved',
  }))
}

export async function countApproved(questionIds = []) {
  if (!questionIds.length) return 0
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM question_figures WHERE question_id = ANY($1::uuid[]) AND status = 'approved'`,
    [questionIds.map(String)])
  return rows[0]?.n || 0
}
