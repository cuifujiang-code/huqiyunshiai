/**
 * ExamLayoutPreviewModal —— 试卷「所见即所得」版式预览
 * ------------------------------------------------------------------
 * 老师上传/识别出 Markdown 试卷后，可在这里：
 *   · 实时切换 A4/A3、单栏/双栏、标题色、字号、答题空白；
 *   · 通过后端 /api/paper-tools/render-html 拿到与 PDF 完全一致的 HTML，
 *     用 iframe 直接渲染（CSS 与导出的 PDF 100% 同源，所见即所得）；
 *   · 一键「导出这份版式 PDF」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export interface ExamFigure { id?: string; dataUrl?: string | null; caption?: string }

interface Props {
  open: boolean
  markdown: string
  figures?: ExamFigure[]
  title?: string
  onClose: () => void
}

const COLORS = [
  { label: '墨黑', value: '#1a1a1a' },
  { label: '学院绿', value: '#0f7b4f' },
  { label: '主题蓝', value: '#165DFF' },
  { label: '砖红', value: '#C0392B' },
]

const ANSWER_PRESETS = [
  { key: 'none', label: '无', mm: 0 },
  { key: 'small', label: '小', mm: 22 },
  { key: 'medium', label: '中', mm: 38 },
  { key: 'large', label: '大', mm: 62 },
] as const

/** 把布局值解析成毫米数（与后端 resolveAnswerSpace 保持同一套规则） */
function toMm(v: string): number {
  const preset = ANSWER_PRESETS.find((p) => p.key === v)
  if (preset) return preset.mm
  const n = Number(String(v).replace(/mm$/, ''))
  return Number.isFinite(n) ? Math.max(0, Math.min(220, Math.round(n))) : 38
}

function authToken() {
  return localStorage.getItem('huaqi.auth.token') || ''
}

