import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

/**
 * 智能体自检与自愈 · 可视化控制台
 * 真实链路：执行 → QA 质检 →（失败）Fixer 修复 → 复审 → 交付 / CRITICAL
 * 事件全部来自后端 SSE，不做前端假动画。
 */

type CaseItem = {
  caseId: string
  category: string
  note: string
  questionType: string
  hasFigure: boolean
  isChoice: boolean
  optionCount: number
}

type Ev = {
  seq?: number
  at?: string
  type: 'start' | 'stage' | 'qa' | 'fix' | 'critical' | 'final' | 'error'
  node?: string
  message?: string
  verdict?: string | null
  strategy?: string | null
  report?: any
  status?: string
  elapsed_ms?: number
  taskId?: string | null
}

const NODE_LABEL: Record<string, string> = {
  start: '接单', execute: '执行', qa: 'QA 质检', fix: 'Fixer 修复',
  critical: '严重告警', done: '已交付', error: '异常',
}

const CATEGORY_LABEL: Record<string, string> = {
  geometry: '几何图', fold: '翻折', formula: '公式', choice: '选择题', missing_figure: '缺图兜底',
}

function token() {
  return localStorage.getItem('huaqi.auth.token') || ''
}

function issuesOf(ev: Ev): string[] {
  const r = ev.report
  if (!r) return []
  const list = Array.isArray(r.issues) ? r.issues : Array.isArray(r.failed) ? r.failed : []
  return list.map((x: any) => (typeof x === 'string' ? x : x.label || x.code || x.name || JSON.stringify(x))).slice(0, 8)
}

