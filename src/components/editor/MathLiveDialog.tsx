/**
 * MathLive 公式编辑弹窗
 *
 * 用 MathLive 的 <math-field> Web Component：
 *  - 自带虚拟键盘（点工具栏「√x」或自动弹出）
 *  - 支持直接手打 LaTeX
 *  - 实时 KaTeX 预览与最终渲染一致
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { recordCorrection } from '../../lib/correctionApi'

export interface MathLiveDialogProps {
  open: boolean
  initialLatex?: string
  block?: boolean
  onClose: () => void
  onApply: (latex: string, block: boolean) => void
}

function preview(latex: string, display: boolean) {
  try {
    return katex.renderToString(latex || '', {
      throwOnError: false, displayMode: display, trust: true, strict: 'ignore',
    })
  } catch {
    return ''
  }
}

export default function MathLiveDialog({
  open, initialLatex = '', block: initialBlock = false, onClose, onApply,
}: MathLiveDialogProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<any>(null)
  const [latex, setLatex] = useState(initialLatex)
  const [block, setBlock] = useState(initialBlock)
  const [err, setErr] = useState('')

  // 挂载 math-field（必须用 DOM 创建，React 对自定义元素的事件绑定不可靠）
  useEffect(() => {
    if (!open || !hostRef.current) return
    const host = hostRef.current
    let cancelled = false
    host.innerHTML = ''
    // 按需加载 MathLive（约 3MB），首屏不引入
    ;(async () => {
      try { await import('mathlive') } catch { setErr('公式组件加载失败，请检查网络'); return }
      if (cancelled) return
      const mf = document.createElement('math-field') as any
      mf.setAttribute('virtual-keyboard-mode', 'manual')
      mf.style.cssText = 'width:100%;min-height:64px;font-size:20px;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;background:#fff;'
      mf.value = initialLatex
      const onInput = () => setLatex(mf.value || '')
      mf.addEventListener('input', onInput)
      host.appendChild(mf)
      fieldRef.current = mf
      setTimeout(() => {
        try { mf.focus() } catch { /* ignore */ }
      }, 80)
    })()
    return () => {
      cancelled = true
      host.innerHTML = ''
    }
  }, [open, initialLatex])

  useEffect(() => {
    if (open) setBlock(initialBlock)
  }, [open, initialBlock])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const previewHtml = useMemo(() => preview(latex.trim(), block), [latex, block])

  /** 应用公式：静默记录「修正前 → 修正后」，为将来公式生成模型储备监督信号 */
  const handleApply = () => {
    const next = latex.trim()
    if (next !== initialLatex.trim()) {
      recordCorrection({
        action_type: 'formula_edit',
        before_content: initialLatex.trim(),
        after_content: next,
        subject: '数学',
        grade_level: '高中',
        context_type: 'handout_document',
        context_id: new URLSearchParams(window.location.search).get('id') || undefined,
        metadata: { display_mode: block ? 'block' : 'inline', source: 'mathlive_dialog' },
      })
    }
    onApply(next, block)
  }

  const toggleKeyboard = () => {
    const mf = fieldRef.current
    if (!mf) return
    try {
      if (typeof mf.executeCommand === 'function') mf.executeCommand('toggleVirtualKeyboard')
    } catch { /* ignore */ }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/60 p-4">
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h3 className="text-base font-semibold text-slate-800">公式编辑器</h3>
            <p className="text-[11px] text-slate-500">点下方「√x」开虚拟键盘，也可直接输入 LaTeX</p>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-slate-500 hover:bg-slate-100" aria-label="关闭">✕</button>
        </div>

        <div className="px-4 py-4">
          <div ref={hostRef} />
          {err && <p className="mt-2 text-xs text-red-600">{err}</p>}

          <div className="mt-3 flex items-center gap-2">
            <button
              onClick={toggleKeyboard}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
            >
              √x 虚拟键盘
            </button>
            <span className="text-xs text-slate-400">|</span>
            <button
              onClick={() => setBlock(false)}
              className={`rounded px-2.5 py-1.5 text-xs ${!block ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}
            >
              行内
            </button>
            <button
              onClick={() => setBlock(true)}
              className={`rounded px-2.5 py-1.5 text-xs ${block ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}
            >
              独立成行
            </button>
          </div>

          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/60 px-4 py-3">
            <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-slate-400">渲染预览</div>
            {previewHtml ? (
              <div className="overflow-x-auto text-slate-900" dangerouslySetInnerHTML={{ __html: previewHtml }} />
            ) : (
              <span className="text-sm italic text-slate-400">输入后在这里预览</span>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">
            取消
          </button>
          <button
            onClick={handleApply}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            插入公式
          </button>
        </div>
      </div>
    </div>
  )
}
