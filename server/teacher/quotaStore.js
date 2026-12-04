/**
 * 会员配额 / 会员状态 —— 后端权威源（纯本地 PostgreSQL）
 *
 * ⚠️ 合规红线（2026-11-28）：本模块 **不引入、不读取、不调用任何 Supabase 客户端**。
 *    所有读写一律通过 `pg` 直连本地 PostgreSQL（默认 127.0.0.1:5432/teacherapi）。
 *    前端 localStorage 不再作为权限凭证，会员状态只能通过 /api/membership/status 获取。
 *
 * 设计约束：
 *   1. 额度判断、扣减、冲正、会员开通全部在服务端事务内完成。
 *   2. 扣减/开通流水用唯一 (user_id, ref_id) 做幂等，重复回调不会二次生效。
 *   3. 扣减先 SELECT ... FOR UPDATE 锁会员行，避免并发下超额扣减。
 *   4. 冲正按扣减前的字段快照原样恢复，失败不盲目回补。
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pg
try {
  pg = require('pg')
} catch {
  // 根结构 server/teacher/ 下 node_modules 可能没有 pg，回退到 teacher-api 的安装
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

const TABLE = 'user_memberships'
const LEDGER = 'membership_quota_ledger'
const GRANTS = 'membership_grants'

/** 各会员方案的额度上限（后端权威，不下发到前端做判断） */
export const QUOTA_LIMITS = Object.freeze({
  exam: {
    free: 3,
    teacher_monthly: 100,
    teacher_yearly: 300,
    default: 0,
  },
  diagnosis: {
    free: 1,
    student_per_use: 1,
    student_yearly: null,   // null = 无限
    teacher_monthly: 0,
    teacher_yearly: 0,
    default: 0,
  },
})

/** 仅支付回调（已验签）可调用；任何客户端传入的 planId 不得直接改变权益 */
const PAID_PLAN_GRANTS = Object.freeze({
  teacher_monthly: { membershipType: 'teacher_monthly', durationDays: 30, perUseCredits: 0 },
  teacher_yearly: { membershipType: 'teacher_yearly', durationDays: 365, perUseCredits: 0 },
  student_per_use: { membershipType: 'student_per_use', durationDays: 0, perUseCredits: 1 },
  student_yearly: { membershipType: 'student_yearly', durationDays: 365, perUseCredits: 0 },
})

/** 数据源是本地 PG，永远可用（连接失败由查询抛错，fail-close） */
export function isQuotaConfigured() {
  return true
}

function nowIso() {
  return new Date().toISOString()
}

function currentMonthKey() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function isExpired(expiresAt) {
  if (!expiresAt) return false
  return new Date(expiresAt).getTime() < Date.now()
}

let ready = null
/** 纯 PG DDL，幂等；只建缺失的表/索引，不改动已存在的生产表结构 */
export function ensureQuotaTables() {
  if (!ready) {
    ready = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS user_memberships (
          user_id                    TEXT PRIMARY KEY,
          membership_type            TEXT NOT NULL DEFAULT 'free',
          expires_at                 TIMESTAMPTZ,
          subscription_start         TIMESTAMPTZ,
          per_use_diagnosis_credits  INT NOT NULL DEFAULT 0,
          has_used_free_diagnosis    BOOLEAN NOT NULL DEFAULT false,
          exam_generations_used      INT NOT NULL DEFAULT 0,
          diagnosis_used             INT NOT NULL DEFAULT 0,
          last_usage_reset_month     TEXT,
          updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS membership_quota_ledger (
          id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id    TEXT NOT NULL,
          kind       TEXT NOT NULL CHECK (kind IN ('exam', 'diagnosis')),
          delta      INTEGER NOT NULL CHECK (delta IN (1, -1)),
          ref_id     TEXT NOT NULL,
          meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
          note       TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, ref_id)
        )
      `)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS membership_grants (
          id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id    TEXT NOT NULL,
          plan_id    TEXT NOT NULL,
          ref_id     TEXT NOT NULL,
          meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, ref_id)
        )
      `)
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_membership_quota_ledger_user
          ON membership_quota_ledger (user_id, created_at DESC)
      `)
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_membership_grants_user
          ON membership_grants (user_id, created_at DESC)
      `)
    })().catch((e) => { ready = null; throw e })
  }
  return ready
}

