/**
 * authorBankRoute.js — 作者题库只读 API（最小）
 * GET /api/author-bank/questions?topic=&type=&q=&page=
 * GET /api/author-bank/questions/:id
 * 鉴权：globalIdentityGuard 已要求登录；本路由只读，写接口未开放。
 */
import pg from 'pg'

const { Pool } = pg
let pool = null
function getPool() {
  if (!pool) {
    pool = new Pool({
      host: process.env.PG_HOST || '127.0.0.1',
      port: Number(process.env.PG_PORT) || 5432,
      database: process.env.PG_DATABASE || 'teacherapi',
      user: process.env.PG_USER || 'teacherapi',
      password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
      max: 5,
    })
  }
  return pool
}

const PAGE_SIZE = 20
const COLUMNS = 'id, source, stem, options, solution, review, answer, figure_path, topic, type, style_tag, content_hash, created_at, updated_at'

function publicBase(req) {
  const env = String(process.env.AUTHOR_BANK_PUBLIC_BASE || '').replace(/\/+$/, '')
  if (env) return env
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https'
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'huqiyunshiai.online'
  return `${proto}://${host}`
}

function figureUrl(req, figurePath) {
  if (!figurePath) return null
  const rel = String(figurePath).replace(/^\/+/, '')
  const path = rel.startsWith('uploads/') ? rel : `uploads/${rel}`
  return `${publicBase(req)}/${path}`
}

function decorate(req, row) {
  return { ...row, figure_url: figureUrl(req, row.figure_path) }
}

export default async function authorBankHandler(req, res) {
  try {
    if (!req.identity?.id) return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, message: '作者题库当前仅开放只读接口（管理员写接口后续开放）' })
    }
    const raw = String(req.originalUrl || req.url || '')
    const pathname = raw.split('?')[0].replace(/^\/api\/author-bank/, '').replace(/\/+$/, '') || '/'
    const db = getPool()

    if (pathname === '/questions' || pathname === '/questions/') {
      const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1)
      const topic = String(req.query?.topic || '').trim()
      const type = String(req.query?.type || '').trim()
      const q = String(req.query?.q || '').trim()
      const where = []
      const params = []
      if (topic) { params.push(topic); where.push(`topic = $${params.length}`) }
      if (type) { params.push(type); where.push(`type = $${params.length}`) }
      if (q) { params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`); where.push(`stem ILIKE $${params.length}`) }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const limitParam = params.length + 1
      const offsetParam = params.length + 2
      params.push(PAGE_SIZE, (page - 1) * PAGE_SIZE)
      const rows = await db.query(
        `SELECT ${COLUMNS} FROM author_questions ${whereSql} ORDER BY id ASC LIMIT $${limitParam} OFFSET $${offsetParam}`,
        params,
      )
      const countParams = params.slice(0, params.length - 2)
      const totalRes = await db.query(`SELECT count(*)::int AS total FROM author_questions ${whereSql}`, countParams)
      const total = Number(totalRes.rows[0]?.total || 0)
      return res.status(200).json({
        success: true,
        page,
        pageSize: PAGE_SIZE,
        total,
        totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
        items: rows.rows.map((r) => decorate(req, r)),
      })
    }

    const m = pathname.match(/^\/questions\/([^/]+)$/)
    if (m) {
      const id = decodeURIComponent(m[1])
      const r = await db.query(`SELECT ${COLUMNS} FROM author_questions WHERE id = $1 LIMIT 1`, [id])
      if (!r.rows.length) return res.status(404).json({ success: false, message: '题目不存在' })
      return res.status(200).json({ success: true, item: decorate(req, r.rows[0]) })
    }

    return res.status(404).json({ success: false, message: '作者题库接口不存在' })
  } catch (e) {
    console.error('[author-bank]', e?.message || e)
    if (!res.headersSent) return res.status(500).json({ success: false, message: '作者题库查询失败' })
  }
}
