/**
 * UGC 教研资源流转 API（安全加固版 · 文件强制走鉴权流）
 *
 * GET  /api/resources                        资源列表（公开，只返回 approved）
 * GET  /api/resources/mine?uploaderId=&status=  我的上传（含审核态）
 * GET  /api/resources/creator-stats?uploaderId=  创作者数据面板
 * GET  /api/resources/creator-earnings?uploaderId= 创作者收益流水
 * GET  /api/resources/:id                    资源详情（浏览量+1）
 * POST /api/resources                        上传资源（默认 pending）
 * POST /api/resources/upload-file            上传文件（落盘到 web root 之外）
 * POST /api/resources/:id/review             后台审核（需 Admin Token）
 * POST /api/resources/:id/reject             一键驳回 + 全额退还买家积分（需 Admin Token）
 * POST /api/resources/:id/audit              重跑 AI 初审（需 Admin Token）
 * GET  /api/resources/admin/list             管理端全状态资源列表（需 Admin Token）
 * POST /api/resources/:id/download           下载 + 分账（原子），返回一次性下载 URL
 * GET  /api/resources/download/:id           鉴权下载：token 或 userId+refId → 文件流
 * POST /api/resources/download-url           为已购资源换发下载 URL（前端刷新令牌用）
 *
 * 上传后自动触发豆包 Vision 初审：[PASS] 直接上架 + AI 安全认证；[REJECT] 标记 rejected_by_ai
 * 并在「我的空间」展示驳回原因；异常/无法判断 → pending 转人工。
 *
 * ⚠️ 安全铁律：
 *   1. 资源文件目录必须在 Nginx web root 之外（默认 /var/teacher-api/resource-files）。
 *   2. 任何情况下都不向前端返回可直接访问的静态文件 URL；fileUrl 仅作内部存储标识。
 *   3. 文件只能通过 /api/resources/download/:id 鉴权后由 Node 流式返回。
 *   4. 下载凭证 = HMAC 签名 token，5 分钟有效、一次性消费（内存 nonce 去重）。
 *   5. RESOURCE_ADMIN_TOKEN 必须显式配置，未配置时服务拒绝启动（见 assertAdminToken）。
 *
 * 身份：优先 Bearer token（权威），兼容现有前端显式传 userId。
 */
import express from 'express'
import {
  createResource, listResources, listMyResources, getResource, getResourceMeta, reviewResource,
  creatorStats, creatorEarnings, downloadAndSettle, isResourceConfigured,
  rejectResourceWithRefund, listAdminResources,
  SELLER_SHARE_RATE,
} from './resourceStore.js'
import { mkdir, writeFile, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto'

// ★ 安全目录：绝不能落在 Nginx root (/var/www/huqiyunshiai) 之下
const UPLOAD_DIR = process.env.RESOURCE_UPLOAD_DIR || '/var/teacher-api/resource-files'
const UPLOAD_URL_PREFIX = '/resource-files' // 仅为兼容历史数据保留的标识前缀，不再对外暴露
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const DOWNLOAD_TOKEN_TTL_MS = 5 * 60 * 1000

/**
 * ★ 启动强制检查：管理员 token 必须显式配置，禁止任何默认值兜底。
 * 未配置 → 直接 process.exit(1)，杜绝"带默认值上线"。
 * 注意：必须在 registerResourceRoutes() 内调用（dotenv 加载完成之后），
 *       不能在模块顶层调用，否则 ESM 静态 import 提升会让检查早于 dotenv。
 */
function assertAdminToken() {
  const token = String(process.env.RESOURCE_ADMIN_TOKEN || '').trim()
  if (!token || token.length < 16) {
    console.error('')
    console.error('╔══════════════════════════════════════════════════════════════╗')
    console.error('║ [FATAL] RESOURCE_ADMIN_TOKEN 未配置或强度不足               ║')
    console.error('║ 服务拒绝启动：请在 .env.local 配置至少 16 位的随机 token    ║')
    console.error('║ 生成方式：openssl rand -hex 24                             ║')
    console.error('║ 警告：绝不允许使用代码默认值上线（防止审核接口被裸调）       ║')
    console.error('╚══════════════════════════════════════════════════════════════╝')
    console.error('')
    process.exit(1)
  }
  return token
}

/**
 * ★ 2026-11-27 IDOR 加固：身份一律来自 Bearer token，绝不再信任 body/query.userId。
 * 仅"我的资源/收益/下载/上传"等需要身份的接口调用此函数；公开列表/详情不调用。
 */
async function resolveUserId(req, res) {
  const { resolveIdentity } = await import('./identityGuard.js')
  const identity = await resolveIdentity(req, res)
  if (!identity) return null
  return identity.id
}

/** ★ 校验请求身份是否等于资源所有者，不一致直接 403 */
async function assertResourceOwner(req, res, ownerId) {
  const { resolveIdentity, assertOwner } = await import('./identityGuard.js')
  const identity = await resolveIdentity(req, res)
  if (!identity) return false
  return assertOwner(req, res, identity, ownerId)
}

function errResponse(res, err) {
  const message = err instanceof Error ? err.message : String(err)
  const status = err?.status || 500
  console.error('[resource]', message)
  return res.status(status).json({ success: false, message })
}

/** 把历史 fileUrl 归一为安全文件名：只取 basename，杜绝 ../ 路径穿越 */
function safeFileName(fileUrl) {
  const raw = String(fileUrl || '')
  const name = path.basename(raw)
  if (!name || name === '.' || name === '..' || name.includes('..') || name.includes('/') || name.includes('\\')) return null
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name)) return null
  return name
}

