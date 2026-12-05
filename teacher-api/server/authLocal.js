// server/authLocal.js —— 本地认证（替代 Supabase Auth）
//
// 提供与 supabase-js auth 语义一致的最小实现：
//   - 手机号 + 密码注册 / 登录
//   - 会话 token（本地签名，可校验）
//   - profiles 表联动
//
// 安全：
//   - 密码用 scrypt 加盐哈希，绝不明文存储
//   - token 用 HMAC-SHA256 签名，密钥来自环境变量
//   - 验证码（OTP）为兼容前端既有流程，暂用固定测试码

import crypto from 'crypto'
import pg from 'pg'
import bcrypt from 'bcryptjs'

const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 5,
})

const TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET || 'huaqiyunshiai_local_auth_secret_2026'
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30 // 30 天
const TEST_OTP = process.env.AUTH_TEST_OTP || '123456'

// ---------------- 密码哈希 ----------------

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, s, 64).toString('hex')
  return { salt: s, hash }
}

function verifyPassword(password, salt, expected) {
  try {
    // 正式客户账号使用 bcrypt（$2a/$2b/$2y）；历史账号继续 scrypt 兼容
    if (typeof expected === 'string' && /^\$2[aby]\$/.test(expected)) {
      return bcrypt.compareSync(String(password), expected)
    }
    const actual = crypto.scryptSync(password, salt, 64).toString('hex')
    return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
  } catch {
    return false
  }
}

// ---------------- Token ----------------

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts
  const expect = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url')
  if (sig.length !== expect.length) return null
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'))
    if (payload.exp && Date.now() > payload.exp) return null
    return payload
  } catch {
    return null
  }
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('86') && digits.length === 13) return '+' + digits
  if (digits.length === 11) return '+86' + digits
  return phone
}

// ---------------- 数据表 ----------------

