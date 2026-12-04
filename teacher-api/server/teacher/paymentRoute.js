/**
 * 支付订单路由（2026-11-27 安全加固版）
 *
 * POST /api/payment/orders        创建待支付订单（服务端定价，不返回模拟支付参数）
 * POST /api/payment/notify        支付回调（★ 必须验签，验签失败一律拒绝）
 * GET  /api/payment/orders/:no    查询订单状态（归属校验）
 *
 * ★ 废除假支付：旧版 notify 忽略 sign 直接 markOrderPaid，任何人可伪造回调白嫖。
 *   现在 notify 走 paymentGateway 验签；未配置网关 = 无法验签 = 拒绝。
 *   到账统一走 walletStore.rechargeByPaidOrder（本地 PG 事务 + 幂等），本路由与
 *   /api/wallet/pay/notify/* 共用同一入口，重复回调不会重复入账/续期。
 */
import { createOrder } from './paymentOrderStore.js'
import {
  verifyWechatNotify, verifyAlipayNotify,
  extractWechatPayment, extractAlipayPayment,
  isWechatConfigured, isAlipayConfigured,
} from './paymentGateway.js'

const VALID_PLANS = new Set([
  'teacher_monthly', 'teacher_yearly',
  'student_per_use', 'student_yearly',
])

// ============================================================================
// ★★★ 下单签名环节 TODO（拿到微信/支付宝商户证书后按此清单接线）★★★
// 现状：createOrder 只在本库建 pending 订单，未调用支付平台「统一下单」API，
//       因此即便配了证书也不会真扣款/真入账（回调验签链路已完整，独缺下单签名）。
//       fail-closed 保证：未配证书 → isWechatConfigured()/isAlipayConfigured() 为 false
//       → payParams.mode='unconfigured' → 前端拿不到支付参数 → 无法误充。
//
// 【需补的函数】（建议放进本文件，或新建 signPaymentRequest.js）
//  1) signWechatV3({ method, urlPath, body, mchId, serialNo, privateKeyPem })
//     - 用商户私钥 apiclient_key.pem 对 `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`
//       做 RSA-SHA256 签名（base64），生成 Authorization: WECHATPAY2-SHA256-RSA2048 头。
//  2) createWechatNativeOrder({ orderNo, amountCents, description, notifyUrl })
//     - POST https://api.mch.weixin.qq.com/v3/pay/transactions/native
//     - 返回 code_url（二维码），落库到订单记录供前端渲染。
//  3) signAlipay({ params, appPrivateKeyPem })
//     - 按 key 排序拼接待签串，RSA-SHA256withRSA 签名，生成 sign 参数。
//  4) createAlipayQrOrder({ orderNo, amountYuan, subject, notifyUrl })
//     - 调 alipay.trade.precreate，返回 qr_code。
//  5) buildNotifyUrl(channel)  // = PUBLIC_BASE_URL + 对应回调路由（见下）
//
// 【新增环境变量】（写到 /var/teacher-api/.env.local，值绝不入库/入代码）
//   WECHAT_PAY_MCH_ID, WECHAT_PAY_API_V3_KEY, WECHAT_PAY_CERT_SERIAL_NO,
//   WECHAT_PAY_PRIVATE_KEY_PEM     ← 商户私钥 apiclient_key.pem 的内容（本文件签名用）
//   WECHAT_PAY_PUBLIC_KEY_PEM      ← 平台证书公钥内容（paymentGateway 验签用，已存在）
//   ALIPAY_APP_ID, ALIPAY_PRIVATE_KEY_PEM  ← 应用私钥（本文件签名用，新增）
//   ALIPAY_PUBLIC_KEY_PEM          ← 支付宝公钥（paymentGateway 验签用，已存在）
//   PUBLIC_BASE_URL                ← 已配 https://huqiyunshiai.online
//   （注意：现有 paymentGateway.js 只读 PUBLIC_KEY 用于验签；签名用的 PRIVATE_KEY_PEM 是新增项）
//
// 【回调地址（在支付平台后台填，代码无 WX_NOTIFY_URL 变量）】
//   微信  POST https://huqiyunshiai.online/api/wallet/pay/notify/wechat （或 /api/payment/notify）
//   支付宝 POST https://huqiyunshiai.online/api/wallet/pay/notify/alipay
//
// 【回调验签顺序（务必保持，改动会破坏 fail-closed）】
//  a) captureRawPaymentBody 中间件在 express.json() 之前捕获原始报文 → req.rawBody
//  b) /api/payment/notify 或 /api/wallet/pay/notify/* 收到回调
//  c) 按渠道选验签器：有 wechatpay-signature 头 → verifyWechatNotify（RSA-SHA256 验签 +
//     比对 serialNo + 5 分钟时间窗防重放 + APIv3 AES-256-GCM 解密 resource）；
//     否则 → verifyAlipayNotify（RSA2 验签 + app_id 校验）
//  d) 验签失败 → 401/failure，绝不入账（fail-closed）
//  e) 验签通过 → extractWechat/AlipayPayment 取订单号/金额/交易状态
//  f) 仅 trade_state=SUCCESS / trade_status=TRADE_SUCCESS|TRADE_FINISHED 才继续
//  g) rechargeByPaidOrder({ orderNo, providerTradeNo, expectedAmountCents })
//     ——服务端再次核对订单金额，本地 PG 事务 + ref_id 幂等，重复回调不二次入账
// ============================================================================

