/** 通知中枢 HTTP 路由（必须在 teacher catch-all 之前注册） */
export function registerNotificationRoutes(app) {
  const mod = import('./notificationStore.js')

  app.all(/^\/api\/notifications$/, async (req, res) => {
    try {
      const store = await mod
      const userId = req.identity?.id
      if (!userId) return res.status(401).json({ success: false, message: '请先登录' })
      if (req.method === 'GET') {
        const q = req.query || {}
        const data = await store.listNotifications(userId, {
          limit: q.limit, offset: q.offset, unreadOnly: q.unreadOnly === '1' || q.unreadOnly === 'true',
        })
        return res.status(200).json({ success: true, ...data })
      }
      return res.status(405).json({ success: false, message: '不支持的请求方式' })
    } catch (e) {
      console.error('[notify] 列表失败', e?.message || e)
      return res.status(500).json({ success: false, message: '通知加载失败，请稍后重试' })
    }
  })

  app.all(/^\/api\/notifications\/unread-count$/, async (req, res) => {
    try {
      const store = await mod
      const userId = req.identity?.id
      if (!userId) return res.status(401).json({ success: false, message: '请先登录' })
      return res.status(200).json({ success: true, count: await store.unreadCount(userId) })
    } catch (e) {
      return res.status(500).json({ success: false, message: '未读数量获取失败' })
    }
  })

  app.all(/^\/api\/notifications\/read$/, async (req, res) => {
    try {
      const store = await mod
      const userId = req.identity?.id
      if (!userId) return res.status(401).json({ success: false, message: '请先登录' })
      if (req.method !== 'POST') return res.status(405).json({ success: false, message: '不支持的请求方式' })
      const updated = await store.markRead(userId, (req.body || {}).ids)
      return res.status(200).json({ success: true, updated, unread: await store.unreadCount(userId) })
    } catch (e) {
      console.error('[notify] 已读失败', e?.message || e)
      return res.status(500).json({ success: false, message: '标记已读失败，请稍后重试' })
    }
  })
}

export default { registerNotificationRoutes }