export async function ensureAuthTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auth_accounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      phone text UNIQUE,
      email text UNIQUE,
      password_hash text NOT NULL,
      password_salt text NOT NULL,
      role text NOT NULL DEFAULT 'teacher',
      confirmed boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token text PRIMARY KEY,
      user_id uuid NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_auth_sessions_exp ON auth_sessions(expires_at)`)
}

// ---------------- API ----------------

/** 风控：被封禁的手机号/邮箱禁止注册（含改密重进）与登录 */
async function assertNotBanned(phone, email) {
  try {
    const { isBannedIdentifier } = await import('./teacher/adminRiskStore.js')
    if (await isBannedIdentifier(phone || email)) {
      throw Object.assign(new Error('账号已被封禁，禁止登录'), { status: 403 })
    }
  } catch (e) {
    if (e?.status === 403) throw e
    // 风控模块不可用时不影响主认证链路（全局中间件仍会拦截）
  }
}

/** 注册（手机号 + 密码） */
export async function register({ phone, password, role = 'teacher', email }) {
  const p = normalizePhone(phone)
  const mail = email ? String(email).trim().toLowerCase() : null
  if (!p && !mail) throw new Error('请输入手机号或邮箱')
  if (!password || password.length < 6) throw new Error('密码至少需要 6 位')
  await assertNotBanned(p, mail)

  const { salt, hash } = hashPassword(password)

  // 已有账号？
  const exist = await pool.query(
    'SELECT id, phone, email, role, confirmed FROM auth_accounts WHERE ($1::text IS NOT NULL AND phone = $1) OR ($2::text IS NOT NULL AND email = $2)',
    [p || null, mail]
  )
  if (exist.rows.length) {
    const row = exist.rows[0]
    // 已有账号但密码不同 → 视为更新密码
    const upd = await pool.query(
      'UPDATE auth_accounts SET password_hash=$1, password_salt=$2, updated_at=now() WHERE id=$3 RETURNING id, phone, email, role, confirmed',
      [hash, salt, row.id]
    )
    const u = upd.rows[0]
    await upsertProfile(u)
    return { user: u, token: await createSession(u.id), isNew: false }
  }

  const ins = await pool.query(
    `INSERT INTO auth_accounts (phone, email, password_hash, password_salt, role, confirmed)
     VALUES ($1, $2, $3, $4, $5, true)
     RETURNING id, phone, email, role, confirmed`,
    [p || null, mail, hash, salt, role]
  )
  const u = ins.rows[0]
  await upsertProfile(u)
  // 商业闭环：首次注册赠送体验积分（钱包失败不阻断注册）
  let welcomeBonus = 0
  try {
    const { creditCredits, SIGNUP_BONUS } = await import('./teacher/walletStore.js')
    const grant = await creditCredits({
      userId: u.id,
      amount: SIGNUP_BONUS,
      action: 'signup_bonus',
      refId: `signup:${u.id}`,
      note: '新用户注册赠送体验积分',
    })
    if (grant.ok) welcomeBonus = grant.amount || SIGNUP_BONUS
  } catch (e) {
    console.warn('[authLocal] 注册赠送积分失败:', e.message)
  }
  return { user: u, token: await createSession(u.id), isNew: true, welcomeBonus }
}

/** 登录（手机号/邮箱 + 密码） */
export async function login({ phone, email, password }) {
  const p = normalizePhone(phone)
  const id = p || email
  if (!id || !password) throw new Error('请输入账号和密码')
  await assertNotBanned(p, email)

  const mail = email ? String(email).trim().toLowerCase() : null
  const res = await pool.query(
    'SELECT id, phone, email, role, confirmed, password_hash, password_salt FROM auth_accounts WHERE ($1::text IS NOT NULL AND phone = $1) OR ($2::text IS NOT NULL AND email = $2)',
    [p || null, mail || (p ? null : id)]
  )
  if (!res.rows.length) throw new Error('账号不存在，请先注册')
  const row = res.rows[0]
  if (!verifyPassword(password, row.password_salt, row.password_hash)) {
    throw new Error('密码错误')
  }
  const user = { id: row.id, phone: row.phone, email: row.email, role: row.role, confirmed: row.confirmed }
  await upsertProfile(user)
  return { user, token: await createSession(user.id) }
}

/** 校验 OTP（前端流程兼容） */
export function verifyOtp(code) {
  return String(code || '').trim() === TEST_OTP
}

export function getTestOtp() {
  return TEST_OTP
}

/** 创建会话 */
export async function createSession(userId) {
  const token = signToken({
    uid: userId,
    iat: Date.now(),
    exp: Date.now() + TOKEN_TTL_MS,
  })
  await pool.query(
    'INSERT INTO auth_sessions (token, user_id, expires_at) VALUES ($1,$2,$3) ON CONFLICT (token) DO NOTHING',
    [token, userId, new Date(Date.now() + TOKEN_TTL_MS)]
  )
  return token
}

/** 校验会话 */
export async function resolveSession(token) {
  const payload = verifyToken(token)
  if (!payload) return null
  const res = await pool.query(
    `SELECT a.id, a.phone, a.email, a.role, a.confirmed, p.is_banned
       FROM auth_accounts a
       LEFT JOIN profiles p ON p.id::text = a.id::text
      WHERE a.id = $1`,
    [payload.uid]
  )
  if (!res.rows.length) return null
  await upsertProfile(res.rows[0])
  return { user: res.rows[0], token }
}

/** 注销 */
export async function signOut(token) {
  if (!token) return true
  await pool.query('DELETE FROM auth_sessions WHERE token = $1', [token])
  return true
}

/** 同步 profiles 表（前端 fetchProfile 依赖） */
async function upsertProfile(user) {
  try {
    await pool.query(
      `INSERT INTO profiles (id, phone, role, created_at, updated_at)
       VALUES ($1, $2, $3, now(), now())
       ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone, role = EXCLUDED.role, updated_at = now()`,
      [user.id, user.phone || user.email || '', user.role || 'teacher']
    )
  } catch (e) {
    console.warn('[authLocal] profiles 同步失败:', e.message)
  }
}

/** 注册引导：把学校/学科/年级/昵称落到 profiles（字段白名单，防注入） */
export async function updateProfileExtras(userId, extras = {}) {
  if (!userId) throw new Error('缺少 userId')
  const allowed = ['school', 'subject', 'grade', 'display_name']
  const sets = []
  const vals = []
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(extras, key)) {
      vals.push(String(extras[key] ?? '').trim().slice(0, 120))
      sets.push(`${key} = $${vals.length}`)
    }
  }
  if (!sets.length) return true
  vals.push(String(userId))
  await pool.query(
    `UPDATE profiles SET ${sets.join(', ')}, updated_at = now() WHERE id = $${vals.length}`,
    vals
  )
  return true
}

/** 批量导入历史用户（迁移用） */
export async function importAccount({ id, phone, email, password, role }) {
  const { salt, hash } = hashPassword(password)
  const res = await pool.query(
    `INSERT INTO auth_accounts (id, phone, email, password_hash, password_salt, role, confirmed)
     VALUES ($1,$2,$3,$4,$5,$6,true)
     ON CONFLICT (id) DO UPDATE
       SET phone = EXCLUDED.phone, email = EXCLUDED.email, role = EXCLUDED.role, updated_at = now()
     RETURNING id, phone, email, role, confirmed`,
    [id, phone || null, email || null, hash, salt, role || 'teacher']
  )
  const u = res.rows[0]
  await upsertProfile(u)
  return u
}

export default {
  ensureAuthTables, register, login, verifyOtp, getTestOtp,
  createSession, resolveSession, signOut, importAccount, updateProfileExtras,
}
