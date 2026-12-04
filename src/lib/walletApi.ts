/**
 * Freemium 积分钱包 API 客户端
 *
 * 硬性约束：余额与扣费全部由服务端权威判定，前端只读接口结果控制 UI。
 * 路由前缀：/api/wallet/*（与 /api/membership/*、/api/payment/* 平行）
 */
import { buildTeacherRootApiUrl } from './apiBase'

const TOKEN_KEY = 'huaqi.auth.token'

export type WalletAction =
  | 'paper_deep_analysis'
  | 'book_smart_generate'
  | 'exam_build_docx'
  | 'paper_download_single'
  | 'paper_download_bundle'

export interface Wallet {
  userId: string
  balance: number
  totalEarned: number
  totalSpent: number
  membershipTier: string
  membershipExpiresAt: string | null
  signupBonusGranted: boolean
}

export interface RechargePlan {
  id: string
  name: string
  priceCents: number
  credits: number
  desc: string
  perks: string[]
  contactOnly: boolean
  unlimitedExam: boolean
  durationDays: number | null
}

export interface WalletTx {
  id: string
  action: string
  label: string
  amount: number
  balanceAfter: number
  note: string
  createdAt: string
}

export interface WalletCheck {
  allowed: boolean
  action: string
  cost: number
  freeExam: boolean
  balance: number
  shortfall: number
  message: string
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  // 优先用 Bearer token 让服务端识别权威身份（兼容旧页面的 userId 传参）
  try {
    const token = localStorage.getItem(TOKEN_KEY)
    if (token) headers.Authorization = `Bearer ${token}`
  } catch { /* SSR / 隐私模式忽略 */ }
  return headers
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(buildTeacherRootApiUrl(path), {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers || {}) },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.success === false) {
    const err = new Error(data?.message || data?.error || `钱包接口失败（HTTP ${res.status}）`) as Error & {
      code?: string
      status?: number
    }
    err.code = data?.code
    err.status = res.status
    throw err
  }
  return data as T
}

export async function fetchWallet(userId?: string): Promise<Wallet> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : ''
  const data = await request<{ wallet: Wallet }>(`wallet/balance${q}`)
  return data.wallet
}

export async function fetchWalletPlans(): Promise<{
  plans: RechargePlan[]
  actionCosts: Record<string, number>
  actionLabels: Record<string, string>
}> {
  return request('wallet/plans')
}

export async function fetchWalletTransactions(userId?: string, limit = 50): Promise<WalletTx[]> {
  const q = `${userId ? `userId=${encodeURIComponent(userId)}&` : ''}limit=${limit}`
  const data = await request<{ transactions: WalletTx[] }>(`wallet/transactions?${q}`)
  return data.transactions
}

/** 高算力动作前预检（服务端权威） */
export async function checkWalletAction(userId: string | undefined, action: WalletAction): Promise<WalletCheck> {
  return request<WalletCheck>('wallet/check', {
    method: 'POST',
    body: JSON.stringify({ userId, action }),
  })
}

/** 实际扣费；refId 非空时服务端幂等 */
export async function consumeWallet(
  userId: string | undefined,
  action: WalletAction,
  refId = '',
): Promise<{ ok: boolean; balance: number; amount: number; free?: boolean; duplicate?: boolean }> {
  return request('wallet/consume', {
    method: 'POST',
    body: JSON.stringify({ userId, action, refId }),
  })
}

/** 模拟支付充值（服务端按 planId 定价） */
export async function rechargeWallet(
  userId: string | undefined,
  planId: string,
  orderNo?: string,
): Promise<{ balance: number; amount: number; plan: RechargePlan }> {
  return request('wallet/recharge', {
    method: 'POST',
    body: JSON.stringify({ userId, planId, orderNo }),
  })
}

/** 注册引导资料落库（老师学校/学科，学生年级，家长昵称） */
export async function saveProfileExtras(extras: {
  school?: string
  subject?: string
  grade?: string
  display_name?: string
}): Promise<void> {
  const res = await fetch(buildTeacherRootApiUrl('auth/profile'), {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(extras),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.error) {
    throw new Error(data?.error?.message || data?.message || '保存注册资料失败')
  }
}