export default function ExamLayoutPreviewModal({ open, markdown, figures = [], title = '试卷', onClose }: Props) {
  const [columns, setColumns] = useState<1 | 2>(1)
  const [paperSize, setPaperSize] = useState<'A4' | 'A3'>('A4')
  const [titleColor, setTitleColor] = useState('#0f7b4f')
  const [fontSize, setFontSize] = useState<'五号' | '小四' | '四号'>('小四')
  const [answerSpace, setAnswerSpace] = useState<string>('medium')
  /** 逐题覆盖：{ '15': 80 } 单位 mm */
  const [perQuestion, setPerQuestion] = useState<Record<string, string>>({})
  const [html, setHtml] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [exporting, setExporting] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement>(null)

  /** 从 Markdown 中解析「解答题」大题下的题号，用于逐题精调作答区 */
  const solutionQNos = useMemo(() => {
    const lines = String(markdown || '').split(/\r?\n/)
    let inSolution = false
    const qs: string[] = []
    for (const raw of lines) {
      const t = raw.trim()
      if (t.startsWith('## ')) {
        inSolution = /解答题|证明题|计算题|综合题|应用题|简答题/.test(t)
        continue
      }
      if (!inSolution) continue
      const m = t.match(/^(\d{1,3})\s*[.．、]/)
      if (m) qs.push(m[1])
    }
    return qs
  }, [markdown])

  const layout = useMemo(() => {
    const per: Record<string, number> = {}
    for (const [k, v] of Object.entries(perQuestion)) {
      if (v !== '' && v !== null && v !== undefined) {
        const n = Number(v)
        if (Number.isFinite(n)) per[k] = Math.max(0, Math.min(220, Math.round(n)))
      }
    }
    return {
      columns, paperSize, titleColor, accentColor: titleColor, fontSize,
      answerSpace,
      answerSpacePerQuestion: Object.keys(per).length ? per : null,
    }
  }, [columns, paperSize, titleColor, fontSize, answerSpace, perQuestion])

  const renderPreview = useCallback(async () => {
    if (!markdown.trim()) return
    setBusy(true); setErr('')
    try {
      const resp = await fetch('/api/paper-tools/render-html', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken()}` },
        body: JSON.stringify({ markdown, figures, title, layout }),
      })
      if (!resp.ok) throw new Error(`预览渲染失败（${resp.status}）`)
      setHtml(await resp.text())
    } catch (e) {
      setErr(e instanceof Error ? e.message : '预览失败')
    } finally { setBusy(false) }
  }, [markdown, figures, title, layout])

  useEffect(() => { if (open) void renderPreview() }, [open, renderPreview])

  const exportPdf = async () => {
    setExporting(true); setErr('')
    try {
      const resp = await fetch('/api/paper-tools/exam-layout-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken()}` },
        body: JSON.stringify({ markdown, figures, title, layout }),
      })
      if (!resp.ok) throw new Error(`导出失败（${resp.status}）`)
      const blob = await resp.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = `${title || '试卷'}.pdf`; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '导出失败')
    } finally { setExporting(false) }
  }

  if (!open) return null

  const chip = (active: boolean) =>
    `rounded-md px-2.5 py-1 text-xs transition ${active ? 'bg-[#165DFF] text-white' : 'bg-[#F2F3F5] text-[#4E5969] hover:bg-[#E5E6EB]'}`

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 p-3">
      <div className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-[#E5E6EB] px-4 py-3">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-[#1D2129]">版式预览</h3>
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-[#00A870]">所见即所得 · 与导出 PDF 同源</span>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-[#4E5969] hover:bg-[#F2F3F5]" aria-label="关闭">✕</button>
        </div>

        {/* 版式控制条 */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-[#E5E6EB] bg-[#F7F8FA] px-4 py-2.5 text-xs text-[#4E5969]">
          <div className="flex items-center gap-1.5">
            <span>分栏</span>
            <button className={chip(columns === 1)} onClick={() => setColumns(1)}>单栏</button>
            <button className={chip(columns === 2)} onClick={() => setColumns(2)}>双栏</button>
          </div>
          <div className="flex items-center gap-1.5">
            <span>纸张</span>
            <button className={chip(paperSize === 'A4')} onClick={() => setPaperSize('A4')}>A4</button>
            <button className={chip(paperSize === 'A3')} onClick={() => setPaperSize('A3')}>A3</button>
          </div>
          <div className="flex items-center gap-1.5">
            <span>标题色</span>
            {COLORS.map((c) => (
              <button
                key={c.value}
                onClick={() => setTitleColor(c.value)}
                title={c.label}
                className={`h-5 w-5 rounded-full border-2 ${titleColor === c.value ? 'border-[#165DFF]' : 'border-white'}`}
                style={{ backgroundColor: c.value }}
              />
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span>字号</span>
            {(['五号', '小四', '四号'] as const).map((f) => (
              <button key={f} className={chip(fontSize === f)} onClick={() => setFontSize(f)}>{f}</button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span>答题区</span>
            {ANSWER_PRESETS.map((p) => (
              <button key={p.key} className={chip(answerSpace === p.key)} onClick={() => setAnswerSpace(p.key)}>{p.label}</button>
            ))}
            <input
              type="number"
              min={0}
              max={220}
              step={5}
              value={toMm(answerSpace)}
              onChange={(e) => setAnswerSpace(String(Math.max(0, Math.min(220, Number(e.target.value) || 0))))}
              className="w-14 rounded-md border border-[#E5E6EB] bg-white px-1.5 py-1 text-xs text-[#1D2129] outline-none focus:border-[#165DFF]"
              title="自定义解答题作答区高度（毫米）"
            />
            <span className="text-[#86909C]">mm</span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={() => void renderPreview()} disabled={busy} className="rounded-md border border-[#E5E6EB] bg-white px-3 py-1.5 hover:border-[#165DFF] disabled:opacity-40">
              {busy ? '渲染中…' : '↻ 刷新预览'}
            </button>
            <button onClick={() => void exportPdf()} disabled={exporting || !markdown.trim()} className="rounded-md bg-[#165DFF] px-3 py-1.5 font-medium text-white hover:bg-[#0E42D2] disabled:opacity-40">
              {exporting ? '导出中…' : '导出 PDF'}
            </button>
          </div>
        </div>

        {/* 逐题精调作答区 */}
        {solutionQNos.length > 0 && (
          <details className="border-b border-[#E5E6EB] bg-white px-4 py-2">
            <summary className="cursor-pointer select-none text-xs text-[#4E5969]">
              逐题精调作答区（{solutionQNos.length} 道解答题 · 留空则沿用上方全局值）
            </summary>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
              {solutionQNos.map((no) => (
                <label key={no} className="flex items-center gap-1 text-xs text-[#4E5969]">
                  <span className="w-12 text-right">第{no}题</span>
                  <input
                    type="number"
                    min={0}
                    max={220}
                    step={5}
                    placeholder={String(toMm(answerSpace))}
                    value={perQuestion[no] ?? ''}
                    onChange={(e) => setPerQuestion((prev) => ({ ...prev, [no]: e.target.value }))}
                    className="w-14 rounded-md border border-[#E5E6EB] px-1.5 py-1 text-xs text-[#1D2129] outline-none focus:border-[#165DFF]"
                  />
                  <span className="text-[#86909C]">mm</span>
                </label>
              ))}
            </div>
          </details>
        )}

        {err && <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-600">{err}</div>}

        {/* 预览区 */}
        <div className="flex-1 overflow-hidden bg-[#EDEFF2] p-3">
          {busy && !html ? (
            <div className="flex h-full items-center justify-center text-sm text-[#86909C]">正在渲染版式…</div>
          ) : (
            <iframe
              ref={iframeRef}
              title="试卷版式预览"
              srcDoc={html}
              className="h-full w-full rounded-md border border-[#E5E6EB] bg-white"
            />
          )}
        </div>
      </div>
    </div>
  )
}
