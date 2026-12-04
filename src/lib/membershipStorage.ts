/**
 * 会员权益「纯展示格式化」工具（无状态、无 localStorage）
 *
 * ⚠️ 商业底线（2026-11-28）：
 *   本文件 **不再保存、不读取、不修改任何会员状态**。
 *   会员类型、到期时间、额度一律来自后端 /api/membership/status 的返回值（本地 PostgreSQL）。
 *   这里只把服务端返回的字段格式化成页面文案，绝不能作为权限凭证。
 *
 * 已删除的旧函数（禁止再引入）：
 *   getMembership / saveMembership / activatePlan / consumeExamGeneration /
 *   consumeDiagnosis / checkExamPermission / checkDiagnosisPermission
 */
import type {
  MembershipState,
  MembershipType,
} from '../types/membership'
import type { UserRole } from './supabase'

function isExpired(state: MembershipState): boolean {
  if (!state.expiresAt) return false
  return new Date(state.expiresAt).getTime() < Date.now()
}

export function getExamLimit(type: MembershipType): number | null {
  switch (type) {
    case 'free': return 3
    case 'teacher_monthly': return 100
    case 'teacher_yearly': return 300
    default: return 0
  }
}

export function getDiagnosisLimit(type: MembershipType): number | null {
  if (type === 'student_yearly') return null
  return 0
}

/** 仅按服务端下发的 MembershipState 计算展示标志，不做权限判定 */
export function isPaidMember(state: MembershipState, role: UserRole): boolean {
  if (role === 'teacher') {
    return (
      (state.membershipType === 'teacher_monthly' || state.membershipType === 'teacher_yearly') &&
      !isExpired(state)
    )
  }
  if (state.membershipType === 'student_yearly' && !isExpired(state)) return true
  if (state.membershipType === 'student_per_use' && state.perUseDiagnosisCredits > 0) return true
  return false
}

export function getMembershipStatusLabel(state: MembershipState, role: UserRole): string {
  if (role === 'teacher') {
    if (state.membershipType === 'teacher_monthly' && !isExpired(state)) return '付费会员 · 教师月费'
    if (state.membershipType === 'teacher_yearly' && !isExpired(state)) return '付费会员 · 教师年度'
    return '免费用户'
  }
  if (state.membershipType === 'student_yearly' && !isExpired(state)) return '付费会员 · 学生年度'
  if (state.perUseDiagnosisCredits > 0) return `按次卡 · 剩 ${state.perUseDiagnosisCredits} 次`
  if (state.membershipType === 'free' && !state.hasUsedFreeDiagnosis) return '首次诊断免费'
  return '免费用户'
}

export function getUsageSummary(state: MembershipState, role: UserRole) {
  if (role === 'teacher') {
    const limit = getExamLimit(state.membershipType) ?? 0
    return {
      label: 'AI 出题',
      used: state.examGenerationsUsed,
      limit,
      unlimited: false,
    }
  }
  if (state.membershipType === 'student_yearly' && !isExpired(state)) {
    return { label: 'AI 诊断', used: state.diagnosisUsed, limit: null, unlimited: true }
  }
  if (state.perUseDiagnosisCredits > 0) {
    return { label: '诊断次数', used: 0, limit: state.perUseDiagnosisCredits, unlimited: false }
  }
  return {
    label: '免费诊断',
    used: state.hasUsedFreeDiagnosis ? 1 : 0,
    limit: 1,
    unlimited: false,
  }
}
