/**
 * 支付订单 API（真实网关版）
 *
 * ⚠️ 已彻底删除 mockPayNotify：前端无权伪造支付回调。
 *    创建订单 → 跳转/拉起真实收银台 → 支付服务端验签回调后端 → 前端轮询订单状态。
 */
import { postApiJson } from './postApiJson'
import type { PaymentMethod, PlanId } from '../types/membership'

const TOKEN_KEY = 'huaqi.auth.token'

function authHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem(TOKEN_KEY)
    return token ? { Authorization: `Bearer ${token}` } : {}
  } catch {
    return {}
  }
}

export interface PaymentOrder {
  order_no: string
  status: 'pending' | 'paid' | 'cancelled' | 'failed'
  amount_cents?: number
  plan_id?: string
  [key: string]: unknown
}

export interface CreateOrderResponse {
  success: boolean
  message?: string
  notice?: string
  order?: PaymentOrder
  payParams?: {
    mode: string
    orderNo: string
    message?: string
    mockPayUrl?: string
  }
}

/** 创建待支付订单（金额由服务端套餐表决定，前端传入的 amount 一律忽略） */
export async function createPaymentOrder(params: {
  planId: PlanId
  role: 'teacher' | 'student'
  channel: PaymentMethod
}): Promise<CreateOrderResponse> {
  const r = await postApiJson<CreateOrderResponse>(
    '/api/payment/orders',
    params,
    '创建订单',
    { timeoutMs: 15_000, headers: authHeaders() },
  )
  if (r.kind === 'success') return r.data
  return { success: false, message: r.reason }
}

/** 查询订单状态（只读；只有服务端验签入账后才是 paid） */
export async function getPaymentOrder(orderNo: string): Promise<PaymentOrder | null> {
  const r = await postApiJson<{ success: boolean; order?: PaymentOrder }>(
    `/api/payment/orders/${encodeURIComponent(orderNo)}`,
    null,
    '查询订单',
    { method: 'GET', timeoutMs: 10_000, headers: authHeaders() },
  )
  if (r.kind === 'success' && r.data.success) return r.data.order ?? null
  return null
}
