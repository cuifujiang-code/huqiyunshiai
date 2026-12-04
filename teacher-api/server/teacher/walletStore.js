/**
 * Freemium 积分钱包存储层
 *
 * 设计原则（与 authLocal.js 一致，直接走本地 PG，不经过 supabaseLocal 兼容层）：
 *   1. 余额永不为负：扣费用条件 UPDATE ... WHERE balance >= cost，数据库层面原子保证
 *   2. 幂等：ref_id 非空时靠唯一索引去重，重复点击/回调重试不会重复扣费或加积分
 *   3. 【2026-11-27 安全加固】并发正确性：所有余额变更在事务内先 SELECT ... FOR UPDATE
 *      锁住钱包行，幂等检查与写入同处一个事务；唯一索引作第二道防线。
 *   4. 【2026-11-27 安全加固】退款：refundByConsumeRef() 按原扣费流水原路返还，
 *      refId 前缀 refund: 保证同一笔扣费最多退一次。
 *   5. 【2026-11-27 安全加固】充值入账必须携带 verified=true（仅支付回调验签后可置位），
 *      前端 recharge 接口不得再直接入账。
 *   6. 双目录可移植：server/teacher/ 与 teacher-api/server/teacher/ 同一份代码
 *   7. 运行时自愈：ensureWalletTables() 用 CREATE TABLE IF NOT EXISTS，
 *      即使迁移未执行也能建表（线上仍应显式执行 039 迁移）
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pg
try {
  pg = require('pg')
} catch {
  // 根结构 server/teacher/ 下 node_modules 没有 pg，回退到 teacher-api 的安装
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

/** 新用户注册赠送 */
export const SIGNUP_BONUS = Number(process.env.SIGNUP_BONUS_CREDITS || 100)

/** 高算力动作定价（积分）。后续可挪到后台配置表。 */
export const ACTION_COSTS = Object.freeze({
  paper_deep_analysis: 10,      // 试卷深度分析（含主脑复核）
  book_smart_generate: 20,      // 教辅书手稿一键生成解析
  exam_build_docx: 5,           // 智能组卷 + 下载 Word
  paper_download_single: 1,     // 题库真题单份下载
  paper_download_bundle: 10,    // 题库真题整套下载
  paper_tool_analysis: 5,       // 试卷工具箱 · 逐题答案与解析
  paper_tool_animation: 15,     // 试卷工具箱 · AI 动画讲解包
  paper_custom_export: 5,       // 试卷详情 · 按参数定制重生成（每份必扣，不走月卡免费）
})

export const ACTION_LABELS = Object.freeze({
  signup_bonus: '新用户注册赠送',
  recharge: '积分充值',
  paper_deep_analysis: '试卷深度分析（含主脑复核）',
  book_smart_generate: '教辅书手稿生成解析',
  exam_build_docx: '智能组卷 + Word 下载',
  paper_download_single: '真题单份下载',
  paper_download_bundle: '真题整套下载',
  paper_tool_analysis: '试卷工具箱 · 逐题解析',
  paper_tool_animation: '试卷工具箱 · AI 动画讲解',
  paper_custom_export: '试卷定制导出（答案/解析/二维码）',
  free_exam: '月卡权益 · 基础组卷免费',
  study_reward: '学情奖励 · 完成试卷深度分析',
  resource_refund: '资源驳回退款 · 积分全额返还',
  generation_refund: '生成失败退款 · 积分原路返还',
})

