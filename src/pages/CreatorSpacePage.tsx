/** 我的空间 · 创作者看板：数据面板 + 上传记录 + 收益流水 */
import { Fragment, useCallback, useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import DashboardHeader from '../components/layout/DashboardHeader'
import ResourceUploadModal from '../components/resource/ResourceUploadModal'
import {
  fetchMyResources, fetchCreatorStats, fetchCreatorEarnings,
  type ResourceItem, type CreatorStats, type CreatorEarning,
} from '../lib/resourceApi'

const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: '人工审核中', cls: 'bg-amber-500/15 text-[#D97706]' },
  ai_reviewing: { label: 'AI 安检中…', cls: 'bg-blue-500/15 text-[#165DFF]' },
  approved: { label: '已上架 · AI 安全认证', cls: 'bg-emerald-500/15 text-[#00A870]' },
  rejected_by_ai: { label: 'AI 驳回', cls: 'bg-rose-500/15 text-[#F53F3F]' },
  rejected: { label: '管理员驳回', cls: 'bg-rose-500/15 text-[#F53F3F]' },
}

export default function CreatorSpacePage() {
  const { profile } = useAuth()
  const userId = profile?.id ?? ''
  const [stats, setStats] = useState<CreatorStats | null>(null)
  const [items, setItems] = useState<ResourceItem[]>([])
  const [earnings, setEarnings] = useState<CreatorEarning[]>([])
  const [tab, setTab] = useState<'resources' | 'earnings'>('resources')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    if (!userId) { setLoading(false); return }
    setLoading(true)
    try {
      const [s, r, e] = await Promise.all([
        fetchCreatorStats(userId),
        fetchMyResources(userId),
        fetchCreatorEarnings(userId),
      ])
      setStats(s); setItems(r); setEarnings(e)
    } catch { /* 静默 */ } finally { setLoading(false) }
  }, [userId])

  useEffect(() => { load() }, [load])

  // AI 安检异步进行：有 ai_reviewing / 中间态时每 4 秒刷新一次，直到出结果
  useEffect(() => {
    if (!userId || !items.some((r) => r.status === 'ai_reviewing' || r.auditStatus === 'processing')) return
    const timer = window.setInterval(() => { void load() }, 4000)
    return () => window.clearInterval(timer)
  }, [items, userId, load])

  return (
    <div className="min-h-screen text-[#1D2129] page-enter" style={{ backgroundColor: '#F5F7FA' }}>
      <DashboardHeader title="我的空间" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />

      <div className="mx-auto max-w-[1200px] px-5 py-7">
        {/* 创作者数据面板 */}
        <div className="mb-7 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard icon="📤" label="累计上传" value={stats?.uploadCount ?? 0} unit="份" accent="from-[#165DFF]/20 to-[#165DFF]/5" />
          <StatCard icon="⬇️" label="累计被下载" value={stats?.downloadCount ?? 0} unit="次" accent="from-[#8B5CF6]/20 to-[#8B5CF6]/5" />
          <StatCard icon="🪙" label="资源总收益" value={stats?.totalEarned ?? 0} unit="积分" accent="from-amber-500/20 to-amber-500/5" highlight />
        </div>

        <div className="mb-4 flex items-center justify-between">
          <div className="flex gap-1 rounded-xl bg-[#1D2129]/[0.04] p-1">
            <button className={`rounded-lg px-4 py-2 text-sm transition ${tab === 'resources' ? 'bg-[#165DFF]/20 text-[#165DFF]' : 'text-[#4E5969] hover:text-[#1D2129]'}`} onClick={() => setTab('resources')}>我的上传</button>
            <button className={`rounded-lg px-4 py-2 text-sm transition ${tab === 'earnings' ? 'bg-[#165DFF]/20 text-[#165DFF]' : 'text-[#4E5969] hover:text-[#1D2129]'}`} onClick={() => setTab('earnings')}>收益流水</button>
          </div>
          <button className="btn-brand text-sm" onClick={() => setUploadOpen(true)}>➕ 上传新资源</button>
        </div>

        {loading ? (
          <div className="py-20 text-center text-[#4E5969]">加载中…</div>
        ) : tab === 'resources' ? (
          <div className="overflow-hidden rounded-2xl border border-[#1D2129]/[0.06] bg-[#FFFFFF]">
            {items.length === 0 ? (
              <div className="flex flex-col items-center py-16 text-center">
                <div className="mb-3 text-4xl opacity-60">📦</div>
                <p className="text-sm text-[#4E5969]">还没有上传过资源</p>
                <button className="btn-brand mt-4 text-xs" onClick={() => setUploadOpen(true)}>上传第一份资源</button>
              </div>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#1D2129]/[0.06] text-xs text-[#86909C]">
                  <tr>
                    <th className="px-5 py-3">资源</th>
                    <th className="px-5 py-3">定价</th>
                    <th className="px-5 py-3">状态</th>
                    <th className="px-5 py-3">浏览 / 下载</th>
                    <th className="px-5 py-3">上传时间</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => {
                    const meta = STATUS_META[r.status] || STATUS_META.pending
                    return (
                      <Fragment key={r.id}>
                        <tr className="border-b border-[#1D2129]/[0.04] transition hover:bg-[#1D2129]/[0.02]">
                          <td className="px-5 py-3">
                            <div className="font-medium text-[#1D2129]">{r.title}</div>
                            <div className="text-[11px] text-[#86909C]">{r.subject} · {r.grade} {r.badge && `· ${r.badge}`}</div>
                          </td>
                          <td className="px-5 py-3">{r.price === 0 ? <span className="text-[#00A870]">免费</span> : `${r.price} 分`}</td>
                          <td className="px-5 py-3"><span className={`rounded-full px-2.5 py-1 text-[11px] ${meta.cls}`}>{meta.label}</span></td>
                          <td className="px-5 py-3 text-[#4E5969]">👁 {r.viewCount} / ⬇ {r.downloadCount}</td>
                          <td className="px-5 py-3 text-xs text-[#86909C]">{new Date(r.createdAt).toLocaleDateString('zh-CN')}</td>
                        </tr>
                        {(r.status === 'rejected_by_ai' || r.status === 'rejected') && r.auditReason && (
                          <tr className="border-b border-[#1D2129]/[0.04] bg-rose-500/[0.04]">
                            <td colSpan={5} className="px-5 pb-3 text-xs text-[#F53F3F]">
                              🚫 驳回原因：{r.auditReason}
                              <span className="ml-2 text-[#86909C]">（可修改后重新上传，或联系管理员申诉）</span>
                            </td>
                          </tr>
                        )}
                        {r.status === 'ai_reviewing' && (
                          <tr className="border-b border-[#1D2129]/[0.04] bg-blue-500/[0.03]">
                            <td colSpan={5} className="px-5 pb-3 text-xs text-[#165DFF]">🤖 AI 正在检查水印 / 商业 Logo / 违规二维码，通常几秒内完成…</td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-[#1D2129]/[0.06] bg-[#FFFFFF]">
            {earnings.length === 0 ? (
              <div className="flex flex-col items-center py-16 text-center">
                <div className="mb-3 text-4xl opacity-60">🪙</div>
                <p className="text-sm text-[#4E5969]">暂无收益，上传资源被下载后这里会显示分账明细</p>
              </div>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#1D2129]/[0.06] text-xs text-[#86909C]">
                  <tr>
                    <th className="px-5 py-3">资源</th>
                    <th className="px-5 py-3">下载价</th>
                    <th className="px-5 py-3">我的分成</th>
                    <th className="px-5 py-3">平台抽成</th>
                    <th className="px-5 py-3">时间</th>
                  </tr>
                </thead>
                <tbody>
                  {earnings.map((e) => (
                    <tr key={e.id} className="border-b border-[#1D2129]/[0.04] transition hover:bg-[#1D2129]/[0.02]">
                      <td className="px-5 py-3 text-[#1D2129]">
                        {e.title}
                        {e.isRepeat && <span className="ml-2 rounded bg-[#1D2129]/[0.06] px-1.5 py-0.5 text-[10px] text-[#86909C]">重复下载</span>}
                      </td>
                      <td className="px-5 py-3 text-[#4E5969]">{e.price} 分</td>
                      <td className="px-5 py-3 font-semibold text-[#00A870]">+{e.sellerShare}</td>
                      <td className="px-5 py-3 text-[#86909C]">{e.platformFee}</td>
                      <td className="px-5 py-3 text-xs text-[#86909C]">{new Date(e.createdAt).toLocaleString('zh-CN')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        <div className="mt-6 rounded-xl border border-[#165DFF]/15 bg-[#165DFF]/[0.05] p-4 text-xs leading-relaxed text-[#4E5969]">
          💡 <b className="text-[#165DFF]">分账规则</b>：老师下载你的资源时支付积分，其中 <b className="text-[#00A870]">80% 归你</b>，平台抽取 20% 用于服务器与运营。同一用户 24 小时内重复下载不会重复扣分，你也只会收到一次分成。
        </div>
      </div>

      <ResourceUploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} onSuccess={load} />
    </div>
  )
}

function StatCard({ icon, label, value, unit, accent, highlight }: { icon: string; label: string; value: number; unit: string; accent: string; highlight?: boolean }) {
  return (
    <div className={`rounded-2xl bg-gradient-to-br ${accent} border border-[#1D2129]/[0.06] p-6`}>
      <div className="mb-3 flex items-center justify-between">
        <span className="text-2xl">{icon}</span>
        <span className="text-xs text-[#4E5969]">{label}</span>
      </div>
      <div className={`text-3xl font-bold ${highlight ? 'text-[#D97706]' : 'text-[#1D2129]'}`}>
        {value}<span className="ml-1 text-sm font-normal text-[#4E5969]">{unit}</span>
      </div>
    </div>
  )
}