export default function AgentSelfCheckPage() {
  const [cases, setCases] = useState<CaseItem[]>([])
  const [caseId, setCaseId] = useState('g02')
  const [running, setRunning] = useState(false)
  const [events, setEvents] = useState<Ev[]>([])
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [final, setFinal] = useState<Ev | null>(null)
  const [err, setErr] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch('/api/teacher/selfcheck/cases', { headers: { Authorization: `Bearer ${token()}` } })
        const j = await r.json()
        if (j?.success && Array.isArray(j.cases)) {
          setCases(j.cases)
          if (j.cases.length && !j.cases.some((c: CaseItem) => c.caseId === caseId)) setCaseId(j.cases[0].caseId)
        } else setErr(j?.message || '用例加载失败')
      } catch (e: any) { setErr(e?.message || '用例加载失败') }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [events])

  const run = useCallback(async () => {
    if (running) return
    setRunning(true); setErr(''); setEvents([]); setFinal(null); setOpen(new Set())
    const ctrl = new AbortController()
    abortRef.current = ctrl
    try {
      const resp = await fetch('/api/teacher/selfcheck/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
        body: JSON.stringify({ caseId }),
        signal: ctrl.signal,
      })
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`)
      const reader = resp.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const parts = buf.split('\n\n')
        buf = parts.pop() || ''
        for (const part of parts) {
          const line = part.split('\n').find((l) => l.startsWith('data:'))
          if (!line) continue
          try {
            const ev = JSON.parse(line.slice(5).trim()) as Ev
            if (ev.type === 'final') setFinal(ev)
            setEvents((prev) => [...prev, ev])
          } catch { /* 忽略半包 */ }
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setErr(e?.message || '请求失败')
    } finally {
      setRunning(false); abortRef.current = null
    }
  }, [caseId, running])

  const stop = () => { abortRef.current?.abort(); setRunning(false) }
  const toggle = (i: number) => setOpen((p) => { const n = new Set(p); n.has(i) ? n.delete(i) : n.add(i); return n })

  const qaCount = events.filter((e) => e.type === 'qa').length
  const fixCount = events.filter((e) => e.type === 'fix').length
  const critical = events.find((e) => e.type === 'critical')
  const cur = cases.find((c) => c.caseId === caseId)

  return (
    <div className="min-h-screen bg-[#F7F8FA] px-6 py-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-[#1D2129]">智能体自检与自愈 · 控制台</h1>
            <p className="mt-1 text-sm text-[#4E5969]">
              点一次按钮，真实跑一遍「执行 → QA → Fixer 修复 → 复审 → 交付」，全过程实时可见。
            </p>
          </div>
          <div className="flex gap-2 text-xs">
            <Link to="/teacher/agent-tasks" className="rounded-lg border border-[#E5E6EB] bg-white px-3 py-1.5 text-[#4E5969] hover:border-[#165DFF]">任务队列</Link>
            <Link to="/admin/quality-dashboard" className="rounded-lg border border-[#E5E6EB] bg-white px-3 py-1.5 text-[#4E5969] hover:border-[#165DFF]">质量看板（看联动）</Link>
          </div>
        </div>

        {/* 控制条 */}
        <div className="rounded-2xl border border-[#E5E6EB] bg-white p-4">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={caseId}
              onChange={(e) => setCaseId(e.target.value)}
              disabled={running}
              className="rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-[#165DFF] disabled:opacity-50"
            >
              {cases.length === 0 && <option value="g02">g02</option>}
              {cases.map((c) => (
                <option key={c.caseId} value={c.caseId}>
                  {c.caseId} · {CATEGORY_LABEL[c.category] || c.category} · {c.note}
                </option>
              ))}
            </select>
            <button
              onClick={() => void run()}
              disabled={running}
              className="rounded-lg bg-[#165DFF] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {running ? '自检进行中…' : '开始自检'}
            </button>
            {running && (
              <button onClick={stop} className="rounded-lg border border-[#E5E6EB] px-3 py-2 text-sm text-[#4E5969] hover:border-[#F53F3F] hover:text-[#F53F3F]">
                中止
              </button>
            )}
            {cur && (
              <span className="text-xs text-[#86909C]">
                {cur.questionType}{cur.hasFigure ? ' · 带原图' : ''}{cur.isChoice ? ` · ${cur.optionCount} 个选项` : ''}
              </span>
            )}
          </div>
          {err && <div className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-600">{err}</div>}
        </div>

        {/* 指标条 */}
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-[#E5E6EB] bg-white px-4 py-3">
            <div className="text-xs text-[#4E5969]">QA 质检次数</div>
            <div className="mt-1 text-2xl font-bold text-[#1D2129]">{qaCount}</div>
          </div>
          <div className={`rounded-xl border px-4 py-3 ${fixCount > 0 ? 'border-amber-300 bg-amber-50/60' : 'border-[#E5E6EB] bg-white'}`}>
            <div className="text-xs text-[#4E5969]">Fixer 自动修复</div>
            <div className="mt-1 text-2xl font-bold text-[#B45309]">{fixCount}</div>
          </div>
          <div className={`rounded-xl border px-4 py-3 ${critical ? 'border-red-300 bg-red-50' : 'border-[#E5E6EB] bg-white'}`}>
            <div className="text-xs text-[#4E5969]">CRITICAL</div>
            <div className={`mt-1 text-2xl font-bold ${critical ? 'text-red-600' : 'text-[#00A870]'}`}>{critical ? 1 : 0}</div>
          </div>
          <div className="rounded-xl border border-[#E5E6EB] bg-white px-4 py-3">
            <div className="text-xs text-[#4E5969]">最终结果</div>
            <div className="mt-1 text-sm font-semibold text-[#1D2129]">
              {final ? (final.status === 'success' ? `已交付 · ${final.elapsed_ms}ms` : final.status === 'critical' ? '需人工介入' : final.status) : running ? '进行中' : '未开始'}
            </div>
          </div>
        </div>

        {/* CRITICAL 红色警告 */}
        {critical && (
          <div className="mt-3 rounded-xl border-2 border-red-400 bg-red-50 px-4 py-3">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 text-lg">🚨</span>
              <div>
                <div className="text-sm font-semibold text-red-700">经多次修复仍未达标，需人工介入</div>
                <div className="mt-1 text-xs text-red-600">{critical.message}</div>
              </div>
            </div>
          </div>
        )}

        {/* 思考流 */}
        <div className="mt-3 rounded-2xl border border-[#E5E6EB] bg-white">
          <div className="flex items-center justify-between border-b border-[#E5E6EB] px-4 py-2.5">
            <div className="text-sm font-medium text-[#1D2129]">思考与自愈流</div>
            <div className="text-[11px] text-[#86909C]">{events.length} 条事件 · 实时</div>
          </div>
          <div ref={listRef} className="max-h-[560px] overflow-y-auto px-4 py-3">
            {events.length === 0 && !running && (
              <div className="py-10 text-center text-sm text-[#86909C]">选一个用例，点「开始自检」，这里会实时滚动全过程。</div>
            )}
            <ol className="space-y-2">
              {events.map((ev, i) => {
                const isQA = ev.type === 'qa'
                const isFix = ev.type === 'fix'
                const isCrit = ev.type === 'critical'
                const expandable = isQA || isFix || isCrit
                const issueList = issuesOf(ev)
                const tone = isCrit
                  ? 'border-red-300 bg-red-50'
                  : isFix
                    ? 'border-amber-300 bg-amber-50/70'
                    : isQA
                      ? (ev.verdict === 'PASS' ? 'border-emerald-300 bg-emerald-50/70' : 'border-orange-300 bg-orange-50/70')
                      : 'border-[#E5E6EB] bg-white'
                return (
                  <li key={i} className={`rounded-xl border px-3 py-2 ${tone}`}>
                    <div className="flex items-start gap-2">
                      <span className="mt-0.5 shrink-0 rounded bg-white/70 px-1.5 py-0.5 text-[10px] font-semibold text-[#4E5969] ring-1 ring-black/5">
                        {NODE_LABEL[ev.node || ''] || ev.node || ev.type}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm leading-relaxed text-[#1D2129]">{ev.message || '—'}</div>
                        {(ev.strategy || issueList.length > 0) && (
                          <button onClick={() => toggle(i)} className="mt-1 text-[11px] text-[#165DFF] hover:underline">
                            {open.has(i) ? '收起细节' : '展开细节'}
                          </button>
                        )}
                        {open.has(i) && (
                          <div className="mt-1.5 space-y-1 rounded-lg bg-white/80 px-2.5 py-2 text-[11px] text-[#4E5969] ring-1 ring-black/5">
                            {ev.strategy && <div><span className="text-[#86909C]">Fixer 动作：</span>{ev.strategy}</div>}
                            {issueList.length > 0 && (
                              <div>
                                <div className="text-[#86909C]">QA 发现的问题：</div>
                                <ul className="mt-0.5 list-disc pl-4">
                                  {issueList.map((x, k) => <li key={k}>{x}</li>)}
                                </ul>
                              </div>
                            )}
                            {!ev.strategy && issueList.length === 0 && <div>该事件无附加细节</div>}
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 text-[10px] text-[#C9CDD4]">{ev.at ? ev.at.slice(11, 19) : ''}</span>
                    </div>
                  </li>
                )
              })}
            </ol>
            {running && (
              <div className="mt-2 flex items-center gap-2 text-xs text-[#86909C]">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#165DFF]" />
                正在处理，请稍候…
              </div>
            )}
          </div>
        </div>

        <p className="mt-3 text-xs text-[#86909C]">
          说明：本页每次运行都会真实写库计数（自动修复次数、CRITICAL），质量看板每 5 秒轮询，可当场核对数字变化。
        </p>
      </div>
    </div>
  )
}
