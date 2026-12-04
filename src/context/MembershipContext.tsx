import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { MembershipState, MembershipStatus } from '../types/membership'
import { useAuth } from './AuthContext'
import { getMembershipStatusLabel, getUsageSummary } from '../lib/membershipStorage'
import {
  consumeMembershipQuota,
  fetchMembershipStatus,
  refundMembershipQuota,
  type MembershipQuota,
} from '../lib/membershipApi'
import type { UserRole } from '../lib/supabase'

/**
 * 会员上下文（权威源 = 后端 /api/membership/status → 本地 PostgreSQL）
 *
 * ⚠️ 商业底线：前端不再保存、不计算、不激活任何会员权益。
 *    - 页面打开即向后端拉取真实状态；拉取失败时一律按「非会员 + 不可用」处理（fail-close）。
 *    - localStorage 不作为权限凭证；旧版本的 activatePlan() 已彻底删除。
 *    - 开通会员只能通过真实支付订单 + 网关验签回调，由后端写库后刷新状态。
 */
interface MembershipContextValue {
  status: MembershipStatus | null
  membership: MembershipState | null
  statusLabel: string
  isPaid: boolean
  usageSummary: ReturnType<typeof getUsageSummary> | null
  quota: MembershipQuota | null
  loading: boolean
  refreshMembership: () => Promise<void>
  checkExam: () => { allowed: boolean; reason?: string; remaining?: number | null; limit?: number | null }
  checkDiagnosis: () => { allowed: boolean; reason?: string; remaining?: number | null; limit?: number | null }
  deductExamCredit: (refId?: string) => Promise<boolean>
  deductDiagnosisCredit: (refId?: string) => Promise<boolean>
  refundCredit: (refId: string, reason?: string) => Promise<boolean>
}

const MembershipContext = createContext<MembershipContextValue | undefined>(undefined)

const DENIED = { allowed: false, reason: '会员状态尚未从服务端获取，暂不可用', remaining: 0, limit: 0 }

export function MembershipProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  const [status, setStatus] = useState<MembershipStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const role = (profile?.role ?? 'student') as UserRole

  const refreshMembership = useCallback(async () => {
    if (!profile?.id) {
      setStatus(null)
      return
    }
    setLoading(true)
    try {
      const next = await fetchMembershipStatus()
      setStatus(next)
    } catch (e) {
      // fail-close：拿不到权威状态就当没有权益，不做本地兜底
      console.warn('[membership] 服务端状态获取失败，按非会员处理：', e)
      setStatus(null)
    } finally {
      setLoading(false)
    }
  }, [profile?.id])

  useEffect(() => {
    refreshMembership()
  }, [refreshMembership])

  const checkExam = useCallback(() => {
    if (!status) return DENIED
    const q = status.quota.exam
    return {
      allowed: !!q?.allowed,
      reason: q?.reason || (q?.allowed ? '' : '当前方案不支持 AI 出题'),
      remaining: q?.remaining ?? 0,
      limit: q?.limit ?? 0,
    }
  }, [status])

  const checkDiagnosis = useCallback(() => {
    if (!status) return DENIED
    const q = status.quota.diagnosis
    return {
      allowed: !!q?.allowed,
      reason: q?.reason || (q?.allowed ? '' : '当前方案不支持 AI 诊断'),
      remaining: q?.remaining ?? 0,
      limit: q?.limit ?? 0,
    }
  }, [status])

  const deductExamCredit = useCallback(async (refId?: string): Promise<boolean> => {
    if (!profile?.id) return false
    try {
      await consumeMembershipQuota(profile.id, role, 'exam', refId)
      await refreshMembership()
      return true
    } catch (e) {
      console.warn('[membership] 服务端出题额度扣减失败，不作本地兜底：', e)
      await refreshMembership()
      return false
    }
  }, [profile?.id, role, refreshMembership])

  const deductDiagnosisCredit = useCallback(async (refId?: string): Promise<boolean> => {
    if (!profile?.id) return false
    try {
      await consumeMembershipQuota(profile.id, role, 'diagnosis', refId)
      await refreshMembership()
      return true
    } catch (e) {
      console.warn('[membership] 服务端诊断额度扣减失败，不作本地兜底：', e)
      await refreshMembership()
      return false
    }
  }, [profile?.id, role, refreshMembership])

  const refundCredit = useCallback(async (refId: string, reason = 'AI 生成失败 · 额度原路返还'): Promise<boolean> => {
    if (!profile?.id || !refId) return false
    try {
      await refundMembershipQuota(profile.id, refId, reason)
      await refreshMembership()
      return true
    } catch (e) {
      console.error('[membership] 额度冲正失败，需人工介入：', e)
      return false
    }
  }, [profile?.id, refreshMembership])

  const membership = status?.membership ?? null
  const statusLabel = membership
    ? (status?.statusLabel || getMembershipStatusLabel(membership, role))
    : (profile?.id ? '会员状态校验中' : '请先登录')
  const isPaid = !!status?.isPaid
  const usageSummary = membership ? getUsageSummary(membership, role) : null
  const quota: MembershipQuota | null = status ? {
    userId: status.userId,
    role: status.role,
    membershipType: status.membershipType,
    expiresAt: status.expiresAt,
    exam: {
      allowed: !!status.quota.exam.allowed,
      reason: status.quota.exam.reason || '',
      remaining: status.quota.exam.remaining ?? null,
      limit: status.quota.exam.limit ?? null,
      used: membership?.examGenerationsUsed ?? 0,
    },
    diagnosis: {
      allowed: !!status.quota.diagnosis.allowed,
      reason: status.quota.diagnosis.reason || '',
      remaining: status.quota.diagnosis.remaining ?? null,
      limit: status.quota.diagnosis.limit ?? null,
      used: membership?.diagnosisUsed ?? 0,
    },
  } : null

  const value = useMemo(
    () => ({
      status,
      membership,
      statusLabel,
      isPaid,
      usageSummary,
      quota,
      loading,
      refreshMembership,
      checkExam,
      checkDiagnosis,
      deductExamCredit,
      deductDiagnosisCredit,
      refundCredit,
    }),
    [
      status, membership, statusLabel, isPaid, usageSummary, quota, loading,
      refreshMembership, checkExam, checkDiagnosis,
      deductExamCredit, deductDiagnosisCredit, refundCredit,
    ],
  )

  return <MembershipContext.Provider value={value}>{children}</MembershipContext.Provider>
}

export function useMembership() {
  const ctx = useContext(MembershipContext)
  if (!ctx) throw new Error('useMembership 必须在 MembershipProvider 内使用')
  return ctx
}