export function registerPaymentRoutes(app) {
  // ── 创建订单 ──────────────────────────────────────────────────
  app.post('/api/payment/orders', async (req, res) => {
    const { userId, planId, role, channel = 'wechat' } = req.body ?? {}
    if (!userId?.trim()) return res.status(400).json({ success: false, message: '缺少 userId' })
    if (!VALID_PLANS.has(planId)) return res.status(400).json({ success: false, message: '无效的套餐' })

    // ★ 金额一律服务端定价，忽略前端传入的 amount（防篡改）
    // 套餐定价与 walletStore.RECHARGE_PLANS 保持一致；未匹配则拒绝下单
    const { RECHARGE_PLANS } = await import('./walletStore.js')
    const plan = RECHARGE_PLANS[planId]
    if (!plan || plan.contactOnly) {
      return res.status(400).json({ success: false, message: '套餐未在收银台开放' })
    }
    const amountCents = plan.priceCents

    try {
      const order = await createOrder({
        userId: userId.trim(), planId, role, amountCents, channel,
      })
      // TODO(下单签名): 此处仅建 pending 订单。配好证书后需按文件顶部清单：
      //   gatewayReady 时调用 createWechatNativeOrder/createAlipayQrOrder 拿支付参数（code_url/qr_code），
      //   并把 notifyUrl = PUBLIC_BASE_URL + /api/wallet/pay/notify/{wechat|alipay} 传给下单请求。
      //   未接签名前保持 mode 返回，前端不会拿到可支付的二维码 → fail-closed。
      const gatewayReady = channel === 'alipay' ? isAlipayConfigured() : isWechatConfigured()
      return res.json({
        success: true,
        order: order || { order_no: `PENDING-${Date.now()}`, status: 'pending', amount_cents: amountCents, plan_id: planId },
        payParams: {
          mode: gatewayReady ? (channel === 'alipay' ? 'alipay' : 'wechat') : 'unconfigured',
          orderNo: order?.order_no || '',
          message: gatewayReady ? '请前往收银台完成支付' : '支付网关未配置，无法收款（不会入账）',
        },
        notice: gatewayReady ? '' : '支付网关未配置，本订单不会到账',
      })
    } catch (err) {
      console.error('[payment/orders]', err?.message)
      return res.status(500).json({ success: false, message: err?.message || '创建订单失败' })
    }
  })

  // ── 支付回调（★ 强制验签）─────────────────────────────────────
  app.post('/api/payment/notify', async (req, res) => {
    // 根据渠道选择验签方式：微信 V3 有 wechatpay-signature 头，否则按支付宝表单验签
    const isWechat = !!String(req.headers?.['wechatpay-signature'] || '')
    const verified = isWechat ? verifyWechatNotify(req) : verifyAlipayNotify(req)
    if (!verified.ok) {
      console.warn('[payment/notify] 拒绝未验签回调:', verified.reason)
      return isWechat
        ? res.status(401).json({ code: 'SIGN_VERIFY_FAILED', message: verified.reason })
        : res.send('failure')
    }
    const p = isWechat
      ? extractWechatPayment(verified.resource)
      : extractAlipayPayment(verified.params)
    const tradeOk = isWechat
      ? p.tradeState === 'SUCCESS'
      : (p.tradeStatus === 'TRADE_SUCCESS' || p.tradeStatus === 'TRADE_FINISHED')
    if (!tradeOk || !p.orderNo) {
      return isWechat ? res.json({ code: 'SUCCESS', message: '忽略' }) : res.send('success')
    }
    try {
      // ★ 本地 PG 单一到账入口：服务端订单金额二次核对 + 积分/会员幂等落库。
      //   与 /api/wallet/pay/notify/* 共用同一函数，重复回调不会二次入账。
      const { rechargeByPaidOrder } = await import('./walletStore.js')
      await rechargeByPaidOrder({
        orderNo: p.orderNo,
        providerTradeNo: p.providerTradeNo || '',
        expectedAmountCents: p.amountCents,
      })
      return isWechat ? res.json({ code: 'SUCCESS', message: 'SUCCESS' }) : res.send('success')
    } catch (err) {
      console.error('[payment/notify]', err?.message)
      return isWechat ? res.status(500).json({ code: 'FAIL' }) : res.send('failure')
    }
  })

  // ── 查询订单状态（归属校验）────────────────────────────────────
  app.get('/api/payment/orders/:orderNo', async (req, res) => {
    const order = await getOrder(req.params.orderNo)
    if (!order) return res.status(404).json({ success: false, message: '订单不存在' })
    // ★ 归属校验：仅本人或管理员可查
    const { resolveIdentity, isAdmin } = await import('./identityGuard.js')
    if (!(await isAdmin(req))) {
      const identity = await resolveIdentity(req, res)
      if (!identity) return
      if (identity.id !== String(order.user_id)) {
        return res.status(403).json({ success: false, code: 'FORBIDDEN', message: '无权查看他人订单' })
      }
    }
    return res.json({ success: true, order })
  })
}