/** 充值套餐（价格单位：分）。写死在代码里，后续可后台改。 */
export const RECHARGE_PLANS = Object.freeze({
  experience: {
    id: 'experience', name: '体验包', priceCents: 990, credits: 100,
    desc: '适合家长单次深度诊断', perks: ['100 积分', '约 10 次试卷深度分析', '有效期 12 个月'],
  },
  teacher_monthly: {
    id: 'teacher_monthly', name: '教师月卡', priceCents: 4900, credits: 800,
    desc: '适合高频备课的个体老师', perks: ['每月 800 积分', '基础组卷无限免费', '会员标识 + 全部权益'],
    unlimitedExam: true, durationDays: 30, membershipType: 'teacher_monthly',
  },
  teacher_yearly: {
    id: 'teacher_yearly', name: '教师年卡', priceCents: 39900, credits: 0,
    desc: '全年 AI 出题与备课权益', perks: ['全年有效', 'AI 出题每月 300 次', '会员标识 + 全部权益'],
    durationDays: 365, membershipType: 'teacher_yearly',
  },
  student_per_use: {
    id: 'student_per_use', name: '学生单次诊断', priceCents: 990, credits: 0,
    desc: '一份完整 AI 学习诊断报告', perks: ['单次 AI 诊断', '薄弱知识点分析'],
    perUseDiagnosisCredits: 1, membershipType: 'student_per_use',
  },
  student_yearly: {
    id: 'student_yearly', name: '学生年卡', priceCents: 19800, credits: 0,
    desc: '全年无限次 AI 诊断', perks: ['全年无限诊断', '诊断报告存档'],
    durationDays: 365, membershipType: 'student_yearly',
  },
  institution: {
    id: 'institution', name: '机构 / 学校版', contactOnly: true, priceCents: 0, credits: 0,
    desc: '私有化部署 · 定制教研知识库', perks: ['专属账号体系', '私有化部署', '定制题库与画像'],
  },
})

