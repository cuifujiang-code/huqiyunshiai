import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

type Notice = {
  id: string
  type: string
  title: string
  content: string
  link?: string | null
  is_read: boolean
  created_at: string
}

const TYPE_STYLE: Record<string, { label: string; bg: string; fg: string }> = {
  remedy_request: { label: '待审核', bg: '#FFF7E6', fg: '#D46B08' },
  assignment_pushed: { label: '新作业', bg: '#E8F3FF', fg: '#165DFF' },
  risk_alert: { label: '红灯', bg: '#FFECE8', fg: '#F53F3F' },
  system: { label: '系统', bg: '#F2F3F5', fg: '#4E5969' },
}

function timeLabel(s: string) {
  const t = new Date(s).getTime()
  if (!Number.isFinite(t)) return ''
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(t).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

/** 全局通知铃铛：教师/学生/家长三端共用，30 秒轮询 + 窗口聚焦刷新 */
export default function NotificationBell({ align = 'right' }: { align?: 'left' | 'right' }) {
  const navigate = useNavigate()
  const [items, setItems] = useState<Notice[]>([])
  const [unread, setUnread] = useState(0)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (silent = false) => {
    if (!localStorage.getItem('huaqi.auth.token')) return
    if (!silent) setLoading(true)
    try {
      const res = await fetch('/api/notifications?limit=20', {
        headers: { Accept: 'application/json' },
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || j?.success === false) throw new Error(j?.message || '通知加载失败')
      setItems(Array.isArray(j.items) ? j.items : [])
      setUnread(Number(j.unread) || 0)
      setError('')
    } catch (e: any) {
      setError(e?.message || '通知暂时无法加载，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(true)
    const timer = window.setInterval(() => void load(true), 30_000)
    const onFocus = () => void load(true)
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const markRead = async (ids: string[]) => {
    if (!ids.length) return
    try {
      const res = await fetch('/api/notifications/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || j?.success === false) throw new Error(j?.message || '标记已读失败')
      setItems((old) => old.map((n) => (ids.includes(n.id) ? { ...n, is_read: true } : n)))
      setUnread(Number(j.unread) || Math.max(0, unread - ids.length))
    } catch (e: any) {
      setError(e?.message || '标记已读失败，请稍后重试')
    }
  }

  const openNotice = (n: Notice) => {
    if (!n.is_read) void markRead([n.id])
    setOpen(false)
    if (n.link) navigate(n.link)
  }

  return (
    <div className="relative shrink-0" ref={boxRef}>
      <button
        type="button"
        title={unread ? `有 ${unread} 条未读通知` : '通知'}
        aria-label="通知"
        onClick={() => { setOpen((v) => !v); if (!open) void load(true) }}
        className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E6EB] text-[#4E5969] transition hover:border-[#165DFF] hover:text-[#165DFF]"
      >
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.4-1.4A2 2 0 0 1 18 14.2V11a6 6 0 0 0-5-5.9V4a1 1 0 1 0-2 0v1.1A6 6 0 0 0 6 11v3.2a2 2 0 0 1-.6 1.4L4 17h5m6 0a3 3 0 1 1-6 0h6z" />
        </svg>
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex min-w-[16px] items-center justify-center rounded-full bg-[#F53F3F] px-1 text-[10px] font-semibold leading-4 text-white shadow">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className={`absolute top-10 z-50 w-[340px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-[#E5E6EB] bg-white shadow-xl ${align === 'left' ? 'left-0' : 'right-0'}`}>
          <div className="flex items-center justify-between border-b border-[#F2F3F5] px-4 py-3">
            <span className="text-[13px] font-semibold text-[#1D2129]">
              消息通知 {unread > 0 && <span className="ml-1 text-[11px] font-normal text-[#F53F3F]">{unread} 条未读</span>}
            </span>
            <button
              type="button"
              disabled={!unread || loading}
              onClick={() => void markRead(items.filter((n) => !n.is_read).map((n) => n.id))}
              className="text-[12px] text-[#165DFF] disabled:cursor-not-allowed disabled:text-[#C9CDD4]"
            >
              全部已读
            </button>
          </div>
          {error && <div className="px-4 py-2 text-[12px] text-[#F53F3F]">{error}</div>}
          <div className="max-h-[360px] overflow-y-auto">
            {items.length === 0 && !loading && (
              <div className="px-6 py-10 text-center">
                <svg className="mx-auto h-10 w-10 text-[#C9CDD4]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M20 13.5V11a8 8 0 0 0-16 0v2.5L2 17h20l-2-3.5ZM9 20h6" />
                </svg>
                <p className="mt-3 text-[13px] text-[#4E5969]">暂时没有新消息</p>
                <p className="mt-1 text-[11px] text-[#86909C]">规划、作业和诊断有新进展时会在这里提醒你</p>
              </div>
            )}
            {items.map((n) => {
              const meta = TYPE_STYLE[n.type] || TYPE_STYLE.system
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => openNotice(n)}
                  className={`flex w-full gap-3 border-b border-[#F7F8FA] px-4 py-3 text-left transition hover:bg-[#F7F9FC] ${n.is_read ? 'opacity-70' : ''}`}
                >
                  <span className="mt-0.5 h-2 w-2 shrink-0 rounded-full" style={{ background: n.is_read ? '#C9CDD4' : meta.fg }} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-[#1D2129]">{n.title}</span>
                      <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px]" style={{ background: meta.bg, color: meta.fg }}>{meta.label}</span>
                    </span>
                    <span className="mt-1 block line-clamp-2 text-[12px] leading-5 text-[#4E5969]">{n.content}</span>
                    <span className="mt-1 block text-[10px] text-[#86909C]">{timeLabel(n.created_at)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
