import { useEffect, useRef, useState } from 'react'

/** ───────────── 类型 ───────────── */

interface ChatMsg {
  id: string
  role: 'user' | 'assistant'
  content: string
}

interface AgentArtifact {
  name: string
  path: string
  bytes: number
  media_type: string
  download_url?: string
}

interface AgentEvent {
  id: string
  type: 'log' | 'step' | 'final' | 'error' | 'done' | 'local'
  message?: string
  level?: string
  phase?: string
  at?: string
  tool?: string
  seq?: number
  success?: boolean
  summary?: string | null
  error?: string | null
  duration_ms?: number
  artifact?: AgentArtifact | null
  text?: string
  elapsed_ms?: number
  mode?: string
}

type Mode = 'agent' | 'chat'

/** ───────────── 常量 ───────────── */

const QUICK_AGENT = [
  { label: '一句话出讲义', value: '帮我看一下李小明的弱点，挑 3 道立体几何题，再画一张四棱锥示意图，最后生成一份讲义并导出 PDF' },
  { label: '查学情', value: '帮我看一下李小明的薄弱知识点' },
  { label: '生成微卷', value: '根据李小明的薄弱点生成一份巩固微卷' },
]
const QUICK_CHAT = ['怎么按意图组卷？', '怎么导出带公式的讲义？', '积分怎么扣的？']

const SUPPORT_QR_DATAURL = ''
const SUPPORT_PHONE = '400-800-1234'

const TOOL_LABEL: Record<string, string> = {
  Tool_GetStudentWeakness: '学情速查',
  Tool_GetStudentDetail: '学情详情',
  Tool_SearchQuestions: '题库检索',
  Tool_GetQuestionDetail: '题目详情回查',
  Tool_DrawGeometry: '教学绘图',
  Tool_GetQuestionVertices: 'CV 顶点提取',
  Tool_CleanAndOverlay: '原图清洗叠加',
  Tool_MakeDynamicGGB: '动态几何 GGB',
  Tool_GenerateLayout: '讲义排版',
  Tool_GeneratePaper: '组卷导出',
  Tool_GeneratePlan: '规划推演',
  Tool_RegeneratePlan: '规划重推',
  Tool_GenerateRemedy: '巩固微卷',
  Tool_AnalyzePaper: '试卷诊断',
  Tool_ExplainQuestion: '题目解析',
  Tool_GenerateVariant: '变式题',
}

function token() {
  return localStorage.getItem('huaqi.auth.token') || ''
}

type IconKind = 'brain' | 'chart' | 'book' | 'draw' | 'doc' | 'check' | 'warn' | 'spark' | 'dot'

function iconFor(message: string, phase?: string): IconKind {
  if (phase === 'recover' || /执行失败|不可用|小问题|没成功|没取到/.test(message)) return 'warn'
  if (phase === 'intent' || /识别意图|理清你的需求|最佳方案|马上就好/.test(message)) return 'brain'
  if (phase === 'weakness' || /学情|薄弱|错题|失分|作答记录/.test(message)) return 'chart'
  if (phase === 'search' || /检索|题库|筛选|搜题|筛选项/.test(message)) return 'book'
  if (phase === 'draw' || /几何|绘图|DSL|示意图/.test(message)) return 'draw'
  if (phase === 'pdf' || /PDF|排版|渲染|组卷|讲义|微卷/.test(message)) return 'doc'
  if (phase === 'plan' || /政策|推演|路线图|规划/.test(message)) return 'brain'
  if (/完成|已完成|全部完成/.test(message)) return 'check'
  if (/汇总|回执/.test(message)) return 'spark'
  return 'dot'
}