let ready = null
export function ensureWalletTables() {
  if (!ready) {
    ready = (async () => {
      // 线上表由 039 迁移以 postgres 属主创建；teacherapi 角色无建索引权限。
      // 表已存在时直接跳过 DDL，避免 "must be owner of table" 错误。
      const exist = await pool.query(
        "SELECT to_regclass('public.user_wallets') AS w, to_regclass('public.quota_transactions') AS q"
      )
      if (exist.rows[0]?.w && exist.rows[0]?.q) return
      await pool.query(`
        CREATE TABLE IF NOT EXISTS user_wallets (
          user_id TEXT PRIMARY KEY,
          balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
          total_earned INTEGER NOT NULL DEFAULT 0,
          total_spent INTEGER NOT NULL DEFAULT 0,
          membership_tier TEXT NOT NULL DEFAULT 'free',
          membership_expires_at TIMESTAMPTZ,
          signup_bonus_granted BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS quota_transactions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id TEXT NOT NULL,
          action TEXT NOT NULL,
          amount INTEGER NOT NULL,
          balance_after INTEGER NOT NULL,
          ref_id TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_quota_tx_ref
          ON quota_transactions (user_id, ref_id) WHERE ref_id <> ''
      `)
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_quota_tx_user_time
          ON quota_transactions (user_id, created_at DESC)
      `)
    })().catch((e) => { ready = null; throw e })
  }
  return ready
}

function rowToWallet(r) {
  if (!r) return null
  return {
    userId: r.user_id,
    balance: Number(r.balance),
    totalEarned: Number(r.total_earned),
    totalSpent: Number(r.total_spent),
    membershipTier: r.membership_tier || 'free',
    membershipExpiresAt: r.membership_expires_at || null,
    signupBonusGranted: !!r.signup_bonus_granted,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/** 取钱包；不存在则按 user_id  lazily 建一条空钱包 */
export async function getWallet(userId) {
  if (!userId) throw new Error('缺少 userId')
  await ensureWalletTables()
  const id = String(userId)
  let res = await pool.query('SELECT * FROM user_wallets WHERE user_id = $1', [id])
  if (!res.rows.length) {
    res = await pool.query(
      `INSERT INTO user_wallets (user_id, balance) VALUES ($1, 0)
       ON CONFLICT (user_id) DO NOTHING RETURNING *`,
      [id]
    )
    if (!res.rows.length) {
      res = await pool.query('SELECT * FROM user_wallets WHERE user_id = $1', [id])
    }
  }
  const wallet = rowToWallet(res.rows[0])
  // ★ 会员状态以权威表 user_memberships 为准（quotaStore 写入），避免 user_wallets 独立列不同步
  try {
    const m = await pool.query(
      'SELECT membership_type, expires_at FROM user_memberships WHERE user_id = $1',
      [id]
    )
    if (m.rows.length) {
      wallet.membershipTier = m.rows[0].membership_type || 'free'
      wallet.membershipExpiresAt = m.rows[0].expires_at || null
    }
  } catch { /* 权威表不可用时保留钱包表原值 */ }
  return wallet
}

export async function getBalance(userId) {
  const w = await getWallet(userId)
  return w.balance
}

/** 是否享有「基础组卷免费」权益 */
export function hasFreeExam(wallet) {
  if (!wallet || wallet.membershipTier !== 'teacher_monthly') return false
  if (!wallet.membershipExpiresAt) return true
  return new Date(wallet.membershipExpiresAt).getTime() > Date.now()
}

/**
 * 加积分（注册赠送 / 充值）。幂等由 ref_id 唯一索引保证。
 * @returns {{ok:boolean, duplicate?:boolean, balance:number, amount:number}}
 */
export async function creditCredits({ userId, amount, action = 'recharge', refId = '', note = '' }) {
  const points = Math.trunc(Number(amount) || 0)
  if (points <= 0) throw new Error('加积分数量必须为正数')
  await ensureWalletTables()
  const id = String(userId)
  const ref = String(refId || '')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // ★ 行级锁：先确保钱包行存在，再锁定，串行化同一用户的并发余额变更。
    //   INSERT ... ON CONFLICT DO NOTHING 在并发下保证行存在；随后 FOR UPDATE 拿到排他锁。
    await client.query(
      `INSERT INTO user_wallets (user_id, balance) VALUES ($1, 0)
       ON CONFLICT (user_id) DO NOTHING`,
      [id]
    )
    await client.query('SELECT balance FROM user_wallets WHERE user_id = $1 FOR UPDATE', [id])

    // ★ 幂等检查移入事务内（锁后），与写入同一事务，消除"检查在事务外"的竞态窗口。
    if (ref) {
      const dup = await client.query(
        'SELECT balance_after FROM quota_transactions WHERE user_id = $1 AND ref_id = $2 LIMIT 1',
        [id, ref]
      )
      if (dup.rows.length) {
        await client.query('COMMIT')
        return { ok: true, duplicate: true, balance: Number(dup.rows[0].balance_after), amount: 0 }
      }
    }

    const upd = await client.query(
      `UPDATE user_wallets
          SET balance = balance + $2,
              total_earned = total_earned + $2,
              updated_at = now()
        WHERE user_id = $1
        RETURNING balance`,
      [id, points]
    )
    const balance = Number(upd.rows[0].balance)
    const ins = await client.query(
      `INSERT INTO quota_transactions (user_id, action, amount, balance_after, ref_id, note)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, ref_id) WHERE ref_id <> '' DO NOTHING
       RETURNING id`,
      [id, action, points, balance, ref, note || ACTION_LABELS[action] || action]
    )
    // 唯一索引第二道防线：若并发下已被写入（理论上被 FOR UPDATE 串行化后不会发生），回滚本次
    if (ref && !ins.rows.length) {
      await client.query('ROLLBACK')
      const dup = await pool.query(
        'SELECT balance_after FROM quota_transactions WHERE user_id = $1 AND ref_id = $2 LIMIT 1',
        [id, ref]
      )
      return { ok: true, duplicate: true, balance: Number(dup.rows[0]?.balance_after ?? balance), amount: 0 }
    }
    await client.query('COMMIT')
    return { ok: true, balance, amount: points }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

/**
 * 扣积分。余额不足返回 {ok:false, code:'INSUFFICIENT_CREDITS'}，不写流水。
 * 月卡用户的 exam_build_docx 记为 0 额流水（透明展示「月卡权益」）。
 * @returns {{ok:boolean, code?:string, balance:number, amount:number, free?:boolean, duplicate?:boolean}}
 */
export async function consumeCredits({ userId, action, refId = '', note = '' }) {
  const cost = ACTION_COSTS[action]
  if (cost === undefined) throw new Error('未知的扣费动作: ' + action)
  await ensureWalletTables()
  const id = String(userId)
  const ref = String(refId || '')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // ★ 行级锁：确保钱包行存在后锁定，串行化同一用户的扣费/加积分
    await client.query(
      `INSERT INTO user_wallets (user_id, balance) VALUES ($1, 0)
       ON CONFLICT (user_id) DO NOTHING`,
      [id]
    )
    const lockRes = await client.query(
      'SELECT balance, membership_tier, membership_expires_at FROM user_wallets WHERE user_id = $1 FOR UPDATE',
      [id]
    )
    const lockedWallet = rowToWallet(lockRes.rows[0])

    // ★ 幂等检查在锁内，与写入同一事务
    if (ref) {
      const dup = await client.query(
        'SELECT amount, balance_after FROM quota_transactions WHERE user_id = $1 AND ref_id = $2 LIMIT 1',
        [id, ref]
      )
      if (dup.rows.length) {
        await client.query('COMMIT')
        return {
          ok: true, duplicate: true, refId: ref,
          amount: Number(dup.rows[0].amount), balance: Number(dup.rows[0].balance_after),
        }
      }
    }

    // 月卡：基础组卷免费（仍记一条 0 额流水，用户能看到权益生效）
    if (action === 'exam_build_docx' && hasFreeExam(lockedWallet)) {
      const freeRef = ref || `free:${id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
      await client.query(
        `INSERT INTO quota_transactions (user_id, action, amount, balance_after, ref_id, note)
         VALUES ($1, 'free_exam', 0, $2, $3, $4)
         ON CONFLICT (user_id, ref_id) WHERE ref_id <> '' DO NOTHING`,
        [id, lockedWallet.balance, freeRef, '月卡权益 · 基础组卷免费']
      )
      await client.query('COMMIT')
      return { ok: true, free: true, refId: freeRef, amount: 0, balance: lockedWallet.balance }
    }

    const upd = await client.query(
      `UPDATE user_wallets
          SET balance = balance - $2,
              total_spent = total_spent + $2,
              updated_at = now()
        WHERE user_id = $1 AND balance >= $2
        RETURNING balance`,
      [id, cost]
    )
    if (!upd.rows.length) {
      await client.query('ROLLBACK')
      return { ok: false, code: 'INSUFFICIENT_CREDITS', balance: lockedWallet.balance, amount: cost }
    }
    const balance = Number(upd.rows[0].balance)
    const ins = await client.query(
      `INSERT INTO quota_transactions (user_id, action, amount, balance_after, ref_id, note)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, ref_id) WHERE ref_id <> '' DO NOTHING
       RETURNING id`,
      [id, action, -cost, balance, ref, note || ACTION_LABELS[action] || action]
    )
    if (ref && !ins.rows.length) {
      await client.query('ROLLBACK')
      const dup = await pool.query(
        'SELECT amount, balance_after FROM quota_transactions WHERE user_id = $1 AND ref_id = $2 LIMIT 1',
        [id, ref]
      )
      return {
        ok: true, duplicate: true, refId: ref,
        amount: Number(dup.rows[0]?.amount ?? -cost), balance: Number(dup.rows[0]?.balance_after ?? balance),
      }
    }
    await client.query('COMMIT')
    return { ok: true, refId: ref, balance, amount: cost }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

/**
 * ★ 创建充值订单（pending）。仅创建订单，绝不加积分。
 * 金额以服务端 RECHARGE_PLANS 定价为准，禁止信任前端传入金额。
 * 真正的入账只能由支付回调在验签成功后调用 rechargeByPaidOrder 完成。
 */
export async function createRechargeOrder({ userId, planId, role = 'student', channel = 'wechat' }) {
  const plan = RECHARGE_PLANS[planId]
  if (!plan || plan.contactOnly) throw Object.assign(new Error('该套餐暂不开放在线支付'), { status: 400 })
  await ensureWalletTables()
  const orderNo = `HQ${Date.now()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`
  await pool.query(
    `INSERT INTO payment_orders (user_id, plan_id, role, amount_cents, channel, status, order_no)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6)`,
    [String(userId), planId, String(role || 'student'), plan.priceCents, channel === 'alipay' ? 'alipay' : 'wechat', orderNo]
  )
  return {
    orderNo,
    plan: { id: plan.id, name: plan.name, priceCents: plan.priceCents, credits: plan.credits },
    // 真实收银台拉起参数由 paymentGateway 生成；未配置网关时前端会收到明确提示
    payRequired: true,
  }
}

/**
 * ★ 订单到账副作用：积分 + 会员权益，全部幂等。
 * 即使订单已被标记为 paid，重复回调也会执行本函数做补偿（不会重复加积分/续期）。
 */
async function fulfillPaidOrder({ order, orderNo }) {
  const plan = RECHARGE_PLANS[order.plan_id]
  if (!plan) throw new Error('订单套餐已失效')

  let result
  if (Number(plan.credits) > 0) {
    const existing = await pool.query(
      'SELECT balance_after FROM quota_transactions WHERE user_id = $1 AND ref_id = $2 LIMIT 1',
      [order.user_id, `recharge:${orderNo}`],
    )
    result = existing.rows.length
      ? { ok: true, duplicate: true, balance: Number(existing.rows[0].balance_after), amount: 0 }
      : await creditCredits({
        userId: order.user_id, amount: plan.credits, action: 'recharge', refId: `recharge:${orderNo}`,
        note: `${plan.name} 充值 +${plan.credits} 积分（支付回调已验签）`,
      })
  } else {
    const w = await getWallet(order.user_id)
    result = { ok: true, duplicate: false, balance: w.balance, amount: 0 }
  }

  let grant = null
  if (plan.membershipType) {
    // 动态导入避免循环依赖；底层同样是纯本地 PG
    const { grantMembershipFromPaidOrder } = await import('./quotaStore.js')
    grant = await grantMembershipFromPaidOrder({
      userId: order.user_id, planId: order.plan_id, orderNo,
    })
    const days = Number(plan.durationDays) || 0
    await pool.query(
      `UPDATE user_wallets
          SET membership_tier = $2,
              membership_expires_at = CASE WHEN $3::int > 0
                THEN now() + ($3::int || ' days')::interval ELSE NULL END,
              updated_at = now()
        WHERE user_id = $1`,
      [order.user_id, order.plan_id, days],
    )
  }
  const wallet = await getWallet(order.user_id)
  return { ...result, plan, wallet, grant, orderNo }
}

/**
 * ★ 支付回调专用入账：必须先由 paymentGateway 验签 + 校验订单金额后才可调用。
 * 该函数校验 payment_orders 状态，用行锁防止重复回调重复入账。
 */
export async function rechargeByPaidOrder({ orderNo, providerTradeNo = '', expectedAmountCents }) {
  if (!orderNo) throw Object.assign(new Error('缺少订单号'), { status: 400 })
  await ensureWalletTables()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const lock = await client.query(
      `SELECT user_id, plan_id, amount_cents, status FROM payment_orders WHERE order_no = $1 FOR UPDATE`,
      [orderNo]
    )
    if (!lock.rows.length) {
      await client.query('ROLLBACK')
      throw Object.assign(new Error('订单不存在'), { status: 404 })
    }
    const order = lock.rows[0]
    // ★ 金额二次核对：回调金额必须与服务端订单金额一致（重复回调也要核对）
    if (Number.isFinite(expectedAmountCents) && Number(expectedAmountCents) !== Number(order.amount_cents)) {
      await client.query('ROLLBACK')
      throw Object.assign(new Error('回调金额与订单金额不一致，拒绝入账'), { status: 400 })
    }
    const alreadyPaid = order.status === 'paid'
    if (alreadyPaid) {
      await client.query('COMMIT')
      // 补偿：订单已 paid 但积分/会员可能因旧版本中断未落库 → 幂等补齐
      const result = await fulfillPaidOrder({ order, orderNo })
      return { ...result, duplicate: true, message: '订单已入账（幂等补偿完成）' }
    }
    if (order.status !== 'pending') {
      await client.query('ROLLBACK')
      throw Object.assign(new Error('订单状态异常，拒绝入账'), { status: 409 })
    }
    await client.query(
      `UPDATE payment_orders
          SET status = 'paid', provider_trade_no = $2, paid_at = now(), updated_at = now()
        WHERE order_no = $1`,
      [orderNo, providerTradeNo || null]
    )
    await client.query('COMMIT')

    return await fulfillPaidOrder({ order, orderNo })
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  } finally {
    client.release()
  }
}

/** 兼容旧签名：无验签凭据时坚决拒绝入账（防止任何绕过） */
export async function rechargeByOrder({ userId, planId, orderNo = '' }) {
  throw Object.assign(
    new Error('直接入账接口已关闭：充值必须通过支付网关下单并经回调验签后到账'),
    { status: 403, code: 'DIRECT_RECHARGE_DISABLED' }
  )
}

/**
 * ★ 生成失败退款：按原扣费 refId 原路返还积分。
 * 幂等：refId 前缀 refund: 保证同一笔扣费最多退一次；重复调用返回 duplicate:true。
 */
export async function refundByConsumeRef({ userId, consumeRefId, note = '' }) {
  if (!userId || !consumeRefId) {
    throw Object.assign(new Error('退款缺少 userId 或 consumeRefId'), { status: 400 })
  }
  const id = String(userId)
  const ref = String(consumeRefId)
  await ensureWalletTables()
  // 查原扣费流水，按实际扣款金额原路返还（防止伪造金额）
  const orig = await pool.query(
    `SELECT amount, action FROM quota_transactions
      WHERE user_id = $1 AND ref_id = $2 AND amount < 0 LIMIT 1`,
    [id, ref]
  )
  if (!orig.rows.length) {
    console.warn('[walletStore] 退款未找到原扣费流水', { userId: id, consumeRefId: ref })
    return { ok: false, code: 'NO_ORIGINAL_CHARGE', message: '未找到原扣费流水，不予退款' }
  }
  const amount = Math.abs(Number(orig.rows[0].amount))
  const result = await creditCredits({
    userId: id, amount, action: 'generation_refund', refId: `refund:${ref}`,
    note: note || `生成失败退款 · 原路返还 ${amount} 积分（原动作 ${orig.rows[0].action}）`,
  })
  return { ...result, refundedAmount: amount, originalAction: orig.rows[0].action }
}

/** 查询本人订单状态（含归属校验，防越权查看他人订单） */
export async function getOrderStatusByUser({ orderNo, userId }) {
  if (!orderNo || !userId) return null
  await ensureWalletTables()
  const r = await pool.query(
    `SELECT user_id, status, amount_cents, plan_id, paid_at, created_at
       FROM payment_orders WHERE order_no = $1 AND user_id = $2 LIMIT 1`,
    [String(orderNo), String(userId)]
  )
  if (!r.rows.length) return null
  const row = r.rows[0]
  return {
    orderNo: String(orderNo), status: row.status,
    amountCents: Number(row.amount_cents), planId: row.plan_id,
    paidAt: row.paid_at, createdAt: row.created_at,
  }
}

/** 积分明细（最新在前） */
export async function listTransactions(userId, limit = 50) {
  if (!userId) throw new Error('缺少 userId')
  await ensureWalletTables()
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200)
  const res = await pool.query(
    `SELECT id, action, amount, balance_after, note, created_at
       FROM quota_transactions
      WHERE user_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    [String(userId), n]
  )
  return res.rows.map(r => ({
    id: r.id,
    action: r.action,
    label: ACTION_LABELS[r.action] || r.action,
    amount: Number(r.amount),
    balanceAfter: Number(r.balance_after),
    note: r.note,
    createdAt: r.created_at,
  }))
}

/**
 * ★ 2026-11-27「以考养学」返还（独立函数，消除扣费链路分裂）
 *
 * 背景：返还逻辑原先只挂在 walletRoute 的 /api/wallet/consume，
 * 但深度诊断走 walletGuard.enforceCredits() 直接扣费，绕过了返还 →
 * 学生实际净扣 10 而非承诺的 8。现抽取为公共函数，两条扣费路径统一调用。
 *
 * 幂等：ref_id = `study:<consumeRefId>`，唯一索引保证同一笔消费只返一次。
 * 原子性：与扣费在同一请求内紧邻执行；扣费成功才调用，失败/降级路径
 * 调用 revokeStudyReward 冲正（见下），保证「扣10返2」或「退10不返2」两种终态。
 *
 * @returns {Promise<{ok:boolean, duplicate?:boolean, balance:number, amount:number}|null>}
 *          null 表示不应发放（非学生 / 无消费 refId）
 */
export const STUDY_REWARD = 2

export async function grantStudyReward({ userId, consumeRefId, isStudent = true, note = '' }) {
  if (!isStudent || !userId) return null
  const ref = String(consumeRefId || '')
  if (!ref) return null
  try {
    return await creditCredits({
      userId,
      amount: STUDY_REWARD,
      action: 'study_reward',
      refId: `study:${ref}`,
      note: note || '完成试卷深度分析 · 学情奖励 +2 积分',
    })
  } catch (e) {
    // 奖励失败不回滚已完成的扣费/分析结果，只记录日志（宁可少给不多给）
    console.error('[walletStore] 学情奖励发放失败:', e?.message || e, { userId, ref })
    return null
  }
}

/**
 * ★ 退款时冲正学情奖励：写入负向流水 `study_reward_reversal`，
 * 幂等键 `reversal:study:<consumeRefId>`，保证重复退款/重复冲正只扣回一次。
 * 金额从原 `study:<ref>` 流水实读（防伪造）；未发过奖励则 no-op。
 */
export async function revokeStudyReward({ userId, consumeRefId }) {
  if (!userId || !consumeRefId) return { ok: false, code: 'MISSING_ARG' }
  const id = String(userId)
  const ref = `study:${String(consumeRefId)}`
  const reversalRef = `reversal:${ref}`
  await ensureWalletTables()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // 查原奖励流水（正向），不存在说明奖励没发出，无需冲正
    const orig = await client.query(
      `SELECT amount FROM quota_transactions
        WHERE user_id = $1 AND ref_id = $2 AND amount > 0 LIMIT 1`,
      [id, ref]
    )
    if (!orig.rows.length) {
      await client.query('COMMIT')
      return { ok: true, duplicate: true, revokedAmount: 0, note: '原奖励不存在，无需冲正' }
    }
    const amount = Math.abs(Number(orig.rows[0].amount))
    // 幂等检查（锁后）
    const dup = await client.query(
      'SELECT id FROM quota_transactions WHERE user_id = $1 AND ref_id = $2 LIMIT 1',
      [id, reversalRef]
    )
    if (dup.rows.length) {
      await client.query('COMMIT')
      return { ok: true, duplicate: true, revokedAmount: 0, note: '已冲正过' }
    }
    // 锁钱包行，串行化余额变更
    await client.query(
      `INSERT INTO user_wallets (user_id, balance) VALUES ($1, 0) ON CONFLICT (user_id) DO NOTHING`,
      [id]
    )
    const u = await client.query(
      `UPDATE user_wallets SET balance = GREATEST(balance - $2, 0), updated_at = now()
        WHERE user_id = $1 RETURNING balance`,
      [id, amount]
    )
    const balance = Number(u.rows[0].balance)
    await client.query(
      `INSERT INTO quota_transactions (user_id, action, amount, balance_after, ref_id, note)
       VALUES ($1, 'study_reward_reversal', $2, $3, $4, $5)
       ON CONFLICT (user_id, ref_id) WHERE ref_id <> '' DO NOTHING`,
      [id, -amount, balance, reversalRef, '诊断失败退款 · 冲正学情奖励']
    )
    await client.query('COMMIT')
    return { ok: true, revokedAmount: amount, balance }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

export function isWalletConfigured() {
  return true
}
