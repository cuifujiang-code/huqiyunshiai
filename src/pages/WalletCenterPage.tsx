import { useState } from 'react'
import DashboardHeader from '../components/layout/DashboardHeader'
import { useAuth } from '../context/AuthContext'
import { useWallet } from '../context/WalletContext'

const ACTION_HINTS: Array<[string, string]> = [
  ['试卷深度分析（含主脑复核）', '10 分 / 次'],
  ['教辅书手稿一键生成解析', '20 分 / 次'],
  ['智能组卷 + Word 下载', '5 分 / 次（教师月卡免费）'],
  ['题库真题下载', '1 分 / 单份 · 10 分 / 整套'],
]

function formatTime(s: string) {
  try {
    const d = new Date(s)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  } catch { return s }
}

export default function WalletCenterPage() {
  const { profile } = useAuth()
  const { wallet, transactions, plans, actionCosts, recharge, loading, refresh, triggerOnboarding } = useWallet()
  const [paying, setPaying] = useState('')
  const [notice, setNotice] = useState('')
  const [contactSent, setContactSent] = useState(false)
  const [redeemCode, setRedeemCode] = useState('')
  const [redeeming, setRedeeming] = useState(false)
  const [redeemNotice, setRedeemNotice] = useState('')

  const handleRedeem = async () => {
    const code = redeemCode.trim()
    if (!code) { setRedeemNotice('请输入兑换码'); return }
    setRedeeming(true); setRedeemNotice('')
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/wallet/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ code }),
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.message || '兑换失败')
      setRedeemNotice(`✅ ${data.message}`)
      setRedeemCode('')
      refresh()
    } catch (e) {
      setRedeemNotice(e instanceof Error ? e.message : '兑换失败，请检查暗号')
    } finally { setRedeeming(false) }
  }

  const handlePay = async (planId: string) => {
    setPaying(planId)
    setNotice('')
    try {
      await recharge(planId)
      setNotice('支付成功，积分已到账！')
      refresh()
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '支付失败，请重试')
    } finally { setPaying('') }
  }

  return (
    <div className="min-h-screen bg-white text-[#1D2129]">
      <DashboardHeader title="积分与充值中心" subtitle="Freemium · 用多少付多少" />
      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6">
        {/* 余额卡片 */}
        <section className="relative overflow-hidden rounded-2xl border border-amber-400/25 bg-gradient-to-br from-[#FFFFFF] via-[#FFFFFF] to-amber-950/30 p-7 shadow-2xl shadow-amber-900/10">
          <div className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl" />
          <div className="relative flex flex-wrap items-center justify-between gap-6">
            <div>
              <p className="text-sm text-[#4E5969]">当前积分余额</p>
              <p className="mt-1 bg-gradient-to-r from-amber-300 via-yellow-300 to-orange-400 bg-clip-text text-5xl font-bold text-transparent">
                🪙 {wallet?.balance ?? '—'}
              </p>
              <p className="mt-2 text-xs text-[#86909C]">
                {wallet?.membershipTier === 'teacher_monthly' ? '教师月卡生效中 · 基础组卷无限免费' : '搜题与浏览题库永久免费'}
                {wallet?.membershipExpiresAt ? ` · 有效期至 ${formatTime(wallet.membershipExpiresAt)}` : ''}
              </p>
            </div>
            <div className="flex gap-6 text-center">
              <div><p className="text-2xl font-semibold text-[#00A870]">{wallet?.totalEarned ?? 0}</p><p className="mt-1 text-xs text-[#86909C]">累计获得</p></div>
              <div><p className="text-2xl font-semibold text-[#F53F3F]">{wallet?.totalSpent ?? 0}</p><p className="mt-1 text-xs text-[#86909C]">累计消耗</p></div>
              <div><p className="text-2xl font-semibold text-[#0A9FCF]">{transactions.length}</p><p className="mt-1 text-xs text-[#86909C]">流水笔数</p></div>
            </div>
          </div>
          <button onClick={() => triggerOnboarding(profile?.role as any)} className="mt-5 rounded-lg border border-[#E5E6EB] px-3 py-1.5 text-xs text-[#4E5969] transition hover:border-blue-500/50 hover:text-[#165DFF]">✏️ 完善学校 / 学科资料</button>
        </section>

        {notice && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-[#00A870]">{notice}</div>
        )}

        {/* 套餐 */}
        <section>
          <h2 className="mb-4 text-lg font-semibold">选择套餐</h2>
          <div className="grid gap-5 md:grid-cols-3">
            {plans.map((p) => {
              const highlight = p.id === 'teacher_monthly'
              return (
                <div key={p.id} className={`relative rounded-2xl border p-6 ${highlight ? 'border-cyan-400/50 bg-gradient-to-b from-cyan-500/10 to-[#FFFFFF] shadow-xl shadow-cyan-900/20' : 'border-[#E5E6EB]/70 bg-white/70'}`}>
                  {highlight && <span className="absolute -top-3 right-5 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 px-3 py-1 text-[11px] font-medium text-white">推荐 · 高频老师首选</span>}
                  <h3 className="text-xl font-bold text-[#1D2129]">{p.name}</h3>
                  <p className="mt-1 text-xs text-[#4E5969]">{p.desc}</p>
                  <p className="mt-5 bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-3xl font-bold text-transparent">
                    {p.contactOnly ? '联系商务' : `¥${(p.priceCents / 100).toFixed(p.priceCents % 100 === 0 ? 0 : 1)}`}
                  </p>
                  <ul className="mt-5 space-y-2 text-sm text-[#4E5969]">
                    {p.perks.map((perk) => <li key={perk} className="flex gap-2"><span className="text-[#0A9FCF]">✓</span>{perk}</li>)}
                  </ul>
                  {p.contactOnly ? (
                    <ContactForm sent={contactSent} onSent={() => setContactSent(true)} />
                  ) : (
                    <button disabled={!!paying} onClick={() => handlePay(p.id)}
                      className={`mt-6 w-full rounded-xl px-4 py-3 text-sm font-medium text-white transition disabled:opacity-60 ${highlight ? 'bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400' : 'bg-[#F2F3F5] hover:bg-[#E5E6EB]'}`}>
                      {paying === p.id ? '支付中…' : `模拟支付 · 立即开通`}
                    </button>
                  )}
                  {!p.contactOnly && <p className="mt-2 text-center text-[11px] text-[#4E5969]">演示环境模拟支付，不产生真实扣款</p>}
                </div>
              )
            })}
          </div>
        </section>

        {/* 内测兑换码面板（无真实支付证书时的演示通道） */}
        <section className="rounded-2xl border border-[#165DFF]/25 bg-gradient-to-br from-[#F5F8FF] to-white p-6">
          <div className="mb-3 flex items-center gap-2">
            <h2 className="text-lg font-semibold text-[#1D2129]">内测兑换码</h2>
            <span className="rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-medium text-[#165DFF]">演示通道</span>
          </div>
          <p className="mb-4 text-sm text-[#4E5969]">尚未接入真实支付？输入内测暗号，立即到账积分并开通会员权益。每个账号每个码仅可兑换一次。</p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <input
              value={redeemCode}
              onChange={(e) => setRedeemCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleRedeem() }}
              placeholder="输入兑换码，如 VIP888"
              className="app-input flex-1 font-mono tracking-wider"
            />
            <button
              type="button"
              disabled={redeeming || !redeemCode.trim()}
              onClick={() => void handleRedeem()}
              className="rounded-xl bg-[#165DFF] px-6 py-3 text-sm font-medium text-white transition hover:bg-[#0E42D2] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {redeeming ? '兑换中…' : '立即兑换'}
            </button>
          </div>
          {redeemNotice && (
            <p className={`mt-3 rounded-lg px-3 py-2 text-sm ${redeemNotice.startsWith('✅') ? 'bg-[#00B42A]/10 text-[#00A870]' : 'bg-[#F53F3F]/10 text-[#F53F3F]'}`}>{redeemNotice}</p>
          )}
        </section>

        {/* 扣费标准 */}
        <section className="rounded-2xl border border-[#E5E6EB]/60 bg-white/60 p-6">
          <h2 className="mb-4 text-lg font-semibold">算力消耗标准</h2>
          <div className="mb-4 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 text-sm text-[#00A870]">
            🎓 <b>学生专享 · 以考养学</b>：完成试卷诊断，每次可获得 2 积分奖励
            <span className="ml-2 text-xs text-[#00A870]/70">（深度分析扣 10 分，系统自动返还 2 分学情奖励）</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {ACTION_HINTS.map(([label, cost]) => (
              <div key={label} className="flex items-center justify-between rounded-xl border border-[#E5E6EB] bg-white/40 px-4 py-3 text-sm">
                <span className="text-[#4E5969]">{label}</span><span className="font-medium text-[#D97706]">{cost}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-[#86909C]">当前服务端实际扣费配置：{JSON.stringify(actionCosts)}</p>
        </section>

        {/* 积分明细 */}
        <section className="rounded-2xl border border-[#E5E6EB]/60 bg-white/60 p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold">积分明细</h2>
            <button onClick={refresh} disabled={loading} className="rounded-lg border border-[#E5E6EB] px-3 py-1.5 text-xs text-[#4E5969] hover:border-blue-500/50">{loading ? '刷新中…' : '刷新'}</button>
          </div>
          {transactions.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#86909C]">暂无流水。注册即送 100 积分，快去体验吧。</p>
          ) : (
            <div className="divide-y divide-slate-800">
              {transactions.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-[#1D2129]">{t.label}</p>
                    <p className="mt-0.5 truncate text-xs text-[#86909C]">{t.note} · {formatTime(t.createdAt)}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={`font-semibold ${t.amount > 0 ? 'text-[#00A870]' : t.amount < 0 ? 'text-[#F53F3F]' : 'text-[#4E5969]'}`}>
                      {t.amount > 0 ? '+' : ''}{t.amount}
                    </p>
                    <p className="text-[11px] text-[#4E5969]">余额 {t.balanceAfter}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}

function ContactForm({ sent, onSent }: { sent: boolean; onSent: () => void }) {
  if (sent) return <div className="mt-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-[#00A870]">已收到您的意向，商务将尽快联系您。</div>
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSent() }} className="mt-6 space-y-2">
      <input required placeholder="姓名" className="w-full rounded-lg border border-[#E5E6EB] bg-white/80 px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-blue-500" />
      <input required placeholder="学校 / 机构" className="w-full rounded-lg border border-[#E5E6EB] bg-white/80 px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-blue-500" />
      <input required type="tel" placeholder="联系电话" className="w-full rounded-lg border border-[#E5E6EB] bg-white/80 px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-blue-500" />
      <button type="submit" className="w-full rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 text-sm text-[#0A9FCF] hover:bg-cyan-500/20">提交合作意向</button>
    </form>
  )
}