/** 全内联 SVG 图标：无图标库、不依赖 emoji 字体，截图与真机一致 */
function StageIcon({ kind, size = 13 }: { kind: IconKind; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (kind) {
    case 'brain': return <svg {...common}><path d="M9.5 4.5A2.5 2.5 0 0 0 7 7a2.5 2.5 0 0 0-1.5 4.5A2.5 2.5 0 0 0 6 16a2.5 2.5 0 0 0 3.5 3.5zM14.5 4.5A2.5 2.5 0 0 1 17 7a2.5 2.5 0 0 1 1.5 4.5A2.5 2.5 0 0 1 18 16a2.5 2.5 0 0 1-3.5 3.5z" /><path d="M12 4v16" /></svg>
    case 'chart': return <svg {...common}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
    case 'book': return <svg {...common}><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" /><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" /></svg>
    case 'draw': return <svg {...common}><path d="m12 3 2.1 5.9L20 11l-5.9 2.1L12 19l-2.1-5.9L4 11l5.9-2.1z" /><path d="m19 17 .6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" /></svg>
    case 'doc': return <svg {...common}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>
    case 'check': return <svg {...common}><path d="m5 13 4 4L19 7" /></svg>
    case 'warn': return <svg {...common}><path d="M12 4 2.5 20h19z" /><path d="M12 10v4M12 17h.01" /></svg>
    case 'spark': return <svg {...common}><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="m19 16 .7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z" /></svg>
    default: return <svg {...common}><circle cx="12" cy="12" r="3" /></svg>
  }
}

/** 回执里模型会复述服务器绝对路径，前端统一替换为产物卡片提示 */
function cleanSummary(text: string) {
  return String(text || '')
    .replace(/`?\/var\/teacher-api\/artifacts\/agent\/[\w.-]+`?/g, '（见下方产物卡片）')
    .replace(/服务器本地[：:]?\s*/g, '')
}

function formatSize(bytes?: number) {
  if (!bytes) return ''
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${(bytes / 1024).toFixed(0)}KB`
}

/** 人工兜底卡片 */
function HandoffCard() {
  return (
    <div className="msg-enter mt-2 rounded-2xl border border-[#165DFF]/25 bg-gradient-to-br from-[#F7F9FC] to-white p-4 shadow-sm">
      <p className="mb-3 text-sm font-semibold text-[#1D2129]">已为你转接人工客服</p>
      <div className="flex gap-3">
        <div className="shrink-0 rounded-xl bg-white p-2 ring-1 ring-slate-100">
          {SUPPORT_QR_DATAURL
            ? <img src={SUPPORT_QR_DATAURL} alt="客服微信二维码" className="h-[108px] w-[108px] object-contain" />
            : <div className="flex h-[108px] w-[108px] flex-col items-center justify-center rounded-lg bg-[#165DFF]/5 text-[11px] text-[#86909C]">客服二维码<br />待配置</div>}
        </div>
        <div className="min-w-0 flex-1 text-xs leading-relaxed text-[#4E5969]">
          <p className="mb-1 font-medium">备注「学校+姓名」获得一对一答疑</p>
          <p className="mb-1">或拨打</p>
          <a href={`tel:${SUPPORT_PHONE}`} className="text-sm font-semibold text-[#165DFF] hover:underline">{SUPPORT_PHONE}</a>
        </div>
      </div>
    </div>
  )
}

/** 产物下载卡片 */
function ArtifactCard({ artifact }: { artifact: AgentArtifact }) {
  const [downloading, setDownloading] = useState(false)
  const isPdf = artifact.name.toLowerCase().endsWith('.pdf')
  const download = async () => {
    if (downloading) return
    setDownloading(true)
    try {
      const url = artifact.download_url || `/api/agent/artifacts/${encodeURIComponent(artifact.name)}`
      const resp = await fetch(url, { headers: { Authorization: `Bearer ${token()}` } })
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({})))?.message || '下载失败')
      const blob = await resp.blob()
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = artifact.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000)
    } catch (e) {
      console.warn('[Copilot] 产物下载失败', e)
    } finally {
      setDownloading(false)
    }
  }
  return (
    <div className="msg-enter mt-2 flex items-center gap-3 rounded-xl border border-[#E5E6EB] bg-white p-3 shadow-[0_2px_12px_rgba(29,33,41,0.05)]">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white ${isPdf ? 'bg-gradient-to-br from-[#F76560] to-[#E0413B]' : 'bg-gradient-to-br from-[#165DFF] to-[#0E40D8]'}`}>
        {isPdf
          ? <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>
          : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m4 17 5-5 4 4 3-3 4 4" /></svg>}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-semibold text-[#1D2129]">{isPdf ? '讲义 / 试卷 PDF' : '教学示意图'}</p>
        <p className="truncate text-[10px] text-[#86909C]" title={artifact.name}>{artifact.name} · {formatSize(artifact.bytes)}</p>
      </div>
      <button type="button" onClick={download} disabled={downloading}
        className="shrink-0 rounded-lg bg-[#165DFF]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#165DFF] transition hover:bg-[#165DFF]/20 disabled:opacity-50">
        {downloading ? '下载中…' : '下载'}
      </button>
    </div>
  )
}

