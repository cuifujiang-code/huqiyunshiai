/**
 * 全站统一中文报错：把英文技术异常翻译成用户能看懂、能行动的话。
 * 后端已返回中文消息时原样保留（截断防刷屏）。
 */
export function friendlyError(e: any, fallback = '操作失败，请稍后重试'): string {
  const raw = String(e?.message || e || '').trim()
  if (!raw) return fallback
  if (/network|failed to fetch|ECONNRESET|ECONNREFUSED|timeout|超时/i.test(raw)) {
    return '网络连接不稳定，请检查网络后重试'
  }
  if (/401|unauthorized|token expired|请重新登录/i.test(raw)) {
    return '登录状态已过期，请重新登录后再试'
  }
  if (/403|forbidden|permission/i.test(raw)) {
    return '没有权限执行该操作，请确认账号身份'
  }
  if (/404|not found/i.test(raw)) {
    return '数据不存在或已被删除，请刷新后重试'
  }
  if (/409|conflict/i.test(raw)) {
    return '数据已在其他页面更新，请刷新后再操作'
  }
  if (/500|502|503|internal server error/i.test(raw)) {
    return '服务器暂时不可用，请稍后再试'
  }
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw.slice(0, 160)
  return fallback
}