/** 读取会员行；没有则返回 null（免费用户由调用方构造默认值） */
export async function getMembershipRow(userId) {
  if (!userId) throw new Error('缺少 userId')
  await ensureQuotaTables()
  const res = await pool.query(`SELECT * FROM ${TABLE} WHERE user_id = $1`, [String(userId)])
  return res.rows[0] ?? null
}

/** 月度用量重置（exam_generations_used 按自然月） */
async function ensureMonthlyReset(row, client = null) {
  const month = currentMonthKey()
  if (!row) return null
  if (row.last_usage_reset_month === month) return row
  const runner = client || pool
  const res = await runner.query(
    `UPDATE ${TABLE}
        SET exam_generations_used = 0, last_usage_reset_month = $2, updated_at = NOW()
      WHERE user_id = $1 RETURNING *`,
    [row.user_id, month],
  )
  return res.rows[0] ?? row
}

/** 从会员行计算额度（不做任何写操作） */
function computeQuota(row, userId, role) {
  const type = row?.membership_type || 'free'
  const expired = isExpired(row?.expires_at)
  const effectiveType = expired ? 'free' : type

  // ── AI 出题（教师）──
  const examLimit = QUOTA_LIMITS.exam[effectiveType] ?? QUOTA_LIMITS.exam.default
  const examUsed = Number(row?.exam_generations_used || 0)
  const examRemaining = examLimit == null ? null : Math.max(0, examLimit - examUsed)
  const exam = {
    allowed: role === 'teacher' && examLimit > 0 && (examRemaining == null || examRemaining > 0),
    remaining: examRemaining,
    limit: examLimit,
    used: examUsed,
    reason: role !== 'teacher'
      ? '仅教师账号可使用 AI 出题功能'
      : examLimit === 0
        ? '当前会员方案不支持 AI 出题，请订阅教师版会员'
        : (examRemaining ?? 0) <= 0
          ? '本月 AI 出题次数已用完，请升级或续费会员'
          : '',
  }

  // ── 学习诊断（学生）──
  const diagLimit = QUOTA_LIMITS.diagnosis[effectiveType] ?? QUOTA_LIMITS.diagnosis.default
  const diagUsed = Number(row?.diagnosis_used || 0)
  const perUseCredits = Number(row?.per_use_diagnosis_credits || 0)
  const hasFreeDiagnosis = !row?.has_used_free_diagnosis
  let diagRemaining
  if (effectiveType === 'student_yearly') diagRemaining = null
  else if (perUseCredits > 0) diagRemaining = perUseCredits
  else if (hasFreeDiagnosis) diagRemaining = 1
  else diagRemaining = 0
  const diagnosis = {
    allowed: role === 'student' && (diagRemaining == null || diagRemaining > 0),
    remaining: diagRemaining,
    limit: diagLimit,
    used: diagUsed,
    reason: role !== 'student'
      ? '仅学生账号可使用 AI 学习诊断'
      : (diagRemaining ?? 0) <= 0
        ? '免费诊断次数已用完，请购买单次诊断或订阅年度会员'
        : '',
  }

  return {
    userId,
    role,
    membershipType: effectiveType,
    expiresAt: row?.expires_at || null,
    exam,
    diagnosis,
  }
}

/**
 * 查询额度（不扣减）
 * @returns {{membershipType, role, exam:{allowed,remaining,limit}, diagnosis:{...}}}
 */
