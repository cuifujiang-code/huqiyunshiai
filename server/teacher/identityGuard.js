/**
 * 统一身份解析与所有权校验（2026-11-27 IDOR 加固）
 *
 * 背景：原代码各处 `await import('../authLocal.js')` 在 server/ 根结构下
 *       解析到不存在的 server/authLocal.js，异常被 catch 吞掉后完全信任
 *       客户端传入的 userId → 全面 IDOR。本模块用运行时探测（与
 *       adminRiskStore.authLocalHref 一致）解决双目录路径差异，并提供
 *       严格身份解析：带 Bearer 必须有效，token 中的 uid 是唯一权威身份。
 *
 * 用法：
 *   const { resolveIdentity, assertOwner } = await import('./identityGuard.js')
 *   const identity = await resolveIdentity(req, res)   // 失败已回 401，返回 null
 *   if (!identity) return
 *   if (!assertOwner(req, res, identity, resourceOwnerId)) return  // 不一致回 403
 */
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 运行时探测 authLocal.js 真实位置（双目录结构） */
export function authLocalHref() {
  const here = fileURLToPath(import.meta.url)
  const candidates = [
    new URL('./../authLocal.js', pathToFileURL(here)),            // teacher-api/server/teacher/ → server/authLocal.js
    new URL('./../../authLocal.js', pathToFileURL(here)),         // server/teacher/ → server/authLocal.js
    new URL('./../../teacher-api/server/authLocal.js', pathToFileURL(here)), // server/teacher/ → teacher-api/server/authLocal.js
  ]
  const found = candidates.find((u) => existsSync(fileURLToPath(u)))
  return (found || candidates[0]).href
}

/**
 * 严格解析请求身份。
 * - 带 Bearer：必须验签有效，token 中的 uid 为权威身份；无效 → 401。
 * - 不带 Bearer：按 allowAnonymous 决定。默认 false → 401（杜绝伪造 userId）。
 * @returns {Promise<{id:string, role:string, isBanned:boolean}|null>}
 */
export async function resolveIdentity(req, res, { allowAnonymous = false } = {}) {
  const h = String(req.headers?.authorization || '')
  if (h.startsWith('Bearer ')) {
    try {
      const mod = await import(authLocalHref())
      const authLocal = mod.resolveSession ? mod : mod.default
      const resolved = await authLocal.resolveSession(h.slice(7).trim())
      if (resolved?.user?.id) {
        return {
          id: String(resolved.user.id),
          role: String(resolved.user.role || ''),
          isBanned: !!resolved.user.is_banned,
        }
      }
    } catch (e) {
      console.warn('[identityGuard] Bearer 解析失败:', e?.message || e)
    }
    res?.status(401).json({ success: false, code: 'INVALID_TOKEN', message: '登录态无效或已过期，请重新登录' })
    return null
  }
  if (!allowAnonymous) {
    res?.status(401).json({ success: false, code: 'LOGIN_REQUIRED', message: '请先登录' })
    return null
  }
  return null
}

/**
 * 所有权校验：identity.id 必须等于 ownerId，否则 403。
 * @returns {boolean} true=通过；false=已回 403，调用方应立即 return
 */
export function assertOwner(req, res, identity, ownerId) {
  const owner = String(ownerId ?? '')
  if (!identity || !owner || identity.id !== owner) {
    res?.status(403).json({
      success: false, code: 'FORBIDDEN',
      message: '无权访问：当前登录用户与资源所有者不一致',
    })
    return false
  }
  return true
}

/** 管理员判定（Bearer 管理员角色 或 x-admin-token），与既有 adminRiskStore 语义一致 */
export async function isAdmin(req) {
  const supplied = String(req.headers?.['x-admin-token'] || req.body?.adminToken || '')
  if (supplied) {
    try {
      const mod = await import('./adminRiskStore.js')
      if (await mod.isAdminRequest(req)) return true
    } catch { /* 落到 Bearer 判定 */ }
  }
  const h = String(req.headers?.authorization || '')
  if (h.startsWith('Bearer ')) {
    try {
      const mod = await import(authLocalHref())
      const authLocal = mod.resolveSession ? mod : mod.default
      const resolved = await authLocal.resolveSession(h.slice(7).trim())
      if (resolved?.user?.role === 'admin') return true
    } catch { /* 无效 token 不计为管理员 */ }
  }
  return false
}

export default { authLocalHref, resolveIdentity, assertOwner, isAdmin }
