import {
  createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode,
} from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from './AuthContext'
import type { UserRole } from '../lib/supabase'
import {
  checkWalletAction, consumeWallet, fetchWallet, fetchWalletPlans, fetchWalletTransactions,
  rechargeWallet, saveProfileExtras,
  type Wallet, type WalletAction, type WalletTx, type RechargePlan,
} from '../lib/walletApi'
import OnboardingModal from '../components/wallet/OnboardingModal'

interface WalletContextValue {
  wallet: Wallet | null
  transactions: WalletTx[]
  plans: RechargePlan[]
  actionCosts: Record<string, number>
  loading: boolean
  refresh: () => void
  /** 动作前预检：余额不足自动弹出引导弹窗并返回 false（阻止请求发往后端） */
  guard: (action: WalletAction) => Promise<boolean>
  /** 动作成功后实际扣费（refId 幂等） */
  settle: (action: WalletAction, refId?: string) => Promise<void>
  /** 一步完成：预检 → 执行动作 → 扣费；动作失败则不扣费 */
  runAction: <T>(action: WalletAction, actionFn: () => Promise<T>, refId?: string) => Promise<T | null>
  recharge: (planId: string) => Promise<void>
  showBonus: (points: number) => void
  triggerOnboarding: (role?: UserRole) => void
}

const Ctx = createContext<WalletContextValue | undefined>(undefined)

function newRefId(action: string) {
  return `${action}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const userId = profile?.id
  const role = (profile?.role || 'student') as UserRole

  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [transactions, setTransactions] = useState<WalletTx[]>([])
  const [plans, setPlans] = useState<RechargePlan[]>([])
  const [actionCosts, setActionCosts] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(false)

  const [bonus, setBonus] = useState(0)
  const [insufficient, setInsufficient] = useState<{ action: string; need: number; balance: number } | null>(null)
  const [onboardingRole, setOnboardingRole] = useState<UserRole | null>(null)

  const refresh = useCallback(() => {
    if (!userId) {
      setWallet(null)
      setTransactions([])
      return
    }
    setLoading(true)
    Promise.all([
      fetchWallet(userId).catch(() => null),
      fetchWalletTransactions(userId, 50).catch(() => []),
    ]).then(([w, tx]) => {
      if (w) setWallet(w)
      setTransactions(tx)
    }).finally(() => setLoading(false))
  }, [userId])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    fetchWalletPlans().then((r) => {
      setPlans(r.plans || [])
      setActionCosts(r.actionCosts || {})
    }).catch(() => {})
  }, [])

  const guard = useCallback(async (action: WalletAction) => {
    if (!userId) { navigate('/login', { replace: true }); return false }
    try {
      const check = await checkWalletAction(userId, action)
      if (check.allowed) {
        if (check.freeExam) setWallet((w) => w ? { ...w } : w)
        return true
      }
      setInsufficient({ action, need: check.cost, balance: check.balance })
      return false
    } catch {
      // 钱包服务不可达时不阻断主业务（保持可用性），只刷新一次状态
      refresh()
      return true
    }
  }, [userId, navigate, refresh])

  const settle = useCallback(async (action: WalletAction, refId = '') => {
    if (!userId) return
    try {
      await consumeWallet(userId, action, refId || newRefId(action))
    } catch { /* 扣费失败不吞掉主业务结果，刷新后由流水体现 */ }
    refresh()
  }, [userId, refresh])

  const runAction = useCallback(async <T,>(action: WalletAction, actionFn: () => Promise<T>, refId = '') => {
    const ok = await guard(action)
    if (!ok) return null
    const result = await actionFn()
    await settle(action, refId || newRefId(action))
    return result
  }, [guard, settle])

  const recharge = useCallback(async (planId: string) => {
    if (!userId) { navigate('/login', { replace: true }); return }
    const result = await rechargeWallet(userId, planId)
    setWallet((w) => w ? { ...w, balance: result.balance } : w)
    refresh()
  }, [userId, navigate, refresh])

  const showBonus = useCallback((points: number) => { if (points > 0) setBonus(points) }, [])
  const triggerOnboarding = useCallback((r?: UserRole) => { setOnboardingRole(r || role) }, [role])

  const value = useMemo<WalletContextValue>(() => ({
    wallet, transactions, plans, actionCosts, loading,
    refresh, guard, settle, runAction, recharge, showBonus, triggerOnboarding,
  }), [wallet, transactions, plans, actionCosts, loading, refresh, guard, settle, runAction, recharge, showBonus, triggerOnboarding])

  return (
    <Ctx.Provider value={value}>
      {children}

      {/* 注册赠送弹窗 */}
      {bonus > 0 && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-white/80 px-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-amber-400/40 bg-gradient-to-b from-[#FFFFFF] to-[#FFFFFF] p-8 text-center shadow-2xl shadow-amber-500/20">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-amber-400/15 text-4xl">🪙</div>
            <h3 className="text-xl font-bold text-[#D97706]">欢迎加入华祺云师 AI</h3>
            <p className="mt-3 text-[#4E5969]">已为你充值 <span className="bg-gradient-to-r from-amber-300 to-yellow-500 bg-clip-text text-3xl font-bold text-transparent">+{bonus}</span> 体验积分</p>
            <p className="mt-2 text-xs text-[#86909C]">深度分析 10 分 / 组卷下载 5 分 · 搜题与浏览题库永久免费</p>
            <button onClick={() => { setBonus(0); triggerOnboarding() }} className="mt-6 w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-3 font-medium text-white transition hover:from-blue-500 hover:to-cyan-400">
              领取并完善资料
            </button>
            <button onClick={() => setBonus(0)} className="mt-3 text-xs text-[#86909C] hover:text-[#4E5969]">稍后再说</button>
          </div>
        </div>
      )}

      {/* 积分不足拦截 */}
      {insufficient && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-white/80 px-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-rose-400/30 bg-white p-8 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-rose-500/15 text-3xl">🪙</div>
            <h3 className="text-xl font-bold text-[#F53F3F]">积分不足，请去充值</h3>
            <p className="mt-3 text-sm text-[#4E5969]">本次操作需要 <b className="text-[#D97706]">{insufficient.need}</b> 积分，当前余额 <b className="text-[#F53F3F]">{insufficient.balance}</b> 积分。</p>
            <div className="mt-5 rounded-xl border border-blue-500/20 bg-blue-500/5 p-4 text-left text-xs leading-relaxed text-[#4E5969]">
              教师月卡 ¥49/月 = 800 积分 + 基础组卷无限免费；体验包 ¥9.9 = 100 积分。
            </div>
            <button onClick={() => { setInsufficient(null); navigate('/wallet-center') }} className="mt-6 w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-3 font-medium text-white transition hover:from-blue-500 hover:to-cyan-400">
              前往充值中心
            </button>
            <button onClick={() => setInsufficient(null)} className="mt-3 text-xs text-[#86909C] hover:text-[#4E5969]">暂不充值</button>
          </div>
        </div>
      )}

      {/* 角色化注册引导 */}
      {onboardingRole && (
        <OnboardingModal
          role={onboardingRole}
          onClose={() => setOnboardingRole(null)}
          onSaved={() => { setOnboardingRole(null); refresh() }}
          save={saveProfileExtras}
        />
      )}
    </Ctx.Provider>
  )
}

export function useWallet() {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useWallet 必须在 WalletProvider 内使用')
  return ctx
}
