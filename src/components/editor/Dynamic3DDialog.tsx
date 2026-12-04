/** 「插入动态 3D 演示」生成对话框：题干 → Agent Tool → 三关键帧 + 可交互模型 */
import { useEffect, useState } from 'react'

interface Props {
  open: boolean
  initialText?: string
  onClose: () => void
  onInsert: (payload: any) => void
}

const ICON_CLOSE = 'M18 6 6 18M6 6l12 12'
const ICON_PLAY = 'M8 5v14l11-7z'

export default function Dynamic3DDialog({ open, initialText = '', onClose, onInsert }: Props) {
  const [stem, setStem] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<any>(null)
  const [error, setError] = useState('')
  const [step, setStep] = useState('')

  useEffect(() => {
    if (open) {
      setStem(initialText || '')
      setResult(null)
      setError('')
      setStep('')
    }
  }, [open, initialText])

  if (!open) return null

  const generate = async () => {
    if (!stem.trim() || busy) return
    setBusy(true); setError(''); setResult(null)
    try {
      setStep('正在识别题型与动态约束…')
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/teacher/handout/dynamic-3d', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ stem: stem.trim(), title: '动态几何演示' }),
      })
      setStep('正在构建 GGB 滑动条模型并导出关键帧…')
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j.success) throw new Error(j?.message || `生成失败（${res.status}）`)
      setResult(j)
      setStep('')
    } catch (e: any) {
      setError(e?.message || '生成失败，请稍后重试')
      setStep('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={onClose}>
      <div
        className="w-full max-w-[760px] rounded-xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div>
            <div className="text-[15px] font-semibold text-slate-800">插入动态 3D 演示</div>
            <div className="mt-0.5 text-[12px] text-slate-500">Agent 自动识别动态题 → GGB 滑动条模型 → 三关键帧讲义</div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="关闭">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><path d={ICON_CLOSE} /></svg>
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-slate-600">题目文字（已在编辑器选中时自动填入）</label>
            <textarea
              value={stem}
              onChange={(e) => setStem(e.target.value)}
              rows={4}
              placeholder="例如：将正方形 ABCD 沿对角线 AC 翻折，观察翻折角 θ 从 0° 到 90° 的变化…"
              className="w-full resize-none rounded-md border border-slate-300 px-3 py-2 text-[13px] leading-6 outline-none focus:border-blue-500"
            />
          </div>

          {step && (
            <div className="flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-[12px] text-blue-700">
              <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-300 border-t-blue-600" />
              {step}
            </div>
          )}
          {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}

          {result && (
            <div>
              <div className="mb-2 flex items-center gap-2 text-[12px] text-slate-600">
                <span className="rounded bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">生成成功</span>
                <span>题型：{result.mode === 'dynamic' ? '动态题 · GGB 3D' : result.mode}</span>
                <span>关键帧：{(result.frames || []).length} 张</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(result.frames || []).map((f: any) => (
                  <div key={f.name} className="overflow-hidden rounded-md border border-slate-200 bg-slate-50">
                    <img src={f.url} alt={`${f.angle}°`} className="h-28 w-full object-contain" />
                    <div className="border-t border-slate-200 py-1 text-center text-[12px] text-slate-600">θ = {f.angle}°</div>
                  </div>
                ))}
              </div>
              <button
                onClick={() => window.open(result.preview?.url, '_blank')}
                className="mt-2 inline-flex items-center gap-1 text-[12px] text-blue-600 hover:text-blue-800"
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d={ICON_PLAY} /></svg>
                先预览交互模型
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-5 py-3">
          <button
            onClick={generate}
            disabled={busy || !stem.trim()}
            className="rounded-md bg-violet-600 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-violet-700 disabled:opacity-50"
          >
            {busy ? '生成中…' : result ? '重新生成' : '生成动态演示'}
          </button>
          <div className="flex gap-2">
          <button onClick={onClose} className="rounded-md border border-slate-200 px-3 py-1.5 text-[13px] text-slate-600 hover:bg-slate-50">取消</button>
          <button
            disabled={!result || busy}
            onClick={() => {
              if (!result) return
              onInsert({ ...result, title: '动态几何演示', stem: stem.trim() })
            }}
            className="rounded-md bg-blue-600 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            插入讲义
          </button>
          </div>
        </div>
      </div>
    </div>
  )
}
