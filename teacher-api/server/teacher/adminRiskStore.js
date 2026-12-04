/**
 * 管理员风控存储层：用户封禁 / 封禁校验 / Admin 鉴权
 *
 * 设计原则：
 *   1. 封禁状态落在 profiles.is_banned（迁移 042），API 中间件统一拦截。
 *   2. 禁止封禁 admin 角色，避免管理员把自己锁在门外。
 *   3. Admin 鉴权双通道：服务端 x-admin-token（RESOURCE_ADMIN_TOKEN）或
 *      已登录且 role='admin' 的 Bearer 会话（供现有管理端页面使用）。
 *   4. 双目录可移植：server/teacher/ 与 teacher-api/server/teacher/ 同一份代码。
 */
import { createRequire } from 'node:module'
import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** 双目录结构下 authLocal.js 的位置不同，运行时探测，禁止静态 import 解析失败拖垮整条路由 */
function authLocalHref() {
  const candidates = [
    new URL('../authLocal.js', import.meta.url),
    new URL('../../teacher-api/server/authLocal.js', import.meta.url),
  ]
  const found = candidates.find((u) => existsSync(fileURLToPath(u)))
  return (found || candidates[0]).href
}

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
  max: 3,
})

let columnsReady = false
export async function ensureRiskColumns() {
  if (columnsReady) return
  try {
    await pool.query(`
      ALTER TABLE public.profiles
        ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS ban_reason TEXT NOT NULL DEFAULT ''
    `)
    columnsReady = true
  } catch (e) {
    // 线上表属主为 postgres，迁移 042 已执行；teacherapi 无权 ALTER 属预期
    console.warn('[admin-risk] profiles 列自愈跳过（以迁移 042 为准）:', e.message)
    columnsReady = true
  }
}

function normalizeIdentifier(raw) {
  const s = String(raw || '').trim()
  const digits = s.replace(/\D/g, '')
  if (digits.length === 11) return `+86${digits}`
  if (digits.length === 13 && digits.startsWith('86')) return `+${digits}`
  return s.toLowerCase()
}

/** 用户是否封禁（按 id） */
export async function isBannedUser(userId) {
  if (!userId) return false
  await ensureRiskColumns()
  try {
    const r = await pool.query(
      'SELECT is_banned FROM profiles WHERE id::text = $1 LIMIT 1', [String(userId)]
    )
    return !!r.rows[0]?.is_banned
  } catch (e) {
    console.error('[admin-risk] isBannedUser:', e.message)
    return false
  }
}

/** 登录/注册拦截：手机号或邮箱是否关联被封禁账号 */
export async function isBannedIdentifier(identifier) {
  const key = normalizeIdentifier(identifier)
  if (!key) return false
  await ensureRiskColumns()
  try {
    const r = await pool.query(
      `SELECT p.is_banned
         FROM auth_accounts a
         JOIN profiles p ON p.id::text = a.id::text
        WHERE a.phone = $1 OR a.email = $1 OR p.phone = $1
        LIMIT 1`, [key]
    )
    return !!r.rows[0]?.is_banned
  } catch (e) {
    console.error('[admin-risk] isBannedIdentifier:', e.message)
    return false
  }
}

/** 封禁 / 解封 */
export async function setUserBanned({ userId, banned = true, reason = '' }) {
  if (!userId) throw Object.assign(new Error('缺少 userId'), { status: 400 })
  await ensureRiskColumns()
  const target = await pool.query(
    `SELECT p.id::text AS id, p.is_banned, a.role
       FROM profiles p LEFT JOIN auth_accounts a ON a.id::text = p.id::text
      WHERE p.id::text = $1 LIMIT 1`, [String(userId)]
  )
  if (!target.rows.length) throw Object.assign(new Error('用户不存在'), { status: 404 })
  if (target.rows[0].role === 'admin') {
    throw Object.assign(new Error('禁止封禁管理员账号'), { status: 400 })
  }
  const next = banned === true || banned === 'true' || banned === 1
  const res = await pool.query(
    `UPDATE profiles
        SET is_banned = $2,
            banned_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
            ban_reason = CASE WHEN $2 THEN $3 ELSE '' END,
            updated_at = NOW()
      WHERE id::text = $1
      RETURNING id::text AS id, is_banned, ban_reason, banned_at, phone, role, display_name`,
    [String(userId), next, String(reason || '').slice(0, 300)]
  )
  return res.rows[0]
}