/** ───────────── 主组件 ───────────── */

export default function AiCopilot() {
  const [mode, setMode] = useState<Mode>('agent')
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [events, setEvents] = useState<AgentEvent[]>([])
  const [final, setFinal] = useState<{ summary: string; artifacts: AgentArtifact[]; mode?: string; model_provider?: string; elapsed_ms?: number } | null>(null)
  const [chat, setChat] = useState<ChatMsg[]>([
    { id: 'welcome', role: 'assistant', content: '您好，我是「小祺」。组卷、导讲义、学情诊断、积分规则都可以问我。' },
  ])
  const [chatLoading, setChatLoading] = useState(false)
  const [showHandoff, setShowHandoff] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (open && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [events, final, chat, chatLoading, showHandoff, open])

  useEffect(() => () => abortRef.current?.abort(), [])

  const pushEvent = (event: AgentEvent) => {
    setEvents((prev) => [...prev, { ...event, id: event.id || `e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }])
  }

  /** Agent：SSE 流式接收思考链路 */
  const runAgent = async (text: string) => {
    const instruction = text.trim()
    if (!instruction || busy) return
    setInput('')
    setBusy(true)
    setFinal(null)
    setEvents([])
    pushEvent({ type: 'local', message: '正在连接主脑…' })
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const resp = await fetch('/api/agent/run-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
        body: JSON.stringify({ instruction }),
        signal: controller.signal,
      })
      if (!resp.ok || !resp.body) {
        const detail = await resp.json().catch(() => ({}))
        throw new Error(detail?.message || `主脑连接失败（HTTP ${resp.status}）`)
      }
      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const blocks = buffer.split('\n\n')
        buffer = blocks.pop() || ''
        for (const block of blocks) {
          const line = block.split('\n').find((l) => l.startsWith('data:'))
          if (!line) continue
          let event: AgentEvent
          try { event = JSON.parse(line.slice(5).trim()) } catch { continue }
          if (event.type === 'final') {
            setFinal({ summary: event.message || event.summary || '', artifacts: (event as any).artifacts || [], mode: event.mode, model_provider: (event as any).model_provider, elapsed_ms: event.elapsed_ms })
          } else {
            pushEvent(event)
          }
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        pushEvent({ type: 'error', message: e?.message || '主脑执行失败' })
      }
    } finally {
      abortRef.current = null
      setBusy(false)
    }
  }

  /** 咨询：保留原有问答与人工兜底 */
  const sendChat = async (text: string) => {
    const q = text.trim()
    if (!q || chatLoading) return
    setShowHandoff(false)
    const history = chat.filter((m) => m.id !== 'welcome').map((m) => ({ role: m.role, content: m.content }))
    setChat((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', content: q }])
    setInput('')
    setChatLoading(true)
    try {
      const resp = await fetch('/api/student/copilot/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: q, history }),
      })
      const data = await resp.json()
      if (!resp.ok || !data.success) throw new Error(data?.message || '服务暂时不可用')
      setChat((prev) => [...prev, { id: `a-${Date.now()}`, role: 'assistant', content: data.reply || '抱歉，我没太理解，可以说得更具体些吗？' }])
      if (data.handoff) setShowHandoff(true)
    } catch {
      setChat((prev) => [...prev, { id: `a-${Date.now()}`, role: 'assistant', content: '网络有点忙，我先帮你转接人工客服。' }])
      setShowHandoff(true)
    } finally {
      setChatLoading(false)
    }
  }

  const send = () => { if (mode === 'agent') void runAgent(input); else void sendChat(input) }
  const stage = (() => {
    if (!busy) return '就绪'
    const lastLog = [...events].reverse().find((e) => e.type === 'log')
    const phase = lastLog?.phase || ''
    const last = lastLog?.message || ''
    if (phase === 'intent' || /理清你的需求|最佳方案|马上就好/.test(last)) return '理解需求'
    if (phase === 'weakness' || /学情|薄弱|错题|失分/.test(last)) return '查询学情'
    if (phase === 'search' || /检索|题库|筛选/.test(last)) return '检索题库'
    if (phase === 'draw' || /几何|绘图|示意图/.test(last)) return '绘制教学图'
    if (phase === 'pdf' || /PDF|排版|渲染|组卷|讲义/.test(last)) return '排版产物'
    if (phase === 'plan' || /政策|推演|路线图/.test(last)) return '推演规划'
    return '执行中'
  })()

  return (
    <>
      {/* ─── 抽屉 ─── */}
      {open && (
        <aside className="drawer-enter fixed bottom-[92px] right-5 z-[70] flex h-[min(690px,calc(100vh-132px))] w-[min(440px,calc(100vw-32px))] flex-col overflow-hidden rounded-[22px] border border-white/70 bg-white/95 shadow-[0_18px_60px_rgba(29,33,41,0.18)] backdrop-blur-xl">
          {/* 头部 */}
          <div className="relative overflow-hidden border-b border-slate-100 bg-gradient-to-r from-[#F5F8FF] via-white to-[#F7F9FC] px-4 pb-3 pt-3.5">
            <div className="pointer-events-none absolute -right-6 -top-10 h-28 w-28 rounded-full bg-[#165DFF]/10 blur-2xl" />
            <div className="relative flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="relative flex h-10 w-10 items-center justify-center rounded-[13px] bg-gradient-to-br from-[#165DFF] to-[#6E5BFF] shadow-lg shadow-blue-500/25">
                  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2.8 13.9 9l6.2 1.9-6.2 2L12 19l-1.9-6.1L4 10.9 10.1 9z" />
                    <path d="M18.8 17.2 19.5 19.4l2.2.7-2.2.7-.7 2.2-.7-2.2-2.2-.7 2.2-.7z" />
                  </svg>
                  {busy && <span className="absolute inset-0 animate-ping rounded-[13px] bg-white/25" />}
                </span>
                <div>
                  <p className="text-[14px] font-bold tracking-wide text-[#1D2129]">AI 助教 · 小祺</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-[#86909C]">
                    <span className={`h-1.5 w-1.5 rounded-full ${busy ? 'animate-pulse bg-amber-400' : 'bg-emerald-400'}`} />
                    {busy ? `主脑运行中 · ${stage}` : '主脑在线 · 31 个工具待命'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setOpen(false)} title="收起"
                className="rounded-lg p-1.5 text-[#86909C] transition hover:bg-slate-100 hover:text-[#1D2129]">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
            {/* 模式切换 */}
            <div className="relative mt-3 flex gap-1 rounded-xl bg-slate-100/80 p-1">
              {([['agent', '工作指令'], ['chat', '问答咨询']] as [Mode, string][]).map(([key, label]) => (
                <button key={key} type="button" onClick={() => setMode(key)}
                  className={`flex-1 rounded-lg py-1.5 text-[11.5px] font-semibold transition ${
                    mode === key ? 'bg-white text-[#165DFF] shadow-sm' : 'text-[#86909C] hover:text-[#4E5969]'
                  }`}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 内容区 */}
          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {mode === 'agent' ? (
              <>
                <div className="msg-enter rounded-2xl rounded-tl-sm border border-[#165DFF]/10 bg-gradient-to-br from-[#F5F8FF] to-white px-3.5 py-3 text-[12px] leading-relaxed text-[#4E5969]">
                  用一句话使唤我。我会把「思考链路」实时摊开给你看，完成后产物可以直接下载。
                </div>

                {events.length === 0 && !busy && (
                  <div className="space-y-1.5 pt-1">
                    <p className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[#86909C]">试试这些指令</p>
                    {QUICK_AGENT.map((q) => (
                      <button key={q.label} type="button" onClick={() => void runAgent(q.value)}
                        className="flex w-full items-center gap-2 rounded-xl border border-slate-100 bg-white px-3 py-2 text-left text-[11.5px] text-[#4E5969] transition hover:border-[#165DFF]/30 hover:bg-[#F7F9FC]">
                        <span>{q.label}</span>
                      </button>
                    ))}
                  </div>
                )}

                {events.length > 0 && (
                  <div className="msg-enter relative space-y-2 pl-1">
                    <div className="absolute bottom-3 left-[13px] top-3 w-px bg-gradient-to-b from-[#165DFF]/30 via-[#165DFF]/10 to-transparent" />
                    {events.map((event, i) => {
                      if (event.type === 'final') return null
                      const message = event.message || event.summary || event.error || ''
                      const isStep = event.type === 'step'
                      const isRecover = event.level === 'recover' || event.phase === 'recover' || event.level === 'degrade' || event.phase === 'degrade'
                      const isCritical = event.type === 'critical' || event.node === 'critical'
                      const isFix = event.type === 'fix'
                      const isQA = event.type === 'qa'
                      const isError = isCritical || event.type === 'error' || event.success === false || event.level === 'warn'
                      const isLast = i === events.length - 1
                      const iconKind = iconFor(message, event.phase)
                      return (
                        <div key={event.id} className="relative flex gap-2.5">
                          <span className={`relative z-10 mt-0.5 flex h-[25px] w-[25px] shrink-0 items-center justify-center rounded-full text-[11px] ${
                            isError ? 'bg-rose-50 text-rose-500'
                              : (isRecover || isFix || isQA) ? 'bg-amber-50 text-amber-500'
                              : isStep ? 'bg-[#165DFF]/10 text-[#165DFF]' : 'bg-slate-100 text-slate-500'
                          } ${isLast && busy ? 'ring-2 ring-[#165DFF]/20 animate-pulse' : ''}`}>
                            {isStep ? <StageIcon kind="spark" size={12} /> : <StageIcon kind={iconKind} size={isError || isRecover ? 13 : 14} />}
                          </span>
                          <div className={`min-w-0 flex-1 rounded-xl px-3 py-2 text-[11.5px] leading-relaxed ${
                            isError ? 'border border-rose-200 bg-rose-50/70 text-rose-700'
                              : (isRecover || isFix || isQA) ? 'border border-amber-100 bg-amber-50/60 text-amber-700'
                              : event.phase === 'intent' ? 'bg-[#F5F8FF] text-[#4E5969]' : 'bg-[#F7F9FC] text-[#4E5969]'
                          }`}>
                            {isStep ? (
                              <>
                                <span className="font-semibold text-[#1D2129]">{TOOL_LABEL[event.tool || ''] || event.tool}</span>
                                <span className="ml-1.5 text-[10px] text-[#86909C]">{event.duration_ms}ms</span>
                                <p className="mt-0.5 break-words">{event.summary || event.error}</p>
                              </>
                            ) : (
                              <>
                                {(isQA || isFix || isCritical) && (
                                  <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${isCritical ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>
                                    {isCritical ? 'CRITICAL' : isFix ? 'FIXER' : `QA·${event.verdict || ''}`}
                                  </span>
                                )}
                                <span className="break-words">{message}</span>
                              </>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {busy && events.length === 0 && (
                  <div className="flex gap-1 rounded-2xl border border-slate-100 bg-[#F7F9FC] px-4 py-3">
                    {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#165DFF]" style={{ animationDelay: `${i * 0.15}s` }} />)}
                  </div>
                )}

                {final && (
                  <div className="msg-enter rounded-2xl border border-[#165DFF]/20 bg-gradient-to-br from-[#F5F8FF] to-white p-3.5">
                    <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-[#165DFF]">
                      <StageIcon kind="spark" size={12} /> 已完成
                      <span className="font-normal text-[#86909C]">
                        · {final.model_provider === 'fast-rules' || final.model_provider === 'doubao(fast)' ? '极速模式' : final.mode === 'deepseek-function-calling' ? 'AI 意图识别' : '确定性降级'} · {((final.elapsed_ms || 0) / 1000).toFixed(1)}s
                      </span>
                    </p>
                    <p className="whitespace-pre-wrap text-[12px] leading-[1.75] text-[#1D2129]">{cleanSummary(final.summary)}</p>
                    {final.artifacts?.length > 0 && (
                      <div className="mt-3 space-y-2 border-t border-[#165DFF]/10 pt-3">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-[#86909C]">产物 · 点击下载</p>
                        {final.artifacts.map((a) => <ArtifactCard key={a.name} artifact={a} />)}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                {chat.map((m) => (
                  <div key={m.id} className={`msg-enter flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-[12px] leading-relaxed ${
                      m.role === 'user' ? 'rounded-br-sm bg-[#165DFF] text-white' : 'rounded-bl-sm border border-slate-100 bg-[#F7F9FC] text-[#4E5969]'
                    }`}>{m.content}</div>
                  </div>
                ))}
                {chatLoading && (
                  <div className="flex gap-1 rounded-2xl rounded-bl-sm border border-slate-100 bg-[#F7F9FC] px-4 py-3">
                    {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#165DFF]" style={{ animationDelay: `${i * 0.15}s` }} />)}
                  </div>
                )}
                {showHandoff && <HandoffCard />}
                {chat.length <= 3 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {QUICK_CHAT.map((q) => (
                      <button key={q} type="button" onClick={() => void sendChat(q)} disabled={chatLoading}
                        className="rounded-full border border-[#165DFF]/25 bg-[#165DFF]/5 px-3 py-1 text-[11px] text-[#165DFF] transition hover:bg-[#165DFF]/15 disabled:opacity-50">{q}</button>
                    ))}
                    <button type="button" onClick={() => void sendChat('转人工')} disabled={chatLoading}
                      className="rounded-full border border-slate-200 px-3 py-1 text-[11px] text-[#4E5969] transition hover:border-[#165DFF]/40 hover:text-[#165DFF] disabled:opacity-50">转人工</button>
                  </div>
                )}
              </>
            )}
          </div>

          {/* 输入区 */}
          <div className="border-t border-slate-100 bg-white px-3 pb-3 pt-2.5">
            {mode === 'agent' && busy && (
              <button type="button" onClick={() => abortRef.current?.abort()}
                className="mb-2 w-full rounded-lg border border-slate-200 py-1 text-[10.5px] text-[#86909C] transition hover:border-rose-200 hover:text-rose-500">
                停止执行
              </button>
            )}
            <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-[#FAFBFC] px-3 py-2 transition focus-within:border-[#165DFF]/50 focus-within:bg-white">
              <textarea rows={2} value={input} onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
                placeholder={mode === 'agent' ? '一句话描述任务，Enter 发送…' : '输入你的问题…'}
                className="max-h-28 min-h-[38px] flex-1 resize-none bg-transparent text-[12px] leading-relaxed text-[#1D2129] outline-none placeholder:text-[#B0B6C0]" />
              <button type="button" onClick={send} disabled={busy || chatLoading || !input.trim()}
                title="发送"
                className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#165DFF] to-[#0E40D8] text-white shadow-md shadow-blue-500/25 transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-40">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m4 12 16-8-6 16-2.6-6.3z" /><path d="m11.4 13.7 8.6-9.7" /></svg>
              </button>
            </div>
            <p className="mt-1.5 px-1 text-[10px] text-[#B0B6C0]">
              {mode === 'agent' ? 'Agent 会真实调用平台工具并生成产物 · 身份由登录态自动反查' : '咨询服务时间：工作日 9:00–18:00'}
            </p>
          </div>
        </aside>
      )}

      {/* ─── 全局悬浮球 ─── */}
      <button type="button" onClick={() => setOpen((v) => !v)} title="AI 助教 · 小祺"
        className={`fixed bottom-6 right-5 z-[70] flex h-14 w-14 items-center justify-center rounded-full transition-all duration-300 hover:scale-105 ${
          open
            ? 'bg-white shadow-[0_8px_28px_rgba(29,33,41,0.16)] ring-2 ring-[#165DFF]/30'
            : 'bg-gradient-to-br from-[#165DFF] via-[#3C6BFF] to-[#6E5BFF] shadow-[0_8px_28px_rgba(22,93,255,0.36)] hover:shadow-[0_10px_34px_rgba(22,93,255,0.48)]'
        }`}>
        {open ? (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#165DFF" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        ) : (
          <>
            {!busy && <span className="absolute h-14 w-14 animate-ping rounded-full bg-[#165DFF]/20" />}
            <svg className="relative" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2.8 13.9 9l6.2 1.9-6.2 2L12 19l-1.9-6.1L4 10.9 10.1 9z" />
              <path d="M18.8 17.2 19.5 19.4l2.2.7-2.2.7-.7 2.2-.7-2.2-2.2-.7 2.2-.7z" />
            </svg>
          </>
        )}
      </button>
    </>
  )
}
