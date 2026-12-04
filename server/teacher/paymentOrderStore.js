/**
 * 支付订单存储层 —— 纯本地 PostgreSQL（合规红线版）
 *
 * ⚠️ 本模块不引入、不读取、不调用任何 Supabase 客户端。
 *    - 订单一律落本地 PG 的 payment_orders 表；
 *    - 已删除旧的「内存虚拟订单」降级分支：那会让未验签回调也能把订单标记为 paid。
 *    - 数据库不可用时直接抛错（fail-close），绝不返回可供回调使用的假订单号。
 *
 * 状态机：pending → paid / cancelled / failed
 * 幂等：markOrderPaid 用行锁 + WHERE status='pending' 保证并发回调只有一个生效。
 * 注意：本模块只负责订单状态；积分/会员到账统一由 walletStore.rechargeByPaidOrder
 *       在验签成功后完成，避免两处各自入账。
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

let ready = null
export function ensurePaymentTables() {
  if (!ready) {
    ready = (async () => {
      const exist = await pool.query("SELECT to_regclass('public.payment_orders') AS t")
      if (exist.rows[0]?.t) return
      await pool.query(`
        CREATE TABLE IF NOT EXISTS payment_orders (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id TEXT NOT NULL,
          plan_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'student',
          amount_cents INTEGER NOT NULL DEFAULT 0,
          currency TEXT NOT NULL DEFAULT 'CNY',
          channel TEXT NOT NULL DEFAULT 'wechat',
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'paid', 'cancelled', 'failed')),
          order_no TEXT NOT NULL UNIQUE,
          provider_trade_no TEXT,
          paid_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created
          ON payment_orders (user_id, created_at DESC)
      `)
    })().catch((e) => { ready = null; throw e })
  }
  return ready
}

/** 生成业务订单号：时间 + 随机串 */
export function generateOrderNo() {
  const ts = Date.now().toString(36).toUpperCase()
  const rnd = Math.random().toString(36).slice(2, 8).toUpperCase()
  return `PO-${ts}-${rnd}`
}

/** 创建待支付订单（只落库，绝不入账） */
export async function createOrder({ userId, planId, role, amountCents, channel = 'wechat' }) {
  if (!userId || !planId) throw new Error('创建订单缺少 userId 或 planId')
  await ensurePaymentTables()
  const orderNo = generateOrderNo()
  const res = await pool.query(
    `INSERT INTO payment_orders (user_id, plan_id, role, amount_cents, channel, status, order_no)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6) RETURNING *`,
    [
      String(userId), String(planId), String(role || 'student'),
      Math.max(0, Math.round(Number(amountCents) || 0)),
      channel === 'alipay' ? 'alipay' : 'wechat',
      orderNo,
    ],
  )
  return res.rows[0]
}

/** 查询订单（按 order_no） */
export async function getOrder(orderNo) {
  if (!orderNo) return null
  await ensurePaymentTables()
  const res = await pool.query('SELECT * FROM payment_orders WHERE order_no = $1 LIMIT 1', [String(orderNo)])
  return res.rows[0] ?? null
}

/**
 * 标记订单已支付（幂等：仅 pending → paid）。
 * 调用方必须先完成支付网关验签；本函数不做验签，也不做任何积分/会员入账。
 */
export async function markOrderPaid(orderNo, providerTradeNo = '') {
  if (!orderNo) return { ok: false, reason: '缺少订单号' }
  await ensurePaymentTables()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const lock = await client.query(
      'SELECT status FROM payment_orders WHERE order_no = $1 FOR UPDATE',
      [String(orderNo)],
    )
    if (!lock.rows.length) {
      await client.query('ROLLBACK')
      return { ok: false, reason: '订单不存在' }
    }
    const status = String(lock.rows[0].status)
    if (status === 'paid') {
      await client.query('COMMIT')
      return { ok: true, reason: '订单已支付（幂等跳过）' }
    }
    if (status !== 'pending') {
      await client.query('ROLLBACK')
      return { ok: false, reason: `订单状态不可支付：${status}` }
    }
    const upd = await client.query(
      `UPDATE payment_orders
          SET status = 'paid', provider_trade_no = $2, paid_at = NOW(), updated_at = NOW()
        WHERE order_no = $1 AND status = 'pending' RETURNING *`,
      [String(orderNo), providerTradeNo || null],
    )
    await client.query('COMMIT')
    return { ok: true, order: upd.rows[0] }
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  } finally {
    client.release()
  }
}

/** 取消订单（仅 pending → cancelled） */
export async function cancelOrder(orderNo) {
  if (!orderNo) return { ok: false, reason: '缺少订单号' }
  await ensurePaymentTables()
  const res = await pool.query(
    `UPDATE payment_orders SET status = 'cancelled', updated_at = NOW()
      WHERE order_no = $1 AND status = 'pending' RETURNING *`,
    [String(orderNo)],
  )
  return res.rows.length ? { ok: true, order: res.rows[0] } : { ok: false, reason: '订单不存在或状态不可取消' }
}
