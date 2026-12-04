/**
 * 会员接口（全部以本地 PostgreSQL 为权威源）
 *
 * GET  /api/membership/status                           ★ 页面启动时拉取真实会员状态
 * GET  /api/membership/quota                           查询剩余额度
 * POST /api/membership/consume                         扣减额度（带 refId 幂等）
 * POST /api/membership/refund                          失败原路冲正（带 consumeRefId 幂等）
 *
 * ⚠️ 身份只认 Bearer Token（全局中间件或直接 resolveIdentity 二次校验）。
 *    body/query 的 userId/role 一律视为不可信，服务端强制覆盖。
 *    前端 localStorage 只可作展示缓存，绝不能作为权限凭证。
 */
import {
  getQuota, getMembershipStatus, consumeQuota, refundQuota, isQuotaConfigured,
} from './quotaStore.js'

/** 二次校验：即使某入口忘记挂全局中间件，也不会因 body.userId 越权 */
async function authorize(req, res) {
  let identity = req.identity
  if (!identity) {
    const { resolveIdentity } = await import('./identityGuard.js')
    identity = await resolveIdentity(req, res)
  }
  if (!identity) return null
  if (!identity.id) {
    res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: '身份无效' })
    return null
  }
  return identity
}

function noStore(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
}

export function registerQuotaRoutes(app) {
  // ── ★ 会员真实状态：前端每次打开页面必须调用此接口 ───────────────
  app.get('/api/membership/status', async (req, res) => {
    noStore(res)
    if (!isQuotaConfigured()) {
      return res.status(503).json({ success: false, message: '会员服务未配置' })
    }
    const identity = await authorize(req, res)
    if (!identity) return
    try {
      const status = await getMembershipStatus(identity.id, identity.role || 'student')
      return res.json({ success: true, status })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[membership/status]', message)
      return res.status(503).json({ success: false, code: 'MEMBERSHIP_UNAVAILABLE', message })
    }
  })

  // ── 查询额度 ────────────────────────────────────────────────────
  app.get('/api/membership/quota', async (req, res) => {
    noStore(res)
    if (!isQuotaConfigured()) {
      return res.status(503).json({ success: false, message: '会员服务未配置' })
    }
    const identity = await authorize(req, res)
    if (!identity) return
    try {
      const quota = await getQuota(identity.id, identity.role || 'teacher')
      return res.json({ success: true, quota })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[membership/quota]', message)
      return res.status(503).json({ success: false, code: 'MEMBERSHIP_UNAVAILABLE', message })
    }
  })

  // ── 扣减额度 ────────────────────────────────────────────────────
  app.post('/api/membership/consume', async (req, res) => {
    noStore(res)
    if (!isQuotaConfigured()) {
      return res.status(503).json({ success: false, message: '会员服务未配置' })
    }
    const identity = await authorize(req, res)
    if (!identity) return
    const kind = String(req.body?.kind || '')
    if (kind !== 'exam' && kind !== 'diagnosis') {
      return res.status(400).json({ success: false, message: 'kind 必须是 exam 或 diagnosis' })
    }
    try {
      const refId = String(req.body?.refId || req.query?.refId || '')
      const result = await consumeQuota(identity.id, identity.role || 'teacher', kind, refId)
      const quota = await getQuota(identity.id, identity.role || 'teacher')
      return res.json({ success: true, ...result, quota })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const status = err?.status || 503
      if (status === 402) {
        return res.status(402).json({ success: false, code: 'QUOTA_EXCEEDED', message })
      }
      console.error('[membership/consume]', message)
      return res.status(status).json({ success: false, message })
    }
  })

  // ── 冲正额度（AI 生成失败时调用）────────────────────────────────
  app.post('/api/membership/refund', async (req, res) => {
    noStore(res)
    if (!isQuotaConfigured()) {
      return res.status(503).json({ success: false, message: '会员服务未配置' })
    }
    const identity = await authorize(req, res)
    if (!identity) return
    const consumeRefId = String(req.body?.consumeRefId || '')
    if (!consumeRefId) {
      return res.status(400).json({ success: false, message: '缺少 consumeRefId' })
    }
    try {
      const result = await refundQuota({
        userId: identity.id, consumeRefId, reason: String(req.body?.reason || ''),
      })
      const quota = await getQuota(identity.id, identity.role || 'teacher')
      return res.json({ success: true, ...result, quota })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[membership/refund]', message)
      return res.status(400).json({ success: false, message })
    }
  })
}