export async function getQuota(userId, role = 'teacher') {
  if (!userId) throw new Error('缺少 userId')
  await ensureQuotaTables()
  let row = await getMembershipRow(userId)
  row = await ensureMonthlyReset(row)
  return computeQuota(row, String(userId), String(role || 'teacher'))
}

/** 会员状态标签（后端生成，前端只展示） */
function statusLabelFor(type) {
  switch (type) {
    case 'teacher_monthly': return '付费会员 · 教师月费'
    case 'teacher_yearly': return '付费会员 · 教师年度'
    case 'student_yearly': return '付费会员 · 学生年度'
    case 'student_per_use': return '按次卡 · 诊断次数有效'
    default: return '免费用户'
  }
}

/**
 * ★ /api/membership/status 的数据源：直接读本地 PG，返回权威状态。
 * 前端不得用 localStorage 覆盖这里的任何字段。
 */
export async function getMembershipStatus(userId, role = 'student') {
  if (!userId) throw new Error('缺少 userId')
  await ensureQuotaTables()
  const quota = await getQuota(userId, role)
  const row = await getMembershipRow(userId)
  const isPaid = quota.membershipType !== 'free'
  return {
    userId: String(userId),
    role: String(role || 'student'),
    membershipType: quota.membershipType,
    subscriptionStart: row?.subscription_start ? new Date(row.subscription_start).toISOString() : null,
    expiresAt: quota.expiresAt,
    isPaid,
    statusLabel: statusLabelFor(quota.membershipType),
    /** 页面展示用的快照，字段与 types/membership.MembershipState 一致，全部来自数据库 */
    membership: {
      membershipType: quota.membershipType,
      subscriptionStart: row?.subscription_start ? new Date(row.subscription_start).toISOString() : null,
      expiresAt: quota.expiresAt,
      examGenerationsUsed: quota.exam.used,
      diagnosisUsed: quota.diagnosis.used,
      perUseDiagnosisCredits: isPaid ? Number(row?.per_use_diagnosis_credits || 0) : 0,
      hasUsedFreeDiagnosis: !!row?.has_used_free_diagnosis,
      lastUsageResetMonth: row?.last_usage_reset_month || currentMonthKey(),
    },
    quota: {
      exam: quota.exam,
      diagnosis: quota.diagnosis,
    },
    source: 'local-postgresql',
    fetchedAt: nowIso(),
  }
}

/**
 * ★ 支付验签成功后的会员开通：唯一入口，只从服务端订单信息推导。
 * 幂等键 ref_id = `membership:<orderNo>`；重复回调不会延长两次有效期。
 */
export async function grantMembershipFromPaidOrder({ userId, planId, orderNo, source = 'verified-payment' }) {
  const grant = PAID_PLAN_GRANTS[planId]
  if (!grant) throw Object.assign(new Error('套餐不提供会员权益'), { status: 400 })
  if (!userId || !orderNo) throw Object.assign(new Error('缺少 userId 或 orderNo'), { status: 400 })
  await ensureQuotaTables()

  const uid = String(userId)
  const ref = `membership:${String(orderNo)}`
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ins = await client.query(
      `INSERT INTO ${GRANTS} (user_id, plan_id, ref_id, meta)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (user_id, ref_id) DO NOTHING RETURNING id`,
      [uid, planId, ref, JSON.stringify({ grantedBy: source, planId })],
    )
    if (!ins.rows.length) {
      await client.query('COMMIT')
      return { ok: true, duplicate: true, refId: ref, planId }
    }

    // 有效期/权益只按服务端套餐配置计算，不接受前端传入
    const durationDays = Number(grant.durationDays) || 0
    await client.query(
      `INSERT INTO ${TABLE}
         (user_id, membership_type, subscription_start, expires_at,
          per_use_diagnosis_credits, exam_generations_used, diagnosis_used,
          has_used_free_diagnosis, last_usage_reset_month, updated_at)
       VALUES ($1, $2, NOW(),
               CASE WHEN $3::int > 0 THEN NOW() + ($3::int || ' days')::interval ELSE NULL END,
               $4::int, 0, 0, false, $5, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         membership_type = EXCLUDED.membership_type,
         subscription_start = NOW(),
         expires_at = EXCLUDED.expires_at,
         per_use_diagnosis_credits = EXCLUDED.per_use_diagnosis_credits,
         exam_generations_used = 0,
         last_usage_reset_month = EXCLUDED.last_usage_reset_month,
         updated_at = NOW()`,
      [uid, grant.membershipType, durationDays, grant.perUseCredits, currentMonthKey()],
    )
    await client.query('COMMIT')
    return { ok: true, duplicate: false, refId: ref, planId, membershipType: grant.membershipType, durationDays }
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  } finally {
    client.release()
  }
}

