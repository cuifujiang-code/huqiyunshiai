/**
 * 演示账号 —— 纯本地 PostgreSQL（合规红线版）
 *
 * ⚠️ 已移除 @supabase/supabase-js 与 SUPABASE_SERVICE_ROLE_KEY 依赖。
 *    账号创建/改密复用本地 authLocal（pg 直连），与生产认证链路同一套数据源。
 */
import crypto from 'node:crypto'

export function getVirtualCredentials(phone) {
  const digits = String(phone || '').replace(/\D/g, '').slice(-11)
  const email = `${digits}@localhost`
  const password = `HuaqiMock_${digits}!`
  const formattedPhone = String(phone || '').startsWith('+') ? String(phone) : `+86${digits}`
  return { email, password, digits, formattedPhone }
}

/** 按本地认证库创建或更新演示账号，返回真实数据库 user id */
export async function ensureMockUser(phone, role) {
  const { password, formattedPhone } = getVirtualCredentials(phone)
  const mod = await import('./authLocal.js').catch(() => import('../teacher-api/server/authLocal.js'))
  const authLocal = mod.register ? mod : mod.default
  await authLocal.ensureAuthTables()
  const result = await authLocal.register({
    phone: formattedPhone,
    password,
    role: ['teacher', 'student', 'admin', 'parent'].includes(String(role)) ? String(role) : 'teacher',
  })
  return { userId: result.user.id, created: !!result.isNew }
}
