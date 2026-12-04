/**
 * 学生端「我的讲义」：讲义列表 + 分享码领取入口
 * 老师发布讲义生成分享码 → 学生在此输入领取 → 在线阅读与练习
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DashboardHeader from '../../components/layout/DashboardHeader'
import { useAuth } from '../../context/AuthContext'
import {
  claimTextbook,
  fetchMyTextbooks,
  type StudentAssignment,
} from '../../lib/studentTextbookApi'

export default function StudentMyTextbooksPage() {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const studentId = profile?.id ?? ''

  const [items, setItems] = useState<StudentAssignment[]>([])
  const [loading, setLoading] = useState(true)
  const [shareCode, setShareCode] = useState('')
  const [claiming, setClaiming] = useState(false)
  const [msg, setMsg] = useState('')
  const [msgType, setMsgType] = useState<'ok' | 'err'>('ok')

  const load = async () => {
    if (!studentId) return
    setLoading(true)
    try {
      setItems(await fetchMyTextbooks(studentId))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [studentId])

  const handleClaim = async () => {
    if (!shareCode.trim()) { setMsg('请输入分享码'); setMsgType('err'); return }
    setClaiming(true)
    setMsg('')
    try {
      const r = await claimTextbook(shareCode.trim().toUpperCase(), studentId)
      setMsg(r.alreadyClaimed ? '讲义已在你的书架中' : `领取成功：${r.title}`)
      setMsgType('ok')
      setShareCode('')
      await load()
      navigate(`/student/textbook/${encodeURIComponent(r.taskId)}`)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '领取失败')
      setMsgType('err')
    } finally {
      setClaiming(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="我的讲义" subtitle="老师分发的讲义，点开即可阅读与在线练习" featureNavRole="student" />
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        {/* 领取区 */}
        <section className="mb-8 rounded-2xl border border-blue-500/20 bg-white/60 p-6 shadow-xl shadow-blue-900/10">
          <h2 className="mb-1 text-lg font-semibold text-[#1D2129]">领取老师分发的讲义</h2>
          <p className="mb-4 text-sm text-[#4E5969]">输入老师给的 8 位分享码，讲义会出现在下方书架。</p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              value={shareCode}
              onChange={(e) => setShareCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleClaim() }}
              placeholder="如：K7M2PQ9R"
              maxLength={8}
              className="flex-1 rounded-xl border border-[#E5E6EB] bg-white/50 px-4 py-3 text-center text-lg tracking-[0.3em] text-[#1D2129] placeholder:tracking-normal placeholder:text-[#4E5969] focus:border-blue-500/50 focus:outline-none"
            />
            <button
              onClick={() => void handleClaim()}
              disabled={claiming || !studentId}
              className="rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-500 hover:to-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {claiming ? '领取中…' : '领取讲义'}
            </button>
          </div>
          {msg && (
            <p className={`mt-3 text-sm ${msgType === 'ok' ? 'text-[#00A870]' : 'text-[#F53F3F]'}`}>{msg}</p>
          )}
        </section>

        {/* 书架 */}
        <section>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-[#1D2129]">我的书架</h2>
            <span className="text-sm text-[#86909C]">共 {items.length} 份讲义</span>
          </div>
          {loading ? (
            <div className="py-16 text-center text-[#86909C]">加载中…</div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#E5E6EB] bg-white/40 py-16 text-center">
              <div className="mb-3 text-4xl">📚</div>
              <p className="text-[#4E5969]">书架空空</p>
              <p className="mt-1 text-sm text-[#86909C]">向老师索要分享码，领取第一份讲义吧</p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {items.map((it) => (
                <button
                  key={it.id}
                  onClick={() => navigate(`/student/textbook/${encodeURIComponent(it.task_id)}`)}
                  className="group rounded-2xl border border-blue-500/20 bg-white/60 p-5 text-left shadow-lg shadow-blue-900/10 transition hover:-translate-y-1 hover:border-blue-400/40"
                >
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <span className="text-2xl">📖</span>
                    <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] text-[#00A870]">
                      {it.doc_status === 'success' ? '可练习' : '准备中'}
                    </span>
                  </div>
                  <h3 className="mb-1 truncate font-semibold text-[#1D2129] group-hover:text-[#0A9FCF]">{it.title}</h3>
                  <p className="mb-3 text-xs text-[#4E5969]">
                    {[it.subject, it.grade, it.class_name].filter(Boolean).join(' · ') || '教辅讲义'}
                  </p>
                  <div className="flex items-center justify-between text-xs text-[#86909C]">
                    <span>领取于 {new Date(it.created_at).toLocaleDateString('zh-CN')}</span>
                    <span className="text-[#165DFF] group-hover:text-[#0A9FCF]">开始练习 →</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