/** 用户角色（学生判定用；显式 userId 无 Bearer 时兜底） */
export async function getUserRole(userId) {
  if (!userId) return ''
  try {
    const r = await pool.query('SELECT role FROM auth_accounts WHERE id::text = $1 LIMIT 1', [String(userId)])
    return r.rows[0]?.role || ''
  } catch { return '' }
}

/** 已封禁用户列表（管理端展示用） */
export async function listBannedUsers() {
  await ensureRiskColumns()
  try {
    const r = await pool.query(
      `SELECT p.id::text AS id, p.phone, p.role, p.display_name, p.ban_reason, p.banned_at
         FROM profiles p
        WHERE p.is_banned = true
        ORDER BY p.banned_at DESC
        LIMIT 100`
    )
    return r.rows
  } catch (e) {
    console.error('[admin-risk] listBannedUsers:', e.message)
    return []
  }
}

/** Admin 鉴权：x-admin-token 或 role=admin 的 Bearer 会话 */
export async function isAdminRequest(req) {
  const supplied = String(req.headers?.['x-admin-token'] || req.body?.adminToken || '').trim()
  const expected = String(process.env.RESOURCE_ADMIN_TOKEN || '').trim()
  if (supplied && expected && supplied.length === expected.length) {
    const a = Buffer.from(supplied); const b = Buffer.from(expected)
    if (timingSafeEqual(a, b)) return true
  }
  const h = String(req.headers?.authorization || '')
  if (h.startsWith('Bearer ')) {
    try {
      const { default: authLocal } = await import(authLocalHref())
      const resolved = await authLocal.resolveSession(h.slice(7).trim())
      if (resolved?.user?.role === 'admin') return true
    } catch { /* token 无效 */ }
  }
  return false
}

/** 全局中间件：封禁用户所有 API 一律 403 */
export async function banGuard(req, res, next) {
  try {
    const p = String(req.path || req.originalUrl || '').split('?')[0]
    // 0) 服务端 Admin Token 调用的风控接口必须放行，否则管理员无法解封被封用户
    if (p.startsWith('/api/admin/')) {
      const supplied = String(req.headers?.['x-admin-token'] || '').trim()
      const expected = String(process.env.RESOURCE_ADMIN_TOKEN || '').trim()
      if (supplied && expected && supplied.length === expected.length) {
        const a = Buffer.from(supplied); const b = Buffer.from(expected)
        if (timingSafeEqual(a, b)) return next()
      }
    }
    // 1) 登录/注册入口：按手机号/邮箱拦截（避免被封用户改密码重进）
    if (p.startsWith('/api/auth/') && ['POST', 'PUT'].includes(req.method)) {
      const key = req.body?.phone || req.body?.email
      if (key && await isBannedIdentifier(key)) {
        return res.status(403).json({ success: false, code: 'USER_BANNED', message: '账号已被封禁，禁止登录' })
      }
    }
    // 2) Bearer 会话用户
    const h = String(req.headers?.authorization || '')
    if (h.startsWith('Bearer ')) {
      try {
        // ★ 修复：原来硬编码 ../../authLocal.js，在 server/ 入口下解析到不存在的
        //   项目根目录文件，异常被 catch 吞掉 → Bearer 用户封禁检查静默失效。
        const { default: authLocal } = await import(authLocalHref())
        const resolved = await authLocal.resolveSession(h.slice(7).trim())
        if (resolved?.user?.id && await isBannedUser(resolved.user.id)) {
          return res.status(403).json({ success: false, code: 'USER_BANNED', message: '账号已被封禁，无法访问平台服务' })
        }
      } catch { /* token 无效交给后续路由处理 */ }
    }
    // 3) 兼容旧前端显式传 userId（无 Bearer 时）
    if (!h.startsWith('Bearer ')) {
      const uid = req.body?.userId || req.query?.userId || req.query?.uploaderId
      if (uid && await isBannedUser(String(uid))) {
        return res.status(403).json({ success: false, code: 'USER_BANNED', message: '账号已被封禁，无法访问平台服务' })
      }
    }
  } catch (e) {
    console.error('[admin-risk] banGuard:', e.message)
  }
  return next()
}
