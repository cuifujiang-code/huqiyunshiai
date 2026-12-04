import { postApiJson } from './postApiJson'
import { supabase } from './supabase'

function adminApiUrl(path: string) {
  const normalized = path.replace(/^\//, '')
  return `/api/admin/${normalized}`
}

async function getAccessToken(): Promise<string> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('请先登录管理员账号')
  return token
}

async function adminRequest<T>(
  path: string,
  body: unknown,
  label: string,
  method: 'GET' | 'POST' | 'PUT' = 'GET',
) {
  const token = await getAccessToken()
  const r = await postApiJson<T>(adminApiUrl(path), body, label, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 30000,
  })
  if (r.kind === 'success') return r.data
  throw new Error(r.kind === 'fallback' ? r.reason : `${label}失败`)
}

export interface AdminStats {
  totalUsers: number
  todayNew: number
  todayRevenueCents: number
  todayRevenueYuan: string
}

export interface AdminUserRow {
  id: string
  phone: string
  phoneMasked: string
  role: string
  created_at: string
  membership_type: string
  expires_at: string | null
  subscription_start: string | null
}

export async function fetchAdminStats() {
  const data = await adminRequest<{ success: boolean; stats: AdminStats }>(
    'stats',
    null,
    '管理统计',
    'GET',
  )
  if (!data.success) throw new Error('加载统计失败')
  return data.stats
}

export async function fetchAdminUsers(params: {
  page?: number
  pageSize?: number
  keyword?: string
}) {
  const qs = new URLSearchParams()
  qs.set('page', String(params.page ?? 1))
  qs.set('pageSize', String(params.pageSize ?? 20))
  if (params.keyword?.trim()) qs.set('keyword', params.keyword.trim())

  const data = await adminRequest<{
    success: boolean
    items: AdminUserRow[]
    total: number
    page: number
    pageSize: number
  }>(`users?${qs}`, null, '用户列表', 'GET')

  if (!data.success) throw new Error('加载用户列表失败')
  return data
}

export async function setUserMembershipExpiry(
  userId: string,
  expiresAt: string | null,
  membershipType?: string,
) {
  const data = await adminRequest<{ success: boolean; message?: string }>(
    `users/${userId}/membership`,
    { expiresAt, membershipType },
    '更新会员',
    'PUT',
  )
  if (!data.success) throw new Error('更新会员失败')
  return data
}

export async function giftUserMembershipDays(
  userId: string,
  days: number,
  membershipType?: string,
) {
  const data = await adminRequest<{ success: boolean; message?: string }>(
    `users/${userId}/gift-days`,
    { days, membershipType },
    '赠送会员',
    'POST',
  )
  if (!data.success) throw new Error('赠送失败')
  return data
}

/**
 * 风控请求：管理员 Bearer 登录态 或 服务端 Admin Token（两者取其一即可）
 * 这样即使线上尚未创建 role=admin 的账号，管理员也能凭 .env.local 的 token 使用风控后台。
 */
async function riskRequest<T>(path: string, body: unknown, label: string, method: 'GET' | 'POST') {
  let token = ''
  try {
    const { data } = await supabase.auth.getSession()
    token = data.session?.access_token || ''
  } catch { /* 未登录时用 Admin Token */ }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const adminToken = localStorage.getItem('resource_admin_token') || ''
  if (adminToken) headers['x-admin-token'] = adminToken
  const r = await postApiJson<T>(adminApiUrl(path), body, label, { method, headers, timeoutMs: 30000 })
  if (r.kind === 'success') return r.data
  throw new Error(r.kind === 'fallback' ? r.reason : `${label}失败`)
}

/** 风控：封禁 / 解封用户（需管理员登录态或 x-admin-token） */
export async function banUser(userId: string, banned: boolean, reason = '') {
  const data = await riskRequest<{
    success: boolean; message?: string; user?: { id: string; is_banned: boolean }
  }>('ban-user', { userId, banned, reason }, banned ? '封禁用户' : '解封用户', 'POST')
  if (!data.success) throw new Error(data.message || '风控操作失败')
  return data
}

/** 质检：黄金测试集最近一次裸考结果 */
export interface QualityAgentRate { pass?: number; total?: number; pct?: number | null }
export interface QualityRow {
  case_id: string
  category: string
  parse: boolean | null
  layout: boolean | null
  draw: boolean | 'skip' | null
  parse_checks?: Array<{ key: string; label: string; pass: boolean; detail: string }>
  layout_checks?: Array<{ key: string; label: string; pass: boolean; detail: string }>
  draw_checks?: Array<{ key: string; label: string; pass: boolean; detail: string }>
}
export interface QualityReport {
  available: boolean
  message?: string
  generated_at?: string | null
  total_cases?: number
  overall_pass?: number
  agents?: { parse?: QualityAgentRate; layout?: QualityAgentRate; draw?: QualityAgentRate }
  rows?: QualityRow[]
}

export async function fetchQualityReport() {
  return riskRequest<QualityReport & { success: boolean; message?: string }>('quality-report', null, '质量报告', 'GET')
}

/** 指挥官：实时指标大屏 */
export interface CommanderMetrics {
  date: string
  totalTasks: number
  success: number
  needManual: number
  critical?: number
  autoFixCount: number
  deliveryRate: number
  running: number
}

/** 终身学习记忆库统计 */
export interface MemoryStats {
  total: number
  reused: number
  byType: Array<{ task_type: string; total: number; reused: number }>
}
export async function fetchMemoryStats() {
  return riskRequest<{ success: boolean; memory: MemoryStats }>('commander/memory', null, '记忆库', 'GET')
}
export async function fetchCommanderMetrics() {
  return riskRequest<{ success: boolean; metrics: CommanderMetrics }>('commander/metrics', null, '调度指标', 'GET')
}

/** 指挥官：任务实时总线 */
export interface CommanderLogItem { at: string; node: string; message: string; strategy?: string; verdict?: string }
export interface CommanderThought { at: string; stage: string; message: string; sources?: string[] }
export interface CommanderTask {
  taskId: string
  agentType: string
  caseId: string
  status: 'running' | 'success' | 'need_manual' | 'critical' | 'aborted'
  node: string
  attempt: number
  maxFix: number
  autoFixCount: number
  live: string
  startedAt: string
  updatedAt: string
  qaVerdict?: string | null
  error?: string | null
  logs: CommanderLogItem[]
  thoughts?: CommanderThought[]
}
export async function fetchCommanderTasks(limit = 50) {
  return riskRequest<{ success: boolean; tasks: CommanderTask[] }>(`commander/tasks?limit=${limit}`, null, '任务总线', 'GET')
}

/** 指挥官：强制终止任务 */
export async function abortCommanderTask(taskId: string) {
  return riskRequest<{ success: boolean; aborted: boolean }>('commander/abort', { taskId }, '终止任务', 'POST')
}

/** 风控：已封禁用户列表 */
export async function fetchBannedUsers() {
  const data = await riskRequest<{
    success: boolean; users: Array<{ id: string; phone: string; role: string; ban_reason: string; banned_at: string }>
  }>('banned-users', null, '封禁列表', 'GET')
  if (!data.success) throw new Error('加载封禁列表失败')
  return data.users
}
