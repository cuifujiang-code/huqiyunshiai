/**
 * 内嵌 GeoGebra 画板（常驻预加载版）
 *
 * iframe 在组件挂载时即加载并初始化，关闭弹窗只移到屏幕外、不销毁。
 * 老师进入工作台后画板已在后台就绪，点「插入图形」秒开，无需等待 7-10 秒。
 */
import { useEffect, useRef, useState } from 'react'
import { recordCorrection } from '../../lib/correctionApi'

/** GGB 的 Polygon 默认带浅粉填充，卷面上不允许；导出后用 Canvas 洗成纯白 */
async function cleanPinkFill(b64: string): Promise<string> {
  return new Promise((resolve) => {
    try {
      const img = new Image()
      img.onload = () => {
        try {
          const c = document.createElement('canvas')
          c.width = img.width
          c.height = img.height
          const ctx = c.getContext('2d')
          if (!ctx) return resolve(b64)
          ctx.drawImage(img, 0, 0)
          const d = ctx.getImageData(0, 0, c.width, c.height)
          const p = d.data
          for (let i = 0; i < p.length; i += 4) {
            const r = p[i], g = p[i + 1], b = p[i + 2]
            if (r > 222 && r - b > 22 && g > 130 && g < 220 && b > 140 && b < 225) {
              p[i] = 255; p[i + 1] = 255; p[i + 2] = 255
            }
          }
          ctx.putImageData(d, 0, 0)
          resolve(c.toDataURL('image/png'))
        } catch {
          resolve(b64)
        }
      }
      img.onerror = () => resolve(b64)
      img.src = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`
    } catch {
      resolve(b64)
    }
  })
}

export interface GGBBoardResult {
  png: string
  xml: string
}

export interface GGBBoardDialogProps {
  open: boolean
  initialXml?: string
  onClose: () => void
  onSave: (r: GGBBoardResult) => void
}

/** 首屏就绪状态（供工作台显示"画板已就绪"提示） */
export const ggbRuntime = { ready: false }

export default function GGBBoardDialog({ open, initialXml, onClose, onSave }: GGBBoardDialogProps) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const initRef = useRef(false)
  const loadKeyRef = useRef('')
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)

  // 组件一挂载就初始化画板（不再等 open）
  const handleLoad = async () => {
    if (initRef.current) return
    initRef.current = true
    const win = frameRef.current?.contentWindow as any
    for (let i = 0; i < 120; i += 1) {
      if (win?.createGGB) break
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!win?.createGGB) {
      setErr('画板脚本加载失败，请刷新页面重试')
      return
    }
    try {
      await win.createGGB({
        appName: 'classic',
        width: 920,
        height: 620,
        showToolBar: true,
        showAxes: true,
        showGrid: false,
      })
      setReady(true)
      ggbRuntime.ready = true
    } catch (e: any) {
      setErr(e?.message || '画板初始化失败，请刷新页面重试')
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (open && e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // 每次打开（或换了一张带 XML 的图）载入对应画板；新建则清空
  useEffect(() => {
    if (!open || !ready) return
    const key = initialXml || '__new__'
    if (loadKeyRef.current === key) return
    loadKeyRef.current = key
    const win = frameRef.current?.contentWindow as any
    if (!win?.api) return
    try {
      if (initialXml) win.loadBoardXml(initialXml)
      else if (typeof win.api.reset === 'function') win.api.reset()
    } catch {
      // 载入失败不阻塞，老师可直接在空白画板作图
    }
  }, [open, initialXml, ready])

  const handleSave = async () => {
    setSaving(true)
    try {
      const win = frameRef.current?.contentWindow as any
      const data = win?.getBoardData?.(2)
      if (!data || data.error || !data.png) {
        setErr(data?.error || '没有可保存的图形，请先在画板上作图')
        return
      }
      const cleaned = await cleanPinkFill(data.png)
      const nextXml = data.xml || ''
      // 静默埋点：老师重新作图并保存，即一条高质量的「图形重绘」纠错语料。
      // 只存 XML（不含 base64 图片），避免语料库被图片体积污染。
      if (nextXml && nextXml !== initialXml) {
        recordCorrection({
          action_type: 'geometry_redraw',
          before_content: initialXml || '',
          after_content: nextXml,
          subject: '数学',
          grade_level: '高中',
          context_type: 'handout_document',
          context_id: new URLSearchParams(window.location.search).get('id') || undefined,
          metadata: { png_bytes: cleaned.length, source: 'ggb_board' },
        })
      }
      onSave({ png: cleaned, xml: nextXml })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/65 p-3"
      style={open ? undefined : {
        left: -10000, right: 'auto', bottom: 'auto', top: 0,
        width: 1000, height: 760, background: 'transparent',
        opacity: 0, pointerEvents: 'none', zIndex: -1,
      }}
      aria-hidden={!open}
    >
      <div className="flex h-[92vh] w-full max-w-[1000px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h3 className="text-base font-semibold text-slate-800">几何画板</h3>
            <p className="text-[11px] text-slate-500">
              {ready ? '画板已就绪 · 用上方工具栏作图' : '画板后台加载中…'}
            </p>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-slate-500 hover:bg-slate-100" aria-label="关闭">✕</button>
        </div>

        <div className="relative flex-1 bg-slate-50">
          <iframe
            ref={frameRef}
            src="/ggb_host.html"
            title="GeoGebra 画板"
            onLoad={handleLoad}
            className="h-full w-full border-0"
          />
          {err && (
            <div className="absolute inset-x-4 bottom-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {err}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <span className="mr-auto text-[11px] text-slate-400">
            图形会以图片插入文档，同时保存 XML，双击图片可再次编辑
          </span>
          <button onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={!ready || saving}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? '保存中…' : '保存到文档'}
          </button>
        </div>
      </div>
    </div>
  )
}
