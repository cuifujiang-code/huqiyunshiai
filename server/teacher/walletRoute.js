/**
 * Freemium 积分钱包 API
 *
 * GET  /api/wallet/health                      健康检查
 * GET  /api/wallet/plans                       充值套餐（服务端定价，前端只读展示）
 * GET  /api/wallet/balance?userId=xxx          余额 + 会员状态
 * GET  /api/wallet/transactions?userId=&limit= 积分明细
 * POST /api/wallet/check                       动作前预检（余额是否够）
 * POST /api/wallet/consume                     实际扣费（幂等，refId 防重复点击）
 * POST /api/wallet/recharge                    模拟支付入账（服务端按 planId 定价）
 *
 * 身份：优先从 Bearer token 解析（权威）；无 token 时兼容现有前端传 userId。
 */
import {
  getWallet, getBalance, listTransactions, consumeCredits, creditCredits,
  createRechargeOrder, rechargeByPaidOrder, refundByConsumeRef,
  grantStudyReward, STUDY_REWARD,
  ensureWalletTables, isWalletConfigured,
  ACTION_COSTS, ACTION_LABELS, RECHARGE_PLANS, SIGNUP_BONUS,
} from './walletStore.js'
import {
  verifyWechatNotify, verifyAlipayNotify,
  extractWechatPayment, extractAlipayPayment,
  isWechatConfigured, isAlipayConfigured,
} from './paymentGateway.js'
// UGC 资源流转：独立模块，随钱包路由一并挂载，不改服务入口文件
import { registerResourceRoutes } from './resourceRoute.js'

/**
 * ★ 2026-11-27 IDOR 加固：钱包身份一律来自 Bearer token。
 * 带 Bearer 无效 → 401；无 Bearer → 401（不再信任 body/query.userId）。
 * 前端 walletApi.ts 已全量携带 Bearer（TOKEN_KEY=huaqi.auth.token）。
 */
async function resolveUserId(req, res) {
  const { resolveIdentity } = await import('./identityGuard.js')
  const identity = await resolveIdentity(req, res)
  if (!identity) return null
  return identity.id
}

/** 学生「以考养学」奖励常量已从 walletStore 统一导出并 re-export，避免多处定义漂移 */
export { STUDY_REWARD } from './walletStore.js'

async function isStudentUser(req, userId) {
  try {
    const h = String(req.headers?.authorization || '')
    if (h.startsWith('Bearer ')) {
      const { default: authLocal } = await import('../authLocal.js').catch(async () => {
        return import('../../teacher-api/server/authLocal.js')
      })
      const s = await authLocal.resolveSession(h.slice(7).trim())
      if (s?.user?.role) return s.user.role === 'student'
    }
  } catch { /* token 无效则用 userId 兜底 */ }
  try {
    const { getUserRole } = await import('./adminRiskStore.js')
    return (await getUserRole(userId)) === 'student'
  } catch { return false }
}

function errResponse(res, err) {
  const message = err instanceof Error ? err.message : String(err)
  const status = err?.status || 500
  if (status === 402) {
    return res.status(402).json({ success: false, code: 'INSUFFICIENT_CREDITS', message })
  }
  console.error('[wallet]', message)
  return res.status(status).json({ success: false, message })
}

