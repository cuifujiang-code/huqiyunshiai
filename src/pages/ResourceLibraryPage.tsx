/**
 * 教研资源库（电商化 · 明亮教育风 · 对标学科网）
 * 左侧多级树形导航 + 浅蓝大搜索 + 彩色文档缩略图卡片 + 下载分账
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useWallet } from '../context/WalletContext'
import DashboardHeader from '../components/layout/DashboardHeader'
import {
  fetchResources, downloadResource, saveAuthorizedDownload, refreshDownloadUrl,
  type ResourceItem, type ResourceFilters,
} from '../lib/resourceApi'

const GRADES = ['高一', '高二', '高三']
const YEARS = ['2026', '2025', '2024', '2023', '2022']
const REGIONS = ['浙江', '江苏', '北京', '上海', '广东', '全国']

/** 左侧树：教材 / 高考 / 知识点 / 试题试卷 */
const NAV_TREE = [
  { group: '按教材', icon: '📖', children: ['必修一', '必修二', '选择性必修一', '选择性必修二', '选修'] },
  { group: '按年级', icon: '🎓', children: GRADES },
  { group: '高考专区', icon: '🏆', children: ['高考真题', '模拟卷', '一轮复习', '二轮冲刺', '压轴题'] },
  { group: '知识点', icon: '🧩', children: ['函数与导数', '立体几何', '解析几何', '概率统计', '数列', '三角函数'] },
  { group: '试题试卷', icon: '📄', children: ['单元卷', '期中期末', '名校联考', '专题训练'] },
]