/** 上传免责协议（与前端弹窗文案逐字一致，后端二次强校验 + 留痕） */
export const LICENSE_TEXT =
  '本人保证对该资料拥有完整版权，且资料中无水印及第三方商业 Logo。若因侵权引发纠纷，由本人承担全部法律责任。'

function assertLicenseAccepted(body) {
  if (body?.licenseAccepted !== true && body?.licenseAccepted !== 'true') {
    throw Object.assign(new Error('请先阅读并勾选版权免责协议'), { status: 400 })
  }
  return {
    licenseAccepted: true,
    licenseText: String(body.licenseText || LICENSE_TEXT).slice(0, 500),
  }
}

function settleErrorStatus(code) {
  return code === 'INSUFFICIENT_CREDITS' ? 402
    : code === 'OWN_RESOURCE' || code === 'NOT_APPROVED' ? 403
      : code === 'NOT_FOUND' ? 404 : 400
}

export function registerResourceRoutes(app) {
  // ★ 启动即校验（dotenv 已在 server.js 顶层完成）
  const ADMIN_TOKEN = assertAdminToken()
  // 下载 token 的 HMAC 密钥由管理员 token 派生，避免再引入一个必配环境变量
  const SIGNING_SECRET = createHmac('sha256', ADMIN_TOKEN).update('ugc-download-v1').digest()
  const usedNonces = new Map() // nonce -> expMs，一次性消费

  function isAdmin(req) {
    const supplied = String(req.headers?.['x-admin-token'] || req.body?.adminToken || '')
    if (!supplied) return false
    const a = Buffer.from(supplied)
    const b = Buffer.from(ADMIN_TOKEN)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  /** Admin Token 或管理员登录态（管理端页面用 Bearer） */
  async function isAdminRequest(req) {
    if (isAdmin(req)) return true
    try {
      const mod = await import('./adminRiskStore.js')
      return await mod.isAdminRequest(req)
    } catch { return false }
  }

  /** 生成 5 分钟一次性下载凭证 */
  function signDownload(resourceId, userId) {
    const payload = Buffer.from(JSON.stringify({
      r: String(resourceId), u: String(userId),
      e: Date.now() + DOWNLOAD_TOKEN_TTL_MS, n: randomUUID(),
    })).toString('base64url')
    const sig = createHmac('sha256', SIGNING_SECRET).update(payload).digest('base64url')
    return `${payload}.${sig}`
  }

  /** 校验并消费下载凭证；验签失败/过期/重放均返回 null */
  function verifyDownload(token) {
    const parts = String(token || '').split('.')
    if (parts.length !== 2) return null
    const [payload, sig] = parts
    const expect = createHmac('sha256', SIGNING_SECRET).update(payload).digest('base64url')
    const a = Buffer.from(sig)
    const b = Buffer.from(expect)
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null
    let p
    try { p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return null }
    if (!p?.r || !p?.u || !p?.n || !p?.e) return null
    const exp = Number(p.e)
    if (!Number.isFinite(exp) || exp < Date.now()) return null
    if (usedNonces.has(p.n)) return null
    usedNonces.set(p.n, exp)
    if (usedNonces.size > 3000) {
      const now = Date.now()
      for (const [k, v] of usedNonces) if (v < now) usedNonces.delete(k)
    }
    return { resourceId: String(p.r), userId: String(p.u) }
  }

  function downloadUrlFor(resourceId, userId) {
    const token = signDownload(resourceId, userId)
    return `/api/resources/download/${encodeURIComponent(String(resourceId))}?token=${encodeURIComponent(token)}`
  }

  /** 鉴权通过后，由 Node 读取文件流返回（前端永远拿不到静态 URL） */
  async function streamResourceFile(res, resource) {
    const name = safeFileName(resource.fileUrl)
    if (!name) return res.status(404).json({ success: false, message: '资源文件不存在或路径非法' })
    const abs = path.resolve(UPLOAD_DIR, name)
    if (path.dirname(abs) !== path.resolve(UPLOAD_DIR)) {
      return res.status(403).json({ success: false, message: '非法文件路径' })
    }
    let st
    try { st = await stat(abs) } catch {
      return res.status(404).json({ success: false, message: '资源文件尚未就绪（请联系上传者）' })
    }
    if (!st.isFile()) return res.status(404).json({ success: false, message: '资源文件不存在' })

    const ext = path.extname(name).slice(1).toLowerCase()
      || String(resource.fileType || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin'
    const safeTitle = String(resource.title || 'resource')
      .replace(/[^\w\u4e00-\u9fa5.-]/g, '_').slice(0, 80)
    const encoded = encodeURIComponent(`${safeTitle}.${ext}`)
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Disposition', `attachment; filename="download.${ext}"; filename*=UTF-8''${encoded}`)
    res.setHeader('Content-Length', String(st.size))
    res.setHeader('Cache-Control', 'no-store, private')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    await new Promise((resolve, reject) => {
      const stream = createReadStream(abs)
      stream.on('error', reject)
      stream.on('end', resolve)
      stream.pipe(res)
    })
  }

  // 健康检查 + 分账规则（前端展示用）
  app.get('/api/resources/health', (_req, res) => {
    return res.json({
      success: true, backend: 'pg-local-resource', configured: isResourceConfigured(),
      sellerShareRate: SELLER_SHARE_RATE, platformFeeRate: 1 - SELLER_SHARE_RATE,
      secureDownload: true, uploadDirOutsideWebRoot: !UPLOAD_DIR.startsWith('/var/www/'),
    })
  })

  app.get('/api/resources', async (req, res) => {
    try {
      const result = await listResources(req.query)
      // ★ 不向公开列表泄露 fileUrl（避免猜路径绕过）
      return res.json({
        success: true,
        ...result,
        items: result.items.map(({ fileUrl, ...rest }) => rest),
      })
    } catch (e) { return errResponse(res, e) }
  })

  app.get('/api/resources/mine', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const items = await listMyResources(userId, req.query?.status)
      return res.json({ success: true, items })
    } catch (e) { return errResponse(res, e) }
  })

  app.get('/api/resources/creator-stats', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const stats = await creatorStats(userId)
      return res.json({ success: true, stats })
    } catch (e) { return errResponse(res, e) }
  })

  app.get('/api/resources/creator-earnings', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const items = await creatorEarnings(userId, req.query?.limit)
      return res.json({ success: true, items })
    } catch (e) { return errResponse(res, e) }
  })

  // ★ 鉴权下载：必须在 /api/resources/:id 之前注册（Express 按序匹配）
  app.get('/api/resources/download/:id', async (req, res) => {
    try {
      const token = String(req.query.token || '')
      let userId = null
      if (token) {
        // 签名凭证路径：扣费已在 POST download 时完成，token 5 分钟一次性有效
        const v = verifyDownload(token)
        if (!v || v.resourceId !== String(req.params.id)) {
          return res.status(403).json({ success: false, message: '下载链接无效、已过期或已被使用（5 分钟内有效）' })
        }
        userId = v.userId
      } else {
        // 兼容路径：直接走分账（refId 幂等，重复请求不重复扣分）
        userId = await resolveUserId(req, res)
        if (!userId) return
        const refId = String(req.query.refId || req.headers?.['x-wallet-ref'] || '')
        const settled = await downloadAndSettle({
          resourceId: req.params.id, buyerId: userId, refId,
        })
        if (!settled.ok) {
          return res.status(settleErrorStatus(settled.code)).json({ success: false, ...settled })
        }
      }

      const meta = await getResourceMeta(req.params.id)
      if (!meta) return res.status(404).json({ success: false, message: '资源不存在' })
      if (meta.status !== 'approved') return res.status(403).json({ success: false, message: '资源尚未上架' })
      await streamResourceFile(res, meta)
    } catch (e) {
      if (!res.headersSent) return errResponse(res, e)
      console.error('[resource stream]', e)
      res.destroy(e)
    }
  })

  /** 为已购资源换发下载 URL（前端 token 过期时用户主动刷新，不重复扣分） */
  app.post('/api/resources/download-url', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const resourceId = String(req.body?.resourceId || '')
      if (!resourceId) return res.status(400).json({ success: false, message: '缺少 resourceId' })
      const meta = await getResourceMeta(resourceId)
      if (!meta) return res.status(404).json({ success: false, message: '资源不存在' })
      // 仅当该买家确实拥有有效下载记录时才换发（防未付费白嫖）
      const { hasDownloaded } = await import('./resourceStore.js')
      const owned = await hasDownloaded(resourceId, userId)
      if (!owned) return res.status(403).json({ success: false, message: '未购买该资源，请先下载' })
      return res.json({ success: true, downloadUrl: downloadUrlFor(resourceId, userId) })
    } catch (e) { return errResponse(res, e) }
  })

  // 详情放在动态 :id 之前需谨慎——Express 按顺序匹配，静态路径已注册在上方
  app.get('/api/resources/:id', async (req, res) => {
    try {
      const r = await getResource(req.params.id)
      if (!r) return res.status(404).json({ success: false, message: '资源不存在' })
      if (r._notPublic) return res.status(403).json({ success: false, message: '资源尚未上架' })
      const { fileUrl, ...safe } = r
      return res.json({ success: true, resource: safe })
    } catch (e) { return errResponse(res, e) }
  })

  app.post('/api/resources', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const license = assertLicenseAccepted(req.body)
      const input = { ...(req.body || {}), ...license, uploaderId: userId }
      const resource = await createResource(input)
      return res.json({
        success: true, resource,
        message: '上传成功，版权承诺已留痕，通过审核后将出现在教研资源库',
      })
    } catch (e) { return errResponse(res, e) }
  })

  /**
   * 带文件落盘的上传：流式二进制 → 磁盘（web root 之外）→ ai_reviewing → 异步 AI 初审
   *
   * 新链路（默认）：POST body = 原始文件字节（application/octet-stream），
   *   元数据放 x-resource-meta 请求头（URI 编码 JSON）。全程无 base64，无 1.33x 膨胀。
   * 旧链路（兼容）：JSON body { fileBase64, fileName, ...meta }，仅供老客户端过渡。
   */
  const rawFileParser = express.raw({ type: 'application/octet-stream', limit: '60mb' })
  app.post('/api/resources/upload-file', rawFileParser, async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return

      let buf = null
      let meta = {}
      let fileName = ''
      if (Buffer.isBuffer(req.body)) {
        buf = req.body
        try {
          const rawMeta = String(req.headers['x-resource-meta'] || '')
          meta = rawMeta ? JSON.parse(decodeURIComponent(rawMeta)) : {}
        } catch {
          return res.status(400).json({ success: false, message: '上传元数据格式错误' })
        }
        fileName = String(meta.fileName || '')
      } else if (req.body && typeof req.body === 'object') {
        // 兼容旧 base64 客户端
        const { fileBase64, fileName: legacyName, ...legacyMeta } = req.body
        if (fileBase64) {
          buf = Buffer.from(String(fileBase64), 'base64')
          meta = legacyMeta
          fileName = String(legacyName || '')
        }
      }

      const license = assertLicenseAccepted(meta)
      delete meta.fileName
      if (!fileName) {
        return res.status(400).json({ success: false, message: '缺少文件名' })
      }
      if (!buf || !buf.length || buf.length > MAX_UPLOAD_BYTES) {
        return res.status(400).json({ success: false, message: '文件为空或超过 50MB' })
      }
      const ext = path.extname(String(fileName)).toLowerCase().slice(0, 10) || ''
      const safeExt = /^\.[a-z0-9]+$/.test(ext) ? ext : ''
      const savedName = `${randomUUID()}${safeExt}`
      await mkdir(UPLOAD_DIR, { recursive: true })
      await writeFile(path.join(UPLOAD_DIR, savedName), buf, { mode: 0o600 })
      const fileUrl = `${UPLOAD_URL_PREFIX}/${savedName}`
      const resource = await createResource({
        ...meta, ...license, uploaderId: userId,
        status: 'ai_reviewing',
        fileUrl,
        fileType: meta.fileType || safeExt.replace('.', '').toUpperCase() || 'FILE',
        fileSize: buf.length,
      })
      // 极速体验：上传立即返回，AI 安检在后台进行，结果到「我的空间」查看
      const { fireAndForgetAudit } = await import('./resourceAuditService.js')
      fireAndForgetAudit(resource.id, UPLOAD_DIR)
      const { fileUrl: _hidden, ...safeResource } = resource
      return res.json({
        success: true, resource: safeResource,
        message: '上传成功！AI 安检中，通常几秒内完成；结果可在「我的空间」查看',
      })
    } catch (e) { return errResponse(res, e) }
  })

  // 后台一键审核：需 x-admin-token（token 来自 .env.local，启动时强制校验）
  app.post('/api/resources/:id/review', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无审核权限（需 Admin Token 或管理员登录态）' })
      }
      const status = String(req.body?.status || 'approved')
      const resource = await reviewResource(req.params.id, status)
      return res.json({ success: true, resource, message: `已更新为 ${status}` })
    } catch (e) { return errResponse(res, e) }
  })

  /** 一键驳回 + 全额退还买家积分（需 Admin Token） */
  app.post('/api/resources/:id/reject', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无风控权限（需 Admin Token 或管理员登录态）' })
      }
      const reason = String(req.body?.reason || '管理员风控驳回')
      const result = await rejectResourceWithRefund(req.params.id, reason)
      return res.json({
        success: true, ...result,
        message: `资源已下架，已向 ${result.refundedCount} 位买家退还 ${result.refundedCredits} 积分`,
      })
    } catch (e) { return errResponse(res, e) }
  })

  /** 重跑 AI 初审（需 Admin Token）：人工申诉/AI 误判时使用 */
  app.post('/api/resources/:id/audit', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无审核权限（需 Admin Token 或管理员登录态）' })
      }
      const { auditResourceById } = await import('./resourceAuditService.js')
      const result = await auditResourceById(req.params.id, { uploadDir: UPLOAD_DIR })
      return res.json({ success: result.verdict !== 'manual' || !!result.reason, ...result })
    } catch (e) { return errResponse(res, e) }
  })

  /** 管理端资源风控列表（需 Admin Token）——放在 /api/resources/:id 之前已注册，路径不冲突 */
  app.get('/api/resources/admin/list', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无风控权限（需 Admin Token 或管理员登录态）' })
      }
      const result = await listAdminResources(req.query)
      return res.json({
        success: true, ...result,
        items: result.items.map(({ fileUrl, ...rest }) => rest),
      })
    } catch (e) { return errResponse(res, e) }
  })

  // 下载 + 分账（原子事务）；返回一次性鉴权下载 URL，不再返回静态 fileUrl
  app.post('/api/resources/:id/download', async (req, res) => {
    try {
      const userId = await resolveUserId(req, res)
      if (!userId) return
      const refId = String(req.body?.refId || req.headers?.['x-wallet-ref'] || '')
      const result = await downloadAndSettle({
        resourceId: req.params.id, buyerId: userId, refId,
      })
      if (!result.ok) {
        return res.status(settleErrorStatus(result.code)).json({ success: false, ...result })
      }
      // ★ 只返回签名下载 URL，绝不返回 fileUrl
      const { fileUrl, ...safeResource } = (result.resource || {})
      return res.json({
        success: true, ...result,
        resource: safeResource,
        downloadUrl: downloadUrlFor(req.params.id, userId),
      })
    } catch (e) { return errResponse(res, e) }
  })
}
