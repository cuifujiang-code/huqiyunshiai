import { useCallback, useEffect, useState } from 'react'
import DashboardHeader from '../../components/layout/DashboardHeader'
import {
  fetchAdminStats,
  fetchAdminUsers,
  giftUserMembershipDays,
  setUserMembershipExpiry,
  banUser,
  fetchBannedUsers,
  type AdminStats,
  type AdminUserRow,
} from '../../lib/adminApi'
import { fetchAdminResources, rejectResource, type ResourceItem } from '../../lib/resourceApi'
import { fetchAgentHealth, notifyBrainIntervention, type AgentHealthRow } from '../../lib/agentHealthApi'
import { btnSecondary, inputClass } from '../../types/teacher'

const ROLE_LABELS: Record<string, string> = {
  teacher: '教师',
  student: '学生',
  admin: '管理员',
}

const MEMBERSHIP_LABELS: Record<string, string> = {
  free: '免费',
  teacher_monthly: '教师月费',
  teacher_yearly: '教师年费',
  student_per_use: '学生按次',
  student_yearly: '学生年费',
}

function formatDate(iso: string | null) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function AdminDashboardPage() {
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<string | null>(null)
  const [actionUserId, setActionUserId] = useState<string | null>(null)
  const [bannedIds, setBannedIds] = useState<Set<string>>(new Set())
  const [resources, setResources] = useState<ResourceItem[]>([])
  const [resourceTotal, setResourceTotal] = useState(0)
  const [resourcePage, setResourcePage] = useState(1)
  const [adminToken, setAdminToken] = useState(() => localStorage.getItem('resource_admin_token') || '')
  // 多智能体状态感知看板
  const [agentHealth, setAgentHealth] = useState<AgentHealthRow[]>([])
  const [agentHealthLoading, setAgentHealthLoading] = useState(false)
  const [notifyingBrain, setNotifyingBrain] = useState(false)

  const pageSize = 15
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  const loadStats = useCallback(async () => {
    try {
      setStats(await fetchAdminStats())
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '加载统计失败')
    }
  }, [])

  const loadUsers = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchAdminUsers({ page, pageSize, keyword })
      setUsers(data.items)
      setTotal(data.total)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '加载用户失败')
    } finally {
      setLoading(false)
    }
  }, [page, keyword])

  useEffect(() => {
    void loadStats()
  }, [loadStats])

  useEffect(() => {
    void loadUsers()
  }, [loadUsers])

  const loadBanned = useCallback(async () => {
    try {
      const list = await fetchBannedUsers()
      setBannedIds(new Set(list.map((u) => u.id)))
    } catch { /* 静默：风控列表加载失败不影响用户列表 */ }
  }, [])

  const loadResources = useCallback(async () => {
    try {
      const data = await fetchAdminResources({ page: resourcePage, pageSize: 20 })
      setResources(data.items)
      setResourceTotal(data.total)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '加载资源列表失败')
    }
  }, [resourcePage])

  useEffect(() => { void loadBanned() }, [loadBanned])
  useEffect(() => { void loadResources() }, [loadResources])

  const loadAgentHealth = useCallback(async () => {
    setAgentHealthLoading(true)
    try {
      setAgentHealth(await fetchAgentHealth(false))
    } catch { /* 看板加载失败不影响后台管理主功能 */ }
    finally { setAgentHealthLoading(false) }
  }, [])

  useEffect(() => {
    void loadAgentHealth()
    const timer = window.setInterval(() => { void loadAgentHealth() }, 15000)
    return () => window.clearInterval(timer)
  }, [loadAgentHealth])

  const handleNotifyBrain = async () => {
    const degraded = agentHealth.filter((r) => r.state === 'degraded').map((r) => r.name)
    setNotifyingBrain(true)
    try {
      await notifyBrainIntervention(degraded.length ? `检测到降级运行：${degraded.join('、')}` : '请求主脑巡检各智能体健康状态')
      setMessage('已通知主脑介入')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '通知主脑失败')
    } finally { setNotifyingBrain(false) }
  }

  const handleBan = async (user: AdminUserRow) => {
    const banned = !bannedIds.has(user.id)
    const reason = banned ? window.prompt('封禁原因（会记录在 profiles.ban_reason）', '违规上传 / 风控处置') : ''
    if (banned && reason === null) return
    setActionUserId(user.id)
    try {
      await banUser(user.id, banned, reason || '')
      setMessage(banned ? `已封禁 ${user.phoneMasked}，该账号所有 API 将返回 403` : `已解封 ${user.phoneMasked}`)
      await loadBanned()
      await loadUsers()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '风控操作失败')
    } finally { setActionUserId(null) }
  }

  const handleReject = async (r: ResourceItem) => {
    const reason = window.prompt('驳回原因（会展示在上传者「我的空间」）', '含第三方水印 / 商业 Logo')
    if (reason === null) return
    setActionUserId(r.id)
    try {
      const data = await rejectResource(r.id, reason || '管理员风控驳回')
      setMessage(data.message || `已驳回《${r.title}》，买家积分已全额退还`)
      await loadResources()
      await loadStats()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '驳回失败')
    } finally { setActionUserId(null) }
  }

  const handleSearch = () => {
    setKeyword(searchInput.trim())
    setPage(1)
  }

  const handleRenew = async (user: AdminUserRow) => {
    const raw = prompt(
      '设置会员到期时间（格式 YYYY-MM-DD，留空表示取消会员）',
      user.expires_at ? user.expires_at.slice(0, 10) : '',
    )
    if (raw === null) return

    setActionUserId(user.id)
    try {
      const expiresAt = raw.trim() ? new Date(`${raw.trim()}T23:59:59`).toISOString() : null
      await setUserMembershipExpiry(user.id, expiresAt)
      setMessage('会员到期时间已更新')
      await loadUsers()
      await loadStats()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '更新失败')
    } finally {
      setActionUserId(null)
    }
  }

  const handleGift = async (user: AdminUserRow) => {
    const raw = prompt('赠送会员天数（正整数）', '30')
    if (raw === null) return
    const days = Number.parseInt(raw, 10)
    if (!Number.isFinite(days) || days < 1) {
      setMessage('请输入有效天数')
      return
    }

    setActionUserId(user.id)
    try {
      await giftUserMembershipDays(user.id, days)
      setMessage(`已赠送 ${days} 天会员`)
      await loadUsers()
      await loadStats()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '赠送失败')
    } finally {
      setActionUserId(null)
    }
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="后台管理" backTo="/teacher/dashboard" backLabel="返回" />

      <main className="mx-auto max-w-6xl px-4 py-6">
        {message && (
          <p className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-[#D97706]">
            {message}
          </p>
        )}

        {/* 风控令牌：未创建 role=admin 账号时，用服务端 Admin Token 调用封禁/驳回接口 */}
        <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-rose-500/20 bg-rose-500/[0.04] px-4 py-3">
          <span className="text-xs text-[#4E5969]">风控 Admin Token</span>
          <input
            type="password"
            value={adminToken}
            onChange={(e) => setAdminToken(e.target.value)}
            placeholder="粘贴 .env.local 中的 RESOURCE_ADMIN_TOKEN"
            className={`${inputClass} min-w-[260px] flex-1 py-1.5 text-xs`}
          />
          <button
            type="button"
            className={btnSecondary}
            onClick={() => {
              localStorage.setItem('resource_admin_token', adminToken.trim())
              setMessage(adminToken.trim() ? '风控令牌已保存，封禁/驳回接口将使用服务端鉴权' : '风控令牌已清除')
              void loadBanned(); void loadResources()
            }}
          >
            保存令牌
          </button>
          <span className="text-[11px] text-[#86909C]">仅保存在当前浏览器；与管理员登录态二选一</span>
        </div>

        {/* 统计卡片 */}
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <StatCard title="总用户数" value={stats ? String(stats.totalUsers) : '—'} accent="blue" />
          <StatCard title="今日新增" value={stats ? String(stats.todayNew) : '—'} accent="cyan" />
          <StatCard
            title="今日收入"
            value={stats ? `￥${stats.todayRevenueYuan}` : '—'}
            accent="amber"
            hint="来自 payment_records 表"
          />
        </div>

        {/* 多智能体状态感知看板 */}
        <section className="mb-6 rounded-2xl border border-[#E5E6EB] bg-white/70 p-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-[#1D2129]">活跃智能体状态</h2>
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-[#00A870]">
                各部门并行运转 · 互相兜底
              </span>
              {agentHealthLoading && <span className="text-[11px] text-[#86909C]">刷新中…</span>}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void loadAgentHealth()}
                className={btnSecondary}
                disabled={agentHealthLoading}
              >
                ↻ 刷新
              </button>
              <button
                onClick={() => void handleNotifyBrain()}
                disabled={notifyingBrain}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-[#D97706] transition hover:bg-amber-500/20 disabled:opacity-40"
              >
                {notifyingBrain ? '通知中…' : '⚡ 通知主脑干预'}
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {agentHealth.map((row) => {
              const isDegraded = row.state === 'degraded'
              const isBusy = row.state === 'busy'
              const dot = isDegraded ? 'bg-red-500' : isBusy ? 'bg-amber-500' : row.state === 'idle' ? 'bg-slate-300' : 'bg-emerald-500'
              return (
                <div
                  key={row.key}
                  className={`rounded-xl border p-3 ${isDegraded ? 'border-red-500/40 bg-red-500/5' : 'border-[#E5E6EB] bg-white'}`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`inline-block h-2 w-2 rounded-full ${dot} ${isBusy ? 'animate-pulse' : ''}`} />
                      <span className="text-sm font-medium text-[#1D2129]">{row.name}</span>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${
                      isDegraded ? 'bg-red-500/15 text-red-600' : isBusy ? 'bg-amber-500/15 text-[#D97706]' : 'bg-emerald-500/15 text-[#00A870]'
                    }`}>{row.stateLabel}</span>
                  </div>
                  <div className="mt-2 flex gap-3 text-[11px] text-[#4E5969]">
                    <span>运行中 <b className="text-[#1D2129]">{row.running}</b></span>
                    <span>排队 <b className="text-[#1D2129]">{row.queued}</b></span>
                    <span>成功率 <b className="text-[#1D2129]">{row.successRate === null ? '—' : `${row.successRate}%`}</b></span>
                  </div>
                  {row.lastMessage && (
                    <p className={`mt-2 truncate text-[11px] ${isDegraded ? 'text-red-500' : 'text-[#86909C]'}`} title={row.lastMessage}>
                      {row.lastMessage}
                    </p>
                  )}
                </div>
              )
            })}
            {agentHealth.length === 0 && !agentHealthLoading && (
              <p className="text-sm text-[#86909C]">暂无活跃智能体任务</p>
            )}
          </div>
        </section>

        {/* 用户列表 */}
        <section className="rounded-2xl border border-[#E5E6EB] bg-white/60 p-4">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-[#1D2129]">用户列表</h2>
            <div className="flex min-w-[200px] flex-1 gap-2">
              <input
                className={`${inputClass} py-2 text-sm`}
                placeholder="搜索手机号"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              />
              <button type="button" className={btnSecondary} onClick={handleSearch}>
                搜索
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#E5E6EB]">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-white/80 text-xs text-[#4E5969]">
                <tr>
                  <th className="px-3 py-2">手机号</th>
                  <th className="px-3 py-2">角色</th>
                  <th className="px-3 py-2">注册时间</th>
                  <th className="px-3 py-2">会员类型</th>
                  <th className="px-3 py-2">会员到期</th>
                  <th className="px-3 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-12 text-center text-[#86909C]">
                      加载中…
                    </td>
                  </tr>
                ) : users.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-12 text-center text-[#86909C]">
                      暂无用户
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr key={u.id} className="border-t border-[#E5E6EB] hover:bg-white/40">
                      <td className="px-3 py-2 font-mono text-[#1D2129]">{u.phoneMasked}</td>
                      <td className="px-3 py-2">
                        <span className="rounded bg-[#F2F3F5] px-2 py-0.5 text-xs">
                          {ROLE_LABELS[u.role] ?? u.role}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-[#4E5969]">{formatDate(u.created_at)}</td>
                      <td className="px-3 py-2 text-[#4E5969]">
                        {MEMBERSHIP_LABELS[u.membership_type] ?? u.membership_type}
                      </td>
                      <td className="px-3 py-2 text-[#4E5969]">{formatDate(u.expires_at)}</td>
                      <td className="px-3 py-2 text-right">
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-xs text-[#0A9FCF] hover:bg-[#F2F3F5]"
                            disabled={actionUserId === u.id}
                            onClick={() => void handleRenew(u)}
                          >
                            开通/续费
                          </button>
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-xs text-[#D97706] hover:bg-[#F2F3F5]"
                            disabled={actionUserId === u.id}
                            onClick={() => void handleGift(u)}
                          >
                            赠送天数
                          </button>
                          <button
                            type="button"
                            className={`rounded px-2 py-1 text-xs hover:bg-[#F2F3F5] ${bannedIds.has(u.id) ? 'text-[#00A870]' : 'text-[#F53F3F]'}`}
                            disabled={actionUserId === u.id || u.role === 'admin'}
                            title={u.role === 'admin' ? '禁止封禁管理员' : ''}
                            onClick={() => void handleBan(u)}
                          >
                            {bannedIds.has(u.id) ? '解封' : '封禁'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex items-center justify-between text-sm text-[#4E5969]">
            <span>共 {total} 人</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                className={btnSecondary}
                onClick={() => setPage((p) => p - 1)}
              >
                上一页
              </button>
              <span>
                {page} / {pageCount}
              </span>
              <button
                type="button"
                disabled={page >= pageCount}
                className={btnSecondary}
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </section>

        {/* 资源风控：一键驳回 + 全额退款 */}
        <section className="mt-6 rounded-2xl border border-rose-500/25 bg-white/60 p-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-[#1D2129]">资源风控 · AI 审核复核</h2>
              <p className="mt-1 text-xs text-[#4E5969]">驳回后资源立即下架，并全额退还所有买家的积分</p>
            </div>
            <button type="button" className={btnSecondary} onClick={() => void loadResources()}>刷新列表</button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[#E5E6EB]">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-white/80 text-xs text-[#4E5969]">
                <tr>
                  <th className="px-3 py-2">资源</th>
                  <th className="px-3 py-2">上传者</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2">AI / 审核说明</th>
                  <th className="px-3 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {resources.length === 0 ? (
                  <tr><td colSpan={5} className="px-3 py-10 text-center text-[#86909C]">暂无资源</td></tr>
                ) : resources.map((r) => {
                  const rejected = r.status === 'rejected' || r.status === 'rejected_by_ai'
                  return (
                    <tr key={r.id} className="border-t border-[#E5E6EB] hover:bg-white/40">
                      <td className="px-3 py-2 text-[#1D2129]">
                        {r.title}
                        <span className="ml-2 text-xs text-[#86909C]">{r.subject} · {r.grade}</span>
                      </td>
                      <td className="px-3 py-2 text-[#4E5969]">{r.uploaderName || r.uploaderId?.slice(0, 8)}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-2 py-0.5 text-xs ${rejected ? 'bg-rose-500/15 text-[#F53F3F]' : r.status === 'approved' ? 'bg-emerald-500/15 text-[#00A870]' : 'bg-amber-500/15 text-[#D97706]'}`}>
                          {r.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-xs text-[#4E5969]">{r.auditReason || r.auditStatus || '—'}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          className="rounded px-2 py-1 text-xs text-[#F53F3F] hover:bg-[#F2F3F5] disabled:opacity-40"
                          disabled={rejected || actionUserId === r.id}
                          onClick={() => void handleReject(r)}
                        >
                          一键驳回
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-sm text-[#4E5969]">
            <span>共 {resourceTotal} 份资源</span>
            <div className="flex items-center gap-2">
              <button type="button" className={btnSecondary} disabled={resourcePage <= 1} onClick={() => setResourcePage((p) => p - 1)}>上一页</button>
              <span>{resourcePage} / {Math.max(1, Math.ceil(resourceTotal / 20))}</span>
              <button type="button" className={btnSecondary} disabled={resourcePage >= Math.ceil(resourceTotal / 20)} onClick={() => setResourcePage((p) => p + 1)}>下一页</button>
            </div>
          </div>
        </section>
      </main>
    </div>
  )
}

function StatCard({
  title,
  value,
  accent,
  hint,
}: {
  title: string
  value: string
  accent: 'blue' | 'cyan' | 'amber'
  hint?: string
}) {
  const border =
    accent === 'amber'
      ? 'border-amber-500/30'
      : accent === 'cyan'
        ? 'border-cyan-500/30'
        : 'border-blue-500/30'
  const text =
    accent === 'amber' ? 'text-[#D97706]' : accent === 'cyan' ? 'text-[#0A9FCF]' : 'text-[#165DFF]'

  return (
    <div className={`rounded-2xl border ${border} bg-white/60 p-5`}>
      <p className="text-sm text-[#4E5969]">{title}</p>
      <p className={`mt-2 text-3xl font-bold ${text}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-[#4E5969]">{hint}</p>}
    </div>
  )
}