/** 文件类型 → 彩色文档图标（大号、有辨识度） */
const FILE_META: Record<string, { label: string; color: string; bg: string }> = {
  PDF: { label: 'PDF', color: '#F53F3F', bg: '#FFF1F0' },
  DOCX: { label: 'WORD', color: '#165DFF', bg: '#E8F3FF' },
  DOC: { label: 'WORD', color: '#165DFF', bg: '#E8F3FF' },
  PPTX: { label: 'PPT', color: '#FF7D00', bg: '#FFF3E8' },
  PPT: { label: 'PPT', color: '#FF7D00', bg: '#FFF3E8' },
  XLSX: { label: 'EXCEL', color: '#00A870', bg: '#E8FFF3' },
  XLS: { label: 'EXCEL', color: '#00A870', bg: '#E8FFF3' },
  ZIP: { label: 'ZIP', color: '#722ED1', bg: '#F5E8FF' },
  RAR: { label: 'RAR', color: '#722ED1', bg: '#F5E8FF' },
  PNG: { label: 'IMAGE', color: '#0A9FCF', bg: '#E8FAFF' },
  JPG: { label: 'IMAGE', color: '#0A9FCF', bg: '#E8FAFF' },
  JPEG: { label: 'IMAGE', color: '#0A9FCF', bg: '#E8FAFF' },
}
function fileMeta(t: string) {
  return FILE_META[t?.toUpperCase()] || { label: 'FILE', color: '#4E5969', bg: '#F2F3F5' }
}
function isRecent(dateStr: string) {
  const t = Date.parse(dateStr || '')
  return Number.isFinite(t) && Date.now() - t < 7 * 86400 * 1000
}
function formatSize(bytes: number) {
  if (!bytes) return ''
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`
}

/** 文档缩略图：优先真实预览图，否则用彩色纸张示意图 */
function DocThumb({ resource }: { resource: ResourceItem }) {
  const m = fileMeta(resource.fileType)
  const preview = resource.previewUrl && /^(https?:|data:)/i.test(resource.previewUrl) ? resource.previewUrl : ''
  if (preview) {
    return (
      <div className="relative h-[84px] w-[66px] shrink-0 overflow-hidden rounded-lg border border-[#E5E6EB] bg-white">
        <img src={preview} alt="" className="h-full w-full object-cover" />
        <span className="absolute bottom-1 left-1 rounded px-1 text-[9px] font-bold" style={{ color: m.color, background: m.bg }}>{m.label}</span>
      </div>
    )
  }
  return (
    <div className="relative flex h-[84px] w-[66px] shrink-0 flex-col overflow-hidden rounded-lg border border-[#E5E6EB] bg-white shadow-sm">
      <div className="h-[6px] w-full" style={{ background: m.color }} />
      <div className="flex flex-1 flex-col gap-[5px] px-2 py-2.5">
        {[92, 78, 100, 85, 64].map((w, i) => (
          <div key={i} className="h-[3px] rounded-full bg-[#E5E6EB]" style={{ width: `${w}%` }} />
        ))}
      </div>
      <span className="absolute bottom-1.5 left-1/2 -translate-x-1/2 rounded px-1.5 text-[9px] font-extrabold tracking-wide" style={{ color: m.color, background: m.bg }}>
        {m.label}
      </span>
    </div>
  )
}

const PAGE_SIZE = 12

export default function ResourceLibraryPage() {
  const { profile } = useAuth()
  const { wallet, refresh: refreshWallet } = useWallet()
  const navigate = useNavigate()
  const location = useLocation()
  const navRole = location.pathname.startsWith('/student') ? 'student' : 'teacher'
  const userId = profile?.id ?? ''

  const [filters, setFilters] = useState<ResourceFilters>({ sort: 'latest', page: 1, pageSize: PAGE_SIZE })
  const [keywordInput, setKeywordInput] = useState('')
  const [activeNav, setActiveNav] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({ 按教材: true })
  const [items, setItems] = useState<ResourceItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null)

  const page = filters.page || 1
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchResources(filters)
      setItems(data.items)
      setTotal(data.total)
    } catch {
      setItems([]); setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [filters])

  useEffect(() => { const t = setTimeout(load, 180); return () => clearTimeout(t) }, [load])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t) }, [toast])

  const patch = (p: Partial<ResourceFilters>) => setFilters((f) => ({ ...f, ...p, page: 1 }))
  const onSearch = () => patch({ keyword: keywordInput.trim() })
  const onNavSelect = (group: string, child: string) => {
    const key = `${group}:${child}`
    if (activeNav === key) {
      setActiveNav(''); patch({ grade: undefined, school: undefined, keyword: undefined })
    } else {
      setActiveNav(key)
      if (group === '按年级') patch({ grade: child, keyword: undefined })
      else patch({ keyword: child, grade: undefined })
    }
  }

  const onDownload = async (r: ResourceItem) => {
    if (!userId) { navigate('/login', { replace: true }); return }
    if (r.uploaderId === userId) {
      setToast({ text: '这是你上传的资源，无法下载自己的资料', ok: false }); return
    }
    const balance = wallet?.balance ?? 0
    if (r.price > balance) {
      setToast({ text: `积分不足：下载需 ${r.price} 分，当前 ${balance} 分，请在充值中心充值`, ok: false })
      setTimeout(() => navigate('/wallet-center'), 1200)
      return
    }
    setDownloading(r.id)
    try {
      const refId = `resource:${r.id}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`
      const result = await downloadResource(userId, r.id, refId)
      refreshWallet()
      setToast({
        text: result.repeat ? '24 小时内已下载过，本次未重复扣分'
          : result.free ? '免费资源下载成功'
            : `下载成功，扣除 ${result.price} 积分（作者分成 ${result.sellerShare}）`,
        ok: true,
      })
      const dlUrl = result.downloadUrl
      if (dlUrl) {
        try {
          await saveAuthorizedDownload(dlUrl, r.title)
        } catch (dlErr: unknown) {
          try {
            const fresh = await refreshDownloadUrl(userId, r.id)
            await saveAuthorizedDownload(fresh, r.title)
          } catch {
            setToast({ text: (dlErr instanceof Error ? dlErr.message : '文件下载失败') + '（可到「我的空间」重新下载）', ok: false })
          }
        }
      }
      load()
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string; status?: number }
      if (err.code === 'INSUFFICIENT_CREDITS') {
        setToast({ text: '积分不足，请在充值中心充值', ok: false })
        setTimeout(() => navigate('/wallet-center'), 1200)
      } else {
        setToast({ text: err.message || '下载失败，请重试', ok: false })
      }
    } finally {
      setDownloading(null)
    }
  }

  const filterChip = (active: boolean) =>
    `rounded-full px-3 py-1 text-xs font-medium transition ${active
      ? 'bg-[#E8F3FF] text-[#165DFF]'
      : 'bg-white text-[#4E5969] ring-1 ring-[#E5E6EB] hover:text-[#165DFF] hover:ring-[#165DFF]/40'}`

  const filterBar = useMemo(() => (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1 py-3">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-[#4E5969]">年级</span>
        <button className={filterChip(!filters.grade)} onClick={() => patch({ grade: undefined })}>全部</button>
        {GRADES.map((g) => <button key={g} className={filterChip(filters.grade === g)} onClick={() => patch({ grade: g })}>{g}</button>)}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-[#4E5969]">年份</span>
        <select className="select-brand !w-auto !py-1.5 !text-xs" value={filters.year || ''} onChange={(e) => patch({ year: e.target.value })}>
          <option value="">全部</option>
          {YEARS.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-[#4E5969]">地区</span>
        <select className="select-brand !w-auto !py-1.5 !text-xs" value={filters.school || ''} onChange={(e) => patch({ school: e.target.value })}>
          <option value="">全部</option>
          {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>
      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#4E5969]">
        <input type="checkbox" className="accent-[#165DFF]" checked={filters.hasAnswer === 'true'} onChange={(e) => patch({ hasAnswer: e.target.checked ? 'true' : '' })} />
        含答案
      </label>
      <div className="ml-auto flex items-center gap-2">
        {(['latest', 'views', 'downloads'] as const).map((s) => (
          <button key={s} className={filterChip(filters.sort === s)} onClick={() => patch({ sort: s })}>
            {s === 'latest' ? '最新' : s === 'views' ? '最热' : '下载榜'}
          </button>
        ))}
      </div>
    </div>
  ), [filters])

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader
        title="教研资源库"
        backTo={navRole === 'student' ? '/student/dashboard' : '/teacher/dashboard'}
        backLabel="返回工作台"
        featureNavRole={navRole}
      />

      <div className="mx-auto flex max-w-[1600px]" style={{ minHeight: 'calc(100vh - 104px)' }}>
        {/* 左侧分类树：白底 + 选中浅蓝底 + 蓝色左竖线 */}
        <aside className="w-[220px] shrink-0 border-r border-[#E5E6EB] bg-white px-3 py-4">
          <div className="mb-4 flex items-center gap-2 px-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#E8F3FF] text-lg">🌐</span>
            <div>
              <div className="text-sm font-bold text-[#1D2129]">资源分类</div>
              <div className="text-[11px] text-[#86909C]">生态共享 · 按需下载</div>
            </div>
          </div>
          {NAV_TREE.map((node) => {
            const open = expandedGroups[node.group]
            return (
              <div key={node.group} className="mb-1">
                <button
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium text-[#1D2129] transition hover:bg-[#F2F3F5]"
                  onClick={() => setExpandedGroups((g) => ({ ...g, [node.group]: !g[node.group] }))}
                >
                  <span>{node.icon}</span>
                  <span className="flex-1">{node.group}</span>
                  <span className="text-xs text-[#86909C]">{open ? '−' : '+'}</span>
                </button>
                {open && (
                  <div className="ml-4 border-l border-[#E5E6EB] pl-2">
                    {node.children.map((c) => {
                      const key = `${node.group}:${c}`
                      return (
                        <button
                          key={c}
                          className={`block w-full truncate rounded-md px-2 py-1.5 text-left text-xs transition ${activeNav === key
                            ? 'border-l-[3px] border-[#165DFF] bg-[#E8F3FF] pl-1.5 font-semibold text-[#165DFF]'
                            : 'text-[#4E5969] hover:bg-[#F2F3F5] hover:text-[#165DFF]'}`}
                          onClick={() => onNavSelect(node.group, c)}
                        >
                          {c}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
          <div className="mt-5 rounded-xl border border-[#165DFF]/15 bg-[#E8F3FF] p-3 text-xs leading-relaxed text-[#4E5969]">
            💡 上传优质资料，别人下载时你得 <b className="text-[#165DFF]">80%</b> 积分分成，平台仅抽 20%。
          </div>
        </aside>

        {/* 右侧主区 */}
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b border-[#E5E6EB] bg-white px-5 pt-5">
            {/* ★ 电商化大搜索区：浅蓝底 + 大号搜索框 */}
            <div className="relative mb-1 overflow-hidden rounded-2xl bg-gradient-to-r from-[#E8F3FF] via-[#F0F6FF] to-[#E8F3FF] px-6 py-5">
              <div className="absolute -right-10 -top-12 h-44 w-44 rounded-full bg-[#165DFF]/10 blur-2xl" />
              <h1 className="relative mb-1 text-xl font-bold tracking-tight text-[#1D2129]">好资料，让每一节课都更有底气</h1>
              <p className="relative mb-4 text-xs text-[#4E5969]">千万份一线教师精选资源 · 上传即享 80% 积分分成</p>
              <div className="relative flex max-w-2xl items-center gap-2 rounded-xl bg-white px-4 py-2.5 shadow-sm ring-1 ring-[#165DFF]/15 focus-within:ring-2 focus-within:ring-[#165DFF]/40">
                <span className="text-[#86909C]">🔍</span>
                <input
                  className="flex-1 bg-transparent text-sm text-[#1D2129] outline-none placeholder:text-[#86909C]"
                  placeholder="搜试卷、找讲义、下真题"
                  value={keywordInput}
                  onChange={(e) => setKeywordInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && onSearch()}
                />
                <button className="rounded-lg bg-[#165DFF] px-5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0E42D2]" onClick={onSearch}>搜索</button>
              </div>
              <div className="relative mt-3 flex flex-wrap items-center gap-2 text-[11px] text-[#4E5969]">
                <span>热门搜索：</span>
                {['高考真题', '一轮复习', '名校联考', '压轴题'].map((k) => (
                  <button key={k} className="rounded-full bg-white/80 px-2.5 py-0.5 transition hover:text-[#165DFF]" onClick={() => { setKeywordInput(k); patch({ keyword: k }) }}>{k}</button>
                ))}
                {activeNav && <button className="ml-auto rounded-full bg-[#165DFF]/10 px-2.5 py-0.5 font-medium text-[#165DFF]" onClick={() => { setActiveNav(''); patch({ grade: undefined, keyword: undefined }) }}>清除筛选 ✕</button>}
              </div>
            </div>
            {filterBar}
          </div>

          {/* 资源列表 */}
          <div className="flex-1 overflow-y-auto px-5 py-4 page-enter">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm text-[#4E5969]">共 <b className="text-[#165DFF]">{total}</b> 份精选资源</span>
              {navRole === 'teacher' && (
                <button className="btn-brand !px-4 !py-2 text-xs" onClick={() => navigate('/teacher/my-space')}>➕ 上传我的资源</button>
              )}
            </div>
            {loading ? (
              <div className="py-20 text-center text-[#86909C]">加载中…</div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <div className="mb-4 text-5xl opacity-70">📚</div>
                <p className="text-sm text-[#4E5969]">暂无符合条件的资源</p>
                <p className="mt-1 text-xs text-[#86909C]">换个筛选条件试试，或成为第一个上传者</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {items.map((r) => <ResourceCard key={r.id} resource={r} onDownload={() => onDownload(r)} downloading={downloading === r.id} />)}
              </div>
            )}
          </div>

          {/* 分页 */}
          <div className="flex shrink-0 items-center justify-between border-t border-[#E5E6EB] bg-white px-5 py-3 text-sm text-[#4E5969]">
            <span>第 {page} / {pageCount} 页</span>
            <div className="flex items-center gap-3">
              <button disabled={page <= 1} className="rounded-lg border border-[#E5E6EB] px-3 py-1 text-xs disabled:opacity-40 hover:border-[#165DFF] hover:text-[#165DFF]" onClick={() => setFilters((f) => ({ ...f, page: page - 1 }))}>上一页</button>
              <button disabled={page >= pageCount} className="rounded-lg border border-[#E5E6EB] px-3 py-1 text-xs disabled:opacity-40 hover:border-[#165DFF] hover:text-[#165DFF]" onClick={() => setFilters((f) => ({ ...f, page: page + 1 }))}>下一页</button>
            </div>
          </div>
        </div>
      </div>

      {toast && (
        <div className={`fixed bottom-24 left-1/2 z-[9999] -translate-x-1/2 rounded-xl px-5 py-3 text-sm font-medium text-white shadow-lg ${toast.ok ? 'bg-[#00B42A]' : 'bg-[#F53F3F]'}`}>
          {toast.text}
        </div>
      )}
    </div>
  )
}

function ResourceCard({ resource: r, onDownload, downloading }: { resource: ResourceItem; onDownload: () => void; downloading: boolean }) {
  const avatarText = (r.uploaderName || r.uploaderId || '师').slice(0, 1).toUpperCase()
  const isCertified = r.badge === 'AI 安全认证' || r.auditStatus === 'pass'
  return (
    <div className="resource-card group flex flex-col">
      <div className="flex items-start gap-3">
        <DocThumb resource={r} />
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            {r.badge === '精编' && <span className="rounded-full bg-[#F53F3F] px-2 py-0.5 text-[10px] font-bold text-white">精编</span>}
            {r.badge === '独家' && <span className="rounded-full bg-[#722ED1] px-2 py-0.5 text-[10px] font-bold text-white">独家</span>}
            {r.badge && r.badge !== '精编' && r.badge !== '独家' && (
              <span className="rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[10px] font-semibold text-[#165DFF]">{r.badge}</span>
            )}
            {isRecent(r.createdAt) && <span className="rounded-full bg-[#00B42A] px-2 py-0.5 text-[10px] font-bold text-white">最新</span>}
            {isCertified && <span className="rounded-full bg-[#E8FFF3] px-2 py-0.5 text-[10px] font-semibold text-[#00A870]">✓ AI认证</span>}
            {r.price === 0 && <span className="rounded-full bg-[#E8FFF3] px-2 py-0.5 text-[10px] font-semibold text-[#00A870]">免费</span>}
          </div>
          <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-[#1D2129] transition group-hover:text-[#165DFF]" title={r.title}>{r.title}</h3>
          <div className="mt-2 flex flex-wrap gap-1">
            {r.subject && <span className="rounded bg-[#F2F3F5] px-1.5 py-0.5 text-[10px] text-[#4E5969]">{r.subject}</span>}
            {r.grade && <span className="rounded bg-[#F2F3F5] px-1.5 py-0.5 text-[10px] text-[#4E5969]">{r.grade}</span>}
            {r.tags.slice(0, 2).map((t) => <span key={t} className="rounded bg-[#F2F3F5] px-1.5 py-0.5 text-[10px] text-[#4E5969]">{t}</span>)}
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 text-[11px] text-[#86909C]">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#E8F3FF] text-[10px] font-bold text-[#165DFF]">{avatarText}</span>
        <span className="truncate">{r.uploaderName || '华祺老师'}{r.uploaderSchool ? ` · ${r.uploaderSchool}` : ''}</span>
      </div>
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#E5E6EB] pt-3">
        <div className="min-w-0">
          <div className="text-sm font-bold text-[#F53F3F]">{r.price === 0 ? '免费' : `${r.price} 积分`}</div>
          <div className="mt-0.5 shrink-0 text-[11px] text-[#86909C]">浏览 {r.viewCount} · 下载 {r.downloadCount}</div>
        </div>
        <button
          className="shrink-0 rounded-lg bg-[#165DFF] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0E42D2] disabled:opacity-50"
          onClick={onDownload}
          disabled={downloading}
        >
          {downloading ? '处理中…' : r.price === 0 ? '⬇ 免费下载' : `⬇ 立即下载（${r.price}分）`}
        </button>
      </div>
      {r.fileSize > 0 && <span className="sr-only">{formatSize(r.fileSize)}</span>}
    </div>
  )
}