export function registerWalletRoutes(app) {
  app.get('/api/wallet/health', async (_req, res) => {
    try {
      await ensureWalletTables()
      return res.json({
        success: true, backend: 'pg-local-wallet', configured: isWalletConfigured(),
        signupBonus: SIGNUP_BONUS, actionCosts: ACTION_COSTS, plans: RECHARGE_PLANS,
      })
    } catch (e) { return errResponse(res, e) }
  })

  // 套餐：服务端定价，前端只展示，不允许前端传金额
  app.get('/api/wallet/plans', (_req, res) => {
    const plans = Object.values(RECHARGE_PLANS).map(p => ({
      id: p.id, name: p.name, priceCents: p.priceCents, credits: p.credits,
      desc: p.desc, perks: p.perks, contactOnly: !!p.contactOnly,
      unlimitedExam: !!p.unlimitedExam, durationDays: p.durationDays || null,
    }))
    return res.json({ success: true, plans, actionCosts: ACTION_COSTS, actionLabels: ACTION_LABELS })
  })

  app.get('/api/wallet/balance', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const wallet = await getWallet(userId)
      return res.json({ success: true, wallet })
    } catch (e) { return errResponse(res, e) }
  })

  app.get('/api/wallet/transactions', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const tx = await listTransactions(userId, req.query?.limit)
      return res.json({ success: true, transactions: tx })
    } catch (e) { return errResponse(res, e) }
  })

  // 动作前预检：前端按此决定是否弹「积分不足」并阻止请求
  app.post('/api/wallet/check', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const action = String(req.body?.action || '')
      const cost = ACTION_COSTS[action]
      if (cost === undefined) {
        return res.status(400).json({ success: false, message: '未知的扣费动作: ' + action })
      }
      const wallet = await getWallet(userId)
      const freeExam = action === 'exam_build_docx' &&
        wallet.membershipTier === 'teacher_monthly' &&
        (!wallet.membershipExpiresAt || new Date(wallet.membershipExpiresAt).getTime() > Date.now())
      const allowed = freeExam || wallet.balance >= cost
      return res.json({
        success: true, allowed, action, cost: freeExam ? 0 : cost, freeExam,
        balance: wallet.balance, shortfall: freeExam ? 0 : Math.max(0, cost - wallet.balance),
        message: allowed ? '' : `积分不足：本次需要 ${cost} 积分，当前余额 ${wallet.balance} 积分`,
      })
    } catch (e) { return errResponse(res, e) }
  })

  // 实际扣费（幂等：同一 refId 只扣一次）
  app.post('/api/wallet/consume', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const action = String(req.body?.action || '')
      if (ACTION_COSTS[action] === undefined) {
        return res.status(400).json({ success: false, message: '未知的扣费动作: ' + action })
      }
      const result = await consumeCredits({
        userId, action,
        refId: req.body?.refId || '',
        note: req.body?.note || '',
      })
      if (!result.ok) {
        return res.status(402).json({
          success: false, code: 'INSUFFICIENT_CREDITS',
          message: `积分不足：本次需要 ${ACTION_COSTS[action]} 积分`,
          balance: result.balance, required: ACTION_COSTS[action],
        })
      }
      // ★ 学生以考养学：统一走 walletStore.grantStudyReward（与诊断链路共用，幂等键 study:<refId>）
      let reward = null
      if (action === 'paper_deep_analysis') {
        reward = await grantStudyReward({
          userId,
          consumeRefId: String(req.body?.refId || ''),
          isStudent: await isStudentUser(req, userId),
        })
      }
      return res.json({
        success: true, ...result,
        studyReward: reward ? { amount: STUDY_REWARD, balance: reward.balance } : null,
      })
    } catch (e) { return errResponse(res, e) }
  })

  // ---------------------------------------------------------------------------
  // ★ 2026-11-27 真实支付改造：废除「前端传 planId 直接入账」的假支付。
  //   recharge 现在只创建 pending 订单并返回收银台参数；积分到账只认下方两个
  //   经过验签的异步回调。金额始终以服务端 RECHARGE_PLANS 定价为准。
  // ---------------------------------------------------------------------------
  app.post('/api/wallet/recharge', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const planId = String(req.body?.planId || '')
      const channel = String(req.body?.channel || 'wechat')
      const role = String(req.body?.role || 'student')
      const order = await createRechargeOrder({ userId, planId, role, channel })
      const gatewayReady = channel === 'alipay' ? isAlipayConfigured() : isWechatConfigured()
      return res.json({
        success: true,
        message: gatewayReady
          ? '订单已创建，请完成支付后在「订单状态」中确认到账'
          : '订单已创建，但支付网关尚未配置完成，暂无法收款（不会入账）',
        orderNo: order.orderNo,
        order,
        payRequired: true,
        gatewayConfigured: gatewayReady,
        plan: order.plan,
      })
    } catch (e) { return errResponse(res, e) }
  })


  // ─── 内测兑换码（无真实支付证书时，用暗号开通权益） ───
  // 仅服务端校验；权益全部按服务端配置，不接受前端传入；ref_id 幂等，审计留痕。
  // 配置：REDEEM_CODES="VIP888:teacher_monthly:800,TEST888:experience:100"（可选，内置 VIP888）
  app.post('/api/wallet/redeem', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return

      const rawCode = String(req.body?.code ?? '').trim().toUpperCase()
      if (!rawCode || !/^[A-Z0-9_-]{3,32}$/.test(rawCode)) {
        return res.status(400).json({ success: false, message: '兑换码格式不正确' })
      }

      // 服务端兑换表：优先环境变量，未配置时用内置内测码
      const table = {}
      const custom = String(process.env.REDEEM_CODES || '')
      for (const entry of custom.split(',').map((x) => x.trim()).filter(Boolean)) {
        const [code, plan, credits] = entry.split(':')
        if (code && plan) table[code.toUpperCase()] = { planId: plan, credits: Math.max(0, Number(credits) || 0) }
      }
      if (!Object.keys(table).length) {
        table.VIP888 = { planId: 'teacher_monthly', credits: 800 }
      }
      const redeem = table[rawCode]
      if (!redeem) {
        return res.status(400).json({ success: false, code: 'INVALID_CODE', message: '兑换码无效' })
      }

      const plan = RECHARGE_PLANS[redeem.planId]
      if (!plan || plan.contactOnly) {
        return res.status(400).json({ success: false, message: '兑换码套餐配置异常' })
      }
      const refId = `redeem:${rawCode}:${userId}`

      // 幂等ref：加积分（重复兑换只记一次）
      let creditResult = { ok: true, duplicate: false, balance: 0, amount: 0 }
      if (redeem.credits > 0) {
        creditResult = await creditCredits({
          userId, amount: redeem.credits, action: 'redeem', refId,
          note: `内测兑换码 ${rawCode}`,
        })
      }

      // 会员权益（同样按 ref 幂等；source 标记为 redeem 与真实支付区分）
      let grantResult = { ok: true, duplicate: true }
      if (plan.membershipType) {
        const { grantMembershipFromPaidOrder } = await import('./quotaStore.js')
        grantResult = await grantMembershipFromPaidOrder({
          userId, planId: redeem.planId, orderNo: `${rawCode}:${userId}`, source: 'redeem-code',
        })
      }

      const balance = await getBalance(userId)
      console.log('[wallet/redeem] 兑换成功', { userId, code: rawCode, planId: redeem.planId, credits: redeem.credits, creditDup: creditResult.duplicate, grantDup: grantResult.duplicate })

      return res.json({
        success: true,
        code: rawCode,
        planId: redeem.planId,
        planName: plan.name,
        creditsAdded: creditResult.duplicate ? 0 : (redeem.credits || 0),
        membershipGranted: Boolean(plan.membershipType) && !grantResult.duplicate,
        duplicate: Boolean(creditResult.duplicate || grantResult.duplicate),
        balance: balance?.balance ?? null,
        message: (creditResult.duplicate || grantResult.duplicate)
          ? '该兑换码已使用过，权益已发放'
          : `兑换成功：${redeem.credits || 0} 积分${plan.membershipType ? ' + ' + plan.name : ''}`,
      })
    } catch (e) { return errResponse(res, e) }
  })

  // 支付回调：微信支付 V3（无登录态，公网可达；验签在此完成）
  app.post('/api/wallet/pay/notify/wechat', async (req, res) => {
    const verified = verifyWechatNotify(req)
    if (!verified.ok) {
      console.warn('[pay/notify/wechat] 拒绝未验签回调:', verified.reason)
      return res.status(401).json({ code: 'SIGN_VERIFY_FAILED', message: verified.reason })
    }
    const p = extractWechatPayment(verified.resource)
    if (p.tradeState !== 'SUCCESS') {
      return res.json({ code: 'SUCCESS', message: '非成功交易状态，忽略' })
    }
    try {
      const result = await rechargeByPaidOrder({
        orderNo: p.orderNo, providerTradeNo: p.providerTradeNo, expectedAmountCents: p.amountCents,
      })
      console.log('[pay/notify/wechat] 入账成功', p.orderNo, result.duplicate ? '(幂等跳过)' : '')
      return res.json({ code: 'SUCCESS', message: 'SUCCESS' })
    } catch (e) {
      console.error('[pay/notify/wechat] 入账失败:', e.message)
      // 金额不符/订单异常：明确失败，让网关重试或人工介入，绝不静默入账
      return res.status(400).json({ code: 'FAIL', message: e.message })
    }
  })

  // 支付回调：支付宝（无登录态；RSA2 验签）
  app.post('/api/wallet/pay/notify/alipay', async (req, res) => {
    const verified = verifyAlipayNotify(req)
    if (!verified.ok) {
      console.warn('[pay/notify/alipay] 拒绝未验签回调:', verified.reason)
      return res.send('failure')
    }
    const p = extractAlipayPayment(verified.params)
    if (p.tradeStatus !== 'TRADE_SUCCESS' && p.tradeStatus !== 'TRADE_FINISHED') {
      return res.send('success')
    }
    try {
      await rechargeByPaidOrder({
        orderNo: p.orderNo, providerTradeNo: p.providerTradeNo, expectedAmountCents: p.amountCents,
      })
      console.log('[pay/notify/alipay] 入账成功', p.orderNo)
      return res.send('success')
    } catch (e) {
      console.error('[pay/notify/alipay] 入账失败:', e.message)
      return res.send('failure')
    }
  })

  // 订单状态轮询：前端支付后据此确认到账（只读，按本人 userId 校验）
  app.get('/api/wallet/orders/:orderNo/status', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const { getOrderStatusByUser } = await import('./walletStore.js')
      const order = await getOrderStatusByUser({ orderNo: req.params.orderNo, userId })
      if (!order) return res.status(404).json({ success: false, message: '订单不存在' })
      return res.json({ success: true, order })
    } catch (e) { return errResponse(res, e) }
  })

  // 通用退款端点（生成失败 / 运营冲正）：仅服务端内部或本人触发，按原扣费流水退款
  app.post('/api/wallet/refund', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const consumeRefId = String(req.body?.consumeRefId || '')
      if (!consumeRefId) return res.status(400).json({ success: false, message: '缺少 consumeRefId' })
      const result = await refundByConsumeRef({ userId, consumeRefId })
      if (!result.ok) return res.status(400).json({ success: false, ...result })
      return res.json({ success: true, ...result })
    } catch (e) { return errResponse(res, e) }
  })

  // UGC 教研资源流转（生态飞轮：上传 / 审核 / 下载分账）
  registerResourceRoutes(app)
}
