/**
 * 真实支付网关验签模块（2026-11-27 安全加固）
 *
 * 设计原则（fail-closed）：
 *   1. 未配置商户证书/密钥时，所有回调一律验签失败 → 绝不入账。
 *   2. 微信支付 V3：RSA-SHA256 验签 + APIv3 密钥 AES-256-GCM 解密回调资源。
 *   3. 支付宝：RSA2(SHA256withRSA) 验签，剔除 sign/sign_type 后按 key 排序拼接。
 *   4. 验签只证明「消息来自支付网关」，金额核对由 walletStore.rechargeByPaidOrder 用服务端订单价二次校验。
 *
 * 配置（服务器 .env.local，绝不入库/入代码）：
 *   WECHAT_PAY_MCH_ID, WECHAT_PAY_API_V3_KEY, WECHAT_PAY_CERT_SERIAL_NO,
 *   WECHAT_PAY_PUBLIC_KEY_PEM（微信支付平台证书公钥 PEM，可含字面 \n）
 *   ALIPAY_APP_ID, ALIPAY_PUBLIC_KEY_PEM（支付宝公钥 PEM）
 *
 * 双目录可移植：server/teacher/ 与 teacher-api/server/teacher/ 同一份代码。
 */
import crypto from 'node:crypto'

function pemFromEnv(raw) {
  if (!raw) return ''
  // 允许环境变量里写字面 \n
  return String(raw).replace(/\\n/g, '\n')
}

function config() {
  return {
    wechat: {
      apiV3Key: process.env.WECHAT_PAY_API_V3_KEY || '',
      serialNo: process.env.WECHAT_PAY_CERT_SERIAL_NO || '',
      publicKey: pemFromEnv(process.env.WECHAT_PAY_PUBLIC_KEY_PEM),
      mchId: process.env.WECHAT_PAY_MCH_ID || '',
    },
    alipay: {
      appId: process.env.ALIPAY_APP_ID || '',
      publicKey: pemFromEnv(process.env.ALIPAY_PUBLIC_KEY_PEM),
    },
  }
}

export function isWechatConfigured() {
  const c = config().wechat
  return !!(c.apiV3Key && c.publicKey && c.serialNo)
}
export function isAlipayConfigured() {
  const c = config().alipay
  return !!(c.appId && c.publicKey)
}

/**
 * 微信支付 V3 回调验签 + 解密。
 * @returns {{ok:boolean, resource?:object, reason?:string}}
 */
export function verifyWechatNotify(req) {
  const c = config().wechat
  if (!isWechatConfigured()) {
    return { ok: false, reason: '微信支付未配置商户证书，拒绝入账（fail-closed）' }
  }
  const h = req.headers || {}
  const timestamp = String(h['wechatpay-timestamp'] || '')
  const nonce = String(h['wechatpay-nonce'] || '')
  const signature = String(h['wechatpay-signature'] || '')
  const serial = String(h['wechatpay-serial'] || '')
  const body = req.rawBody || (req.body ? JSON.stringify(req.body) : '')
  if (!timestamp || !nonce || !signature || !body) {
    return { ok: false, reason: '回调缺少验签所需请求头或请求体' }
  }
  // 证书序列号必须与配置一致（防中间人替换验签证书）
  if (serial && serial !== c.serialNo) {
    return { ok: false, reason: '回调证书序列号与配置不一致' }
  }
  // 防重放：时间戳偏差超过 5 分钟拒绝
  const ts = Number(timestamp) * 1000
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) {
    return { ok: false, reason: '回调时间戳超出允许窗口（防重放）' }
  }
  const message = `${timestamp}\n${nonce}\n${body}\n`
  let sigOk = false
  try {
    sigOk = crypto.createVerify('RSA-SHA256').update(message).verify(c.publicKey, signature, 'base64')
  } catch (e) {
    return { ok: false, reason: '验签异常：' + e.message }
  }
  if (!sigOk) return { ok: false, reason: '微信支付回调验签失败' }

  // 解密 resource（APIv3 密钥 AES-256-GCM）
  try {
    const r = req.body?.resource || JSON.parse(body).resource
    if (!r?.ciphertext || !r?.nonce || !r?.associated_data) {
      return { ok: false, reason: '回调 resource 字段不完整' }
    }
    const key = Buffer.from(c.apiV3Key, 'utf8')
    if (key.length !== 32) return { ok: false, reason: 'APIv3 密钥长度必须为 32 字节' }
    const raw = Buffer.from(r.ciphertext, 'base64')
    const authTag = raw.subarray(0, 16)
    const encrypted = raw.subarray(16)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(r.nonce, 'utf8'))
    decipher.setAuthTag(authTag)
    decipher.setAAD(Buffer.from(r.associated_data, 'utf8'))
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
    return { ok: true, resource: JSON.parse(decrypted) }
  } catch (e) {
    return { ok: false, reason: '回调资源解密失败：' + e.message }
  }
}

