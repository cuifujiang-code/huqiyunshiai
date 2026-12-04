/**
 * 题库选题抽屉（深筛版）
 *
 * 复用 /api/teacher/questions/search 与 /filter-options：
 *  - 题型 / 难度 / 年份 快捷筛选
 *  - 知识点树（册 → 章）多选
 *  - 多选题目 → 一键批量插入
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export interface PickedQuestion {
  id: string
  content: string
  options?: any
  answer?: string
  analysis?: string
  question_type?: string
  difficulty?: string
}

interface FilterOptions {
  types: { value: string; count: number }[]
  difficulties: { value: string; count: number }[]
  years: { value: string; count: number }[]
  kpTree: { chapter: string; count: number; nodes: { value: string; count: number }[] }[]
}

export interface QuestionPickerDialogProps {
  open: boolean
  onClose: () => void
  onPick: (list: PickedQuestion[]) => void
}

function stripTags(html: string): string {
  return String(html || '')
    .replace(/<img[^>]*>/gi, '［图］')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const EMPTY_OPTS: FilterOptions = { types: [], difficulties: [], years: [], kpTree: [] }

export default function QuestionPickerDialog({ open, onClose, onPick }: QuestionPickerDialogProps) {
  const [keyword, setKeyword] = useState('函数')
  const [opts, setOpts] = useState<FilterOptions>(EMPTY_OPTS)
  const [type, setType] = useState('全部')
  const [difficulty, setDifficulty] = useState('全部')
  const [year, setYear] = useState('全部')
  const [grade, setGrade] = useState('全部')
  const [kps, setKps] = useState<string[]>([])
  const [openChapters, setOpenChapters] = useState<Record<string, boolean>>({})
  const [showKp, setShowKp] = useState(false)

  const [rows, setRows] = useState<PickedQuestion[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [picked, setPicked] = useState<Record<string, PickedQuestion>>({})
  const timer = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    ;(async () => {
      try {
        const token = localStorage.getItem('huaqi.auth.token') || ''
        const res = await fetch('/api/teacher/questions/filter-options', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        })
        const j = await res.json()
        if (j?.success) setOpts({ ...EMPTY_OPTS, ...(j.options || j) })
      } catch { /* ignore */ }
    })()
  }, [open])

  const search = useCallback(async (offset = 0) => {
    setLoading(true)
    setErr('')
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const qs = new URLSearchParams({ keyword, limit: '20', offset: String(offset) })
      if (type !== '全部') qs.set('type', type)
      if (difficulty !== '全部') qs.set('difficulty', difficulty)
      if (year !== '全部') qs.set('year', year)
      if (grade !== '全部') qs.set('grade', grade)
      if (kps.length) qs.set('knowledgePoints', kps.join(','))
      const res = await fetch(`/api/teacher/questions/search?${qs.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const j = await res.json()
      if (!j?.success) throw new Error(j?.message || '搜索失败')
      const list = j.questions || j.items || j.rows || []
      setRows(offset === 0 ? list : (prev) => [...prev, ...list])
      setTotal(Number(j.total || list.length))
    } catch (e: any) {
      setErr(e?.message || '搜索失败')
    } finally {
      setLoading(false)
    }
  }, [keyword, type, difficulty, year, grade, kps])

  useEffect(() => {
    if (!open) return
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => { void search(0) }, 350)
    return () => { if (timer.current) window.clearTimeout(timer.current) }
  }, [open, search])

  const togglePick = (q: PickedQuestion) => {
    setPicked((prev) => {
      const next = { ...prev }
      if (next[q.id]) delete next[q.id]
      else next[q.id] = q
      return next
    })
  }

  const pickedList = useMemo(() => Object.values(picked), [picked])
  const activeFilters = [type, difficulty, year, grade].filter((v) => v !== '全部').length + (kps.length ? 1 : 0)

  if (!open) return null

  const chip = (label: string, active: boolean, onClick: () => void, key?: string) => (
    <button
      key={key || label}
      onClick={onClick}
      className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] transition ${
        active ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600 hover:border-slate-300'
      }`}
    >
      {label}
    </button>
  )

  return (
    <div className="fixed inset-0 z-[125] flex justify-end bg-slate-900/50">
      <div className="flex h-full w-[720px] max-w-[96vw] flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h3 className="text-base font-semibold text-slate-800">从题库选题</h3>
            <p className="text-[11px] text-slate-500">
              共 {total} 道匹配{activeFilters ? ` · 已应用 ${activeFilters} 个筛选` : ''}
            </p>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-slate-500 hover:bg-slate-100" aria-label="关闭">✕</button>
        </div>

        <div className="border-b border-slate-200 px-4 py-3">
          <div className="flex gap-2">
            <input
              autoFocus
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="关键词，如：函数的单调性"
              className="flex-1 rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400"
            />
            <button
              onClick={() => setShowKp((v) => !v)}
              className={`shrink-0 rounded-md border px-3 py-2 text-xs ${
                showKp || kps.length ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600'
              }`}
            >
              知识点{kps.length ? ` (${kps.length})` : ''}
            </button>
          </div>

          {showKp && (
            <div className="mt-2 max-h-52 overflow-y-auto rounded-md border border-slate-200 bg-slate-50/60 p-2">
              {opts.kpTree.length === 0 && <p className="p-2 text-[11px] text-slate-400">暂无知识点数据</p>}
              {opts.kpTree.map((ch) => (
                <div key={ch.chapter} className="mb-1">
                  <button
                    onClick={() => setOpenChapters((p) => ({ ...p, [ch.chapter]: !p[ch.chapter] }))}
                    className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-[12px] font-medium text-slate-700 hover:bg-white"
                  >
                    <span className="text-slate-400">{openChapters[ch.chapter] ? '▾' : '▸'}</span>
                    <span className="truncate">{ch.chapter}</span>
                    <span className="ml-auto shrink-0 text-[10px] text-slate-400">{ch.count}</span>
                  </button>
                  {openChapters[ch.chapter] && (
                    <div className="ml-4 flex flex-wrap gap-1 py-1">
                      {ch.nodes.map((n) => {
                        const on = kps.includes(n.value)
                        return (
                          <button
                            key={n.value}
                            onClick={() => setKps((prev) => (on ? prev.filter((x) => x !== n.value) : [...prev, n.value]))}
                            className={`rounded border px-1.5 py-0.5 text-[11px] ${
                              on ? 'border-blue-500 bg-blue-100 text-blue-700' : 'border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            {n.value}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">年级</span>
            {chip('全部', grade === '全部', () => setGrade('全部'), 'g-all')}
            {['高一', '高二', '高三'].map((g) => chip(g, grade === g, () => setGrade(g), `g-${g}`))}
            <span className="ml-2 text-[11px] text-slate-400">题型</span>
            {chip('全部', type === '全部', () => setType('全部'), 't-all')}
            {opts.types.slice(0, 4).map((t) => chip(t.value, type === t.value, () => setType(t.value), `t-${t.value}`))}
            <span className="ml-2 text-[11px] text-slate-400">难度</span>
            {chip('全部', difficulty === '全部', () => setDifficulty('全部'), 'd-all')}
            {opts.difficulties.slice(0, 4).map((d) => chip(d.value, difficulty === d.value, () => setDifficulty(d.value), `d-${d.value}`))}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">年份</span>
            {chip('全部', year === '全部', () => setYear('全部'), 'y-all')}
            {opts.years.slice(0, 6).map((y) => chip(y.value, year === y.value, () => setYear(y.value), `y-${y.value}`))}
            {activeFilters > 0 && (
              <button
                onClick={() => { setType('全部'); setDifficulty('全部'); setYear('全部'); setGrade('全部'); setKps([]) }}
                className="ml-2 text-[11px] text-blue-600 hover:underline"
              >
                清空筛选
              </button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading && <p className="text-xs text-slate-500">搜索中…</p>}
          {err && <p className="text-xs text-red-600">{err}</p>}
          {!loading && !err && rows.length === 0 && <p className="text-xs text-slate-400">没有结果，换个条件试试</p>}
          <div className="space-y-2">
            {rows.map((r) => {
              const on = !!picked[r.id]
              return (
                <button
                  key={r.id}
                  onClick={() => togglePick(r)}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    on ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-200' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-2 text-[11px] text-slate-400">
                    <span className={`flex h-3.5 w-3.5 items-center justify-center rounded border text-[9px] ${on ? 'border-blue-500 bg-blue-500 text-white' : 'border-slate-300'}`}>
                      {on ? '✓' : ''}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">{r.question_type || '题'}</span>
                    {r.difficulty && <span>{r.difficulty}</span>}
                    {/<img/i.test(r.content || '') && <span className="text-blue-500">含图</span>}
                  </div>
                  <p className="line-clamp-3 text-[13px] leading-5 text-slate-700">{stripTags(r.content).slice(0, 170)}</p>
                </button>
              )
            })}
          </div>
          {rows.length < total && !loading && (
            <div className="mt-3 text-center">
              <button
                onClick={() => void search(rows.length)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
              >
                加载更多
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <span className="mr-auto text-[11px] text-slate-500">
            {pickedList.length ? `已选 ${pickedList.length} 道` : '勾选题目可批量插入'}
          </span>
          <button onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">
            取消
          </button>
          <button
            disabled={!pickedList.length}
            onClick={() => { onPick(pickedList); onClose() }}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            插入 {pickedList.length || ''} 道题
          </button>
        </div>
      </div>
    </div>
  )
}