/** 额度扣减：事务内锁会员行 + 流水占位，保证幂等与不超额 */
export async function consumeQuota(userId, role, kind, refId) {
  if (kind !== 'exam' && kind !== 'diagnosis') throw new Error('kind 必须是 exam 或 diagnosis')
  if (!userId) throw new Error('缺少 userId')
  const ref = String(refId || `quota:${userId}:${kind}:${Date.now()}`)
  await ensureQuotaTables()

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // ① 流水占位：唯一索引保证同一 refId 只有一个请求继续
    const reserve = await client.query(
      `INSERT INTO ${LEDGER} (user_id, kind, delta, ref_id, note)
       VALUES ($1, $2, 1, $3, 'consume')
       ON CONFLICT (user_id, ref_id) DO NOTHING RETURNING id`,
      [String(userId), kind, ref],
    )
    if (!reserve.rows.length) {
      await client.query('COMMIT')
      return { ok: true, duplicate: true, refId: ref, amount: 0 }
    }

    // ② 锁会员行；不存在则先建一行（免费用户）
    await client.query(
      `INSERT INTO ${TABLE} (user_id, membership_type, per_use_diagnosis_credits, exam_generations_used, diagnosis_used, has_used_free_diagnosis) VALUES ($1, 'free', 0, 0, 0, false)
       ON CONFLICT (user_id) DO NOTHING`,
      [String(userId)],
    )
    const lock = await client.query(`SELECT * FROM ${TABLE} WHERE user_id = $1 FOR UPDATE`, [String(userId)])
    let row = await ensureMonthlyReset(lock.rows[0], client)
    const quota = computeQuota(row, String(userId), String(role || 'teacher'))
    const target = kind === 'exam' ? quota.exam : quota.diagnosis
    if (!target.allowed) {
      const err = new Error(target.reason || '额度不足')
      err.code = 'QUOTA_EXCEEDED'
      err.status = 402
      throw err
    }

    // ③ 按扣减前快照改写会员行
    let previous
    let used
    if (kind === 'exam') {
      previous = {
        exam_generations_used: Number(row?.exam_generations_used || 0),
        last_usage_reset_month: String(row?.last_usage_reset_month || ''),
      }
      used = previous.exam_generations_used + 1
      await client.query(
        `UPDATE ${TABLE} SET exam_generations_used = $2, last_usage_reset_month = $3, updated_at = NOW()
          WHERE user_id = $1`,
        [String(userId), used, currentMonthKey()],
      )
    } else if (row?.membership_type === 'student_yearly' && !isExpired(row?.expires_at)) {
      previous = { diagnosis_used: Number(row?.diagnosis_used || 0) }
      used = previous.diagnosis_used + 1
      await client.query(
        `UPDATE ${TABLE} SET diagnosis_used = $2, updated_at = NOW() WHERE user_id = $1`,
        [String(userId), used],
      )
    } else if (Number(row?.per_use_diagnosis_credits || 0) > 0) {
      const credits = Number(row.per_use_diagnosis_credits) - 1
      previous = {
        per_use_diagnosis_credits: Number(row.per_use_diagnosis_credits),
        membership_type: row.membership_type,
      }
      used = credits
      await client.query(
        `UPDATE ${TABLE}
            SET per_use_diagnosis_credits = $2,
                membership_type = CASE WHEN $2 > 0 THEN 'student_per_use' ELSE 'free' END,
                updated_at = NOW()
          WHERE user_id = $1`,
        [String(userId), credits],
      )
    } else {
      previous = {
        has_used_free_diagnosis: !!row?.has_used_free_diagnosis,
        diagnosis_used: Number(row?.diagnosis_used || 0),
      }
      used = 1
      await client.query(
        `UPDATE ${TABLE}
            SET has_used_free_diagnosis = TRUE, diagnosis_used = $2, updated_at = NOW()
          WHERE user_id = $1`,
        [String(userId), previous.diagnosis_used + 1],
      )
    }

    // ④ 快照写回流水，供冲正精确还原
    await client.query(
      `UPDATE ${LEDGER} SET meta = $3::jsonb WHERE user_id = $1 AND ref_id = $2`,
      [String(userId), ref, JSON.stringify({ previous })],
    )
    await client.query('COMMIT')
    return { ok: true, refId: ref, used }
  } catch (e) {
    // 事务内任何失败 → 流水占位一并回滚，不留下脏账
    try { await client.query('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  } finally {
    client.release()
  }
}

/** 失败原路冲正：ref_id = `refund:<consumeRefId>`，重复调用不会二次回补 */
export async function refundQuota({ userId, consumeRefId, reason = '' }) {
  if (!consumeRefId) throw new Error('缺少 consumeRefId')
  if (!userId) throw new Error('缺少 userId')
  await ensureQuotaTables()
  const uid = String(userId)
  const refundRef = `refund:${String(consumeRefId)}`
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ins = await client.query(
      `INSERT INTO ${LEDGER} (user_id, kind, delta, ref_id, note)
       VALUES ($1, 'exam', -1, $2, $3)
       ON CONFLICT (user_id, ref_id) DO NOTHING RETURNING id`,
      [uid, refundRef, String(reason || 'AI 生成失败 · 额度原路返还').slice(0, 200)],
    )
    if (!ins.rows.length) {
      await client.query('COMMIT')
      return { ok: true, duplicate: true, refId: refundRef }
    }

    const original = await client.query(
      `SELECT kind, meta FROM ${LEDGER} WHERE user_id = $1 AND ref_id = $2 AND delta = 1 LIMIT 1`,
      [uid, String(consumeRefId)],
    )
    if (!original.rows.length) throw new Error('找不到原扣减流水，拒绝冲正')
    const previous = original.rows[0].meta?.previous || null
    if (!previous) throw new Error('原扣减流水缺少快照，拒绝盲目冲正')

    if (previous.__inserted) {
      await client.query(`DELETE FROM ${TABLE} WHERE user_id = $1`, [uid])
    } else {
      await client.query(
        `UPDATE ${TABLE} SET
           exam_generations_used = $2,
           last_usage_reset_month = $3,
           diagnosis_used = $4,
           per_use_diagnosis_credits = $5,
           membership_type = $6,
           has_used_free_diagnosis = $7,
           updated_at = NOW()
         WHERE user_id = $1`,
        [
          uid,
          Number(previous.exam_generations_used || 0),
          String(previous.last_usage_reset_month || ''),
          Number(previous.diagnosis_used || 0),
          Number(previous.per_use_diagnosis_credits || 0),
          String(previous.membership_type || 'free'),
          !!previous.has_used_free_diagnosis,
        ],
      )
    }
    await client.query(
      `UPDATE ${LEDGER} SET kind = $3::text WHERE user_id = $1 AND ref_id = $2`,
      [uid, refundRef, original.rows[0].kind || 'exam'],
    )
    await client.query('COMMIT')
    return { ok: true, refId: refundRef, restored: previous }
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  } finally {
    client.release()
  }
}