/**
 * 支付宝异步通知验签（RSA2）。
 * @returns {{ok:boolean, params?:object, reason?:string}}
 */
export function verifyAlipayNotify(req) {
  const c = config().alipay
  if (!isAlipayConfigured()) {
    return { ok: false, reason: '支付宝未配置公钥，拒绝入账（fail-closed）' }
  }
  const params = { ...(req.body || {}) }
  const sign = String(params.sign || '')
  delete params.sign
  delete params.sign_type
  if (!sign) return { ok: false, reason: '回调缺少 sign' }
  if (params.app_id && params.app_id !== c.appId) {
    return { ok: false, reason: '回调 app_id 与配置不一致' }
  }
  const signString = Object.keys(params)
    .filter((k) => params[k] !== '' && params[k] != null)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  try {
    const ok = crypto.createVerify('RSA-SHA256').update(signString).verify(c.publicKey, sign, 'base64')
    if (!ok) return { ok: false, reason: '支付宝回调验签失败' }
    return { ok: true, params }
  } catch (e) {
    return { ok: false, reason: '验签异常：' + e.message }
  }
}

/**
 * 原始请求体捕获中间件：支付回调验签必须使用未经 JSON.parse 的原始报文。
 * 必须在 express.json() 之前挂载。
 */
export function captureRawPaymentBody(req, _res, next) {
  const p = String(req.path || req.originalUrl || '')
  if (!p.startsWith('/api/wallet/pay/notify') && !p.startsWith('/api/payment/notify')) return next()
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', (chunk) => {
    raw += chunk
    if (raw.length > 2 * 1024 * 1024) req.destroy()
  })
  req.on('end', () => {
    req.rawBody = raw
    next()
  })
  req.on('error', next)
}

/** 从解析后的回调中提取标准化结果（订单号 / 第三方交易号 / 金额分 / 渠道） */
export function extractWechatPayment(result) {
  const r = result?.resource || {}
  const amountCents = Number(r.amount?.total ?? NaN)
  return {
    orderNo: String(r.out_trade_no || ''),
    providerTradeNo: String(r.transaction_id || ''),
    amountCents,
    tradeState: String(r.trade_state || ''),
    channel: 'wechat',
  }
}
export function extractAlipayPayment(params) {
  return {
    orderNo: String(params.out_trade_no || ''),
    providerTradeNo: String(params.trade_no || ''),
    amountCents: Number.isFinite(Number(params.total_amount))
      ? Math.round(Number(params.total_amount) * 100) : NaN,
    tradeStatus: String(params.trade_status || ''),
    channel: 'alipay',
  }
}

export default {
  isWechatConfigured, isAlipayConfigured,
  verifyWechatNotify, verifyAlipayNotify, captureRawPaymentBody,
  extractWechatPayment, extractAlipayPayment,
}
