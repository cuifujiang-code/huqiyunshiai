/**
 * 管理员风控 API
 *
 * POST /api/admin/ban-user   封禁 / 解封用户（需 Admin Token）
 * GET  /api/admin/banned-users  被封禁用户列表（需 Admin Token）
 *
 * Admin Token 双通道：x-admin-token（服务端 .env.local）或 role=admin 的 Bearer 会话。
 */
import { isAdminRequest, setUserBanned, ensureRiskColumns } from './adminRiskStore.js'

function errResponse(res, err) {
  const message = err instanceof Error ? err.message : String(err)
  console.error('[admin-risk]', message)
  return res.status(err?.status || 500).json({ success: false, message })
}

export function registerAdminRiskRoutes(app) {
  // 启动自愈：迁移 042 未跑时尝试补列（无权限则跳过）
  void ensureRiskColumns().catch(() => {})

  app.post('/api/admin/ban-user', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无风控权限（需 Admin Token 或管理员登录态）' })
      }
      const userId = String(req.body?.userId || '')
      if (!userId) return res.status(400).json({ success: false, message: '缺少 userId' })
      const banned = req.body?.banned === undefined ? true : req.body.banned
      const reason = String(req.body?.reason || '')
      const user = await setUserBanned({ userId, banned, reason })
      return res.json({
        success: true, user,
        message: user.is_banned ? `已封禁用户 ${user.id}：${reason || '风控处置'}` : `已解封用户 ${user.id}`,
      })
    } catch (e) { return errResponse(res, e) }
  })

  app.get('/api/admin/banned-users', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无风控权限（需 Admin Token 或管理员登录态）' })
      }
      const { listBannedUsers } = await import('./adminRiskStore.js')
      return res.json({ success: true, users: await listBannedUsers() })
    } catch (e) { return errResponse(res, e) }
  })
}
