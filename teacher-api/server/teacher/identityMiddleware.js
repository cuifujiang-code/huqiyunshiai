/**
 * 全局身份收口中间件（第二阶段 · 模块一）
 *
 * 设计目标：
 *  1. 业务 handler 不再信任 body/query 里的 userId / teacherId / studentId。
 *     中间件从 Bearer Token 解析出权威身份，直接覆盖这些字段，handler 一行不改。
 *  2. 默认严格模式：受保护接口无有效 Bearer → 401，绝不降级为客户端自报身份。
 *  3. 白名单精确到「路径 + 方法」，放行支付回调 / 健康检查 / 登录注册 / 公开浏览 /
 *     一次性下载凭证 / 内部 worker / Admin Token 通道，避免把系统自己锁死。
 *  4. 复用第一阶段 identityGuard.resolveIdentity 的运行时路径探测，兼容双目录。
 *
 * 注意：本模块只依赖同目录 identityGuard.js，不静态 import ../../authLocal.js，
 * 否则在 server/ 与 teacher-api/server/ 两套结构下必然有一边解析失败。
 */
import { resolveIdentity } from './identityGuard.js'

/** 完全放行的精确路径（与请求方法无关） */
const PUBLIC_EXACT = new Set([
  '/', '/api', '/api/health', '/api/healthz', '/api/favicon.ico',
  '/api/batch/health', '/api/student/ai-health', '/api/wallet/health',
  '/api/resources/health', '/api/wallet/plans',
  '/api/wallet/pay/notify/wechat', '/api/wallet/pay/notify/alipay',
  '/api/payment/notify',
  '/api/batch/worker', '/api/decompose-process', '/api/ai/orchestrate',
  '/api/debug-tasks', '/api/auth/ensure-mock-user',
  '/api/paper/render', '/api/paper/render/health', '/api/paper/diagnose/eval',
])

/** 前缀放行（注意：只放行明确无身份或自带凭证的通道） */
const PUBLIC_PREFIX = [
  '/api/auth/',      // 登录/注册/OTP/会话 — 本身就是颁发 token 的地方
  '/api/admin/',     // 由 x-admin-token 独立鉴权
]

/** GET 公开资源浏览 / 一次性签名下载（凭证在 URL token 里） */
function isPublicGet(pathname, method) {
  if (method !== 'GET' && method !== 'HEAD') return false
  if (pathname === '/api/resources') return true
  if (/^\/api\/resources\/[^/]+$/.test(pathname)) return true
  if (/^\/api\/resources\/download\/[^/]+$/.test(pathname)) return true
  if (/^\/api\/planning\/university-lookup/.test(pathname)) return true
  if (/^\/api\/planning\/routes/.test(pathname)) return true
  // 动态 3D 讲义卡片的签名产物 URL：<img>/<iframe> 无法带 Bearer；
  // 放行到路由层，由 agent 路由做 HMAC 校验，未签名仍会被 401/403 拒绝。
  if (/^\/api\/agent\/artifacts\/[^/]+$/.test(pathname)) return true
  return false
}

/** Admin Token 通道：身份由 x-admin-token 决定，body.userId 是「被操作目标」而非调用者 */
function isAdminChannel(pathname) {
  if (pathname.startsWith('/api/admin/')) return true
  if (pathname.startsWith('/api/resources/admin/')) return true
  if (/^\/api\/resources\/[^/]+\/(review|reject|audit)$/.test(pathname)) return true
  return false
}

/** body.userId / query.userId 表示「目标用户」而非「调用者」的接口，不覆盖 */
function isTargetIdentityRoute(pathname) {
  return pathname.startsWith('/api/admin/')
}

function normalizePath(req) {
  const raw = String(req.originalUrl || req.url || '/')
  const q = raw.indexOf('?')
  return (q >= 0 ? raw.slice(0, q) : raw).replace(/\/+$/, '') || '/'
}

/**
 * Express 中间件：解析 Bearer → 覆盖身份字段 → next()
 * 无 Bearer 的受保护请求直接 401（fail-closed）。
 */
export async function globalIdentityGuard(req, res, next) {
  try {
    const pathname = normalizePath(req)
    const method = String(req.method || 'GET').toUpperCase()

    if (PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIX.some((p) => pathname.startsWith(p))) {
      return next()
    }
    if (isPublicGet(pathname, method)) return next()

    const identity = await resolveIdentity(req, res)
    if (!identity) return // resolveIdentity 已写 401

    req.identity = identity

    // 管理通道：不覆盖 body.userId（那是被封禁/被审核的目标用户）
    if (!isTargetIdentityRoute(pathname) && !isAdminChannel(pathname)) {
      req.body = req.body && typeof req.body === 'object' ? req.body : {}
      // Express 5 的 req.query 是原型 getter，直接赋值不会持久化；显式重定义
      const query = { ...(req.query && typeof req.query === 'object' ? req.query : {}) }
      Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true })

      // 学生/教师/家长三种字段名统一指向同一个权威 id
      for (const key of ['userId', 'user_id', 'teacherId', 'teacher_id', 'studentId', 'student_id']) {
        req.body[key] = identity.id
        query[key] = identity.id
      }
      // 角色同样不允许客户端自报（quotaRoute 曾经靠 body.role=teacher 绕过额度）
      if (pathname.startsWith('/api/membership/')) {
        req.body.role = identity.role
        query.role = identity.role
      }
    }

    return next()
  } catch (e) {
    console.error('[identityMiddleware] 身份解析异常，fail-close：', e?.message || e)
    if (!res.headersSent) {
      return res.status(503).json({
        success: false, code: 'IDENTITY_UNAVAILABLE', message: '身份服务暂不可用，请求已被拦截',
      })
    }
    return next(e)
  }
}

export default globalIdentityGuard
