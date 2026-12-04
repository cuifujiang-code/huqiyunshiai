/**
 * 会员 API 客户端
 *
 * ⚠️ 硬性约束：
 *   - 会员状态只能由后端 /api/membership/status 返回（本地 PostgreSQL），前端不做权限计算。
 *   - 本地 localStorage 不参与任何权益判定；本模块只负责发请求、带 Bearer、读结果。
 *   - 开通会员只能创建服务端订单，由支付网关验签回调后后端落库生效；前端无激活接口。
 */
import { buildTeacherRootApiUrl } from './apiBase'
import type { MembershipStatus } from '../types/membership'

export interface QuotaBucket {
  allowed: boolean
  remaining: number | null
  limit: number | null
  used: number
  reason: string
}

export interface MembershipQuota {
  userId: string
  role: string
  membershipType: string
  expiresAt: string | null
  exam: QuotaBucket
  diagnosis: QuotaBucket
}

const TOKEN_KEY = 'huaqi.auth.token'

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  try {
    const token = localStorage.getItem(TOKEN_KEY)
    if (token) headers.Authorization = `Bearer ${token}`
  } catch { /* 隐私模式忽略；服务端会返回 401 */ }
  return headers
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(buildTeacherRootApiUrl(path), {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers || {}) },
    cache: 'no-store',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.success === false) {
    const err = new Error(data?.message || data?.error || `会员接口失败（HTTP ${res.status}）`) as Error & {
      code?: string
      status?: number
    }
    err.code = data?.code
    err.status = res.status
    throw err
  }
  return data as T
}

/** ★ 页面启动时必须调用：拉取后端权威会员状态 */
export async function fetchMembershipStatus(): Promise<MembershipStatus> {
  const data = await request<{ status: MembershipStatus }>('membership/status')
  return data.status
}

/** 查询额度（只读） */
export async function fetchMembershipQuota(userId: string, role: string): Promise<MembershipQuota> {
  const q = `?userId=${encodeURIComponent(userId)}&role=${encodeURIComponent(role)}`
  const data = await request<{ quota: MembershipQuota }>(`membership/quota${q}`)
  return data.quota
}

/** 扣减额度（服务端校验并扣减） */
export async function consumeMembershipQuota(
  userId: string,
  role: string,
  kind: 'exam' | 'diagnosis',
  refId?: string,
): Promise<MembershipQuota> {
  const data = await request<{ quota: MembershipQuota }>('membership/consume', {
    method: 'POST',
    body: JSON.stringify({ userId, role, kind, refId: refId || undefined }),
  })
  return data.quota
}

/** AI 生成失败时原路冲正额度（服务端按 consumeRefId 幂等） */
export async function refundMembershipQuota(
  userId: string,
  consumeRefId: string,
  reason = 'AI 生成失败 · 额度原路返还',
): Promise<MembershipQuota> {
  if (!consumeRefId) throw new Error('缺少 consumeRefId，无法冲正额度')
  const data = await request<{ quota: MembershipQuota }>('membership/refund', {
    method: 'POST',
    body: JSON.stringify({ userId, consumeRefId, reason }),
  })
  return data.quota
}

export interface MembershipCheckout {
  orderNo: string
  mode: 'wechat' | 'alipay' | 'unconfigured'
  message: string
  priceCents: number
}

/** 开始开通/续费：只创建服务端订单，金额由服务端套餐表决定 */
export async function createMembershipOrder(
  planId: string,
  channel: 'wechat' | 'alipay',
): Promise<MembershipCheckout> {
  const data = await request<{
    success: boolean
    message?: string
    orderNo?: string
    order?: { order_no?: string }
    payParams?: { mode?: string; message?: string }
    plan?: { priceCents?: number }
  }>('payment/orders', {
    method: 'POST',
    body: JSON.stringify({ planId, channel, role: '' }),
  })
  const mode = data.payParams?.mode
  return {
    orderNo: String(data.orderNo || data.order?.order_no || ''),
    mode: mode === 'wechat' || mode === 'alipay' ? mode : 'unconfigured',
    message: String(data.payParams?.message || data.message || ''),
    priceCents: Number(data.plan?.priceCents || 0),
  }
}

/** 支付后轮询订单状态；只有服务端验签回调入账后才返回 paid */
export async function getMembershipOrderStatus(orderNo: string): Promise<{
  orderNo: string
  status: 'pending' | 'paid' | 'cancelled' | 'failed'
  paidAt: string | null
  planId: string
}> {
  const data = await request<{
    order: { order_no?: string; status: string; paid_at?: string | null; plan_id?: string }
  }>(`wallet/orders/${encodeURIComponent(orderNo)}/status`)
  return {
    orderNo: String(data.order.order_no || orderNo),
    status: data.order.status as 'pending' | 'paid' | 'cancelled' | 'failed',
    paidAt: data.order.paid_at || null,
    planId: String(data.order.plan_id || ''),
  }
}
