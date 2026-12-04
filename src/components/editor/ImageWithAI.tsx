/**
 * ImageWithAI —— 带「AI 专家级重绘」的图片节点视图
 *
 * 为什么不用 Tiptap 默认的 img：默认节点只能选中/删除，老师没有任何"把这张糊图
 * 换成印刷级矢量图"的入口。这里在图片右上角挂一个悬浮工具条，点一下就把
 * 「题干 + 原图」发到后端专家引擎，跑完原地换图，排版尺寸自适应。
 *
 * 题干怎么来：取图片节点之前最近的若干文本块（题目正文），
 * 因为老师在讲义里插图时，图必然紧跟在那道题下面。
 */
import { NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import { useState } from 'react'

const ICON_WAND = 'M15 4V2m0 20v-2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 15h2M20 9h2M6.34 17.66l-1.41 1.41M17.66 6.34l1.41-1.41'
const ICON_TRASH = 'M3 6h18M8 6V4h8v2m-9 0 1 14h10l1-14'

/** 从编辑器文档里抽出这张图"所属那一道题"的文字 */
function extractStem(editor: any, getPos: () => number): string {
  try {
    const pos = getPos()
    if (typeof pos !== 'number') return ''
    const { doc } = editor.state
    const from = Math.max(0, pos - 1200)
    const raw = doc.textBetween(from, pos, '\n', '\n')
    const blocks = raw.split('\n').map((s: string) => s.trim()).filter(Boolean)
    // 取最后 4 个非空块（通常就是题干 + 小问），去掉明显的标题行
    const picked = blocks.filter((b) => !/^(一|二|三|四|五)、|^#|^第.*讲/.test(b)).slice(-4)
    return picked.join(' ').slice(-600)
  } catch {
    return ''
  }
}

function ImageWithAIView({ node, editor, getPos, selected }: any) {
  const Wrapper: any = NodeViewWrapper
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  const [qaInfo, setQaInfo] = useState('')

  const src: string = node.attrs?.src || ''
  const alt: string = node.attrs?.alt || ''
  const ggbXml: string = node.attrs?.ggbXml || ''

  const redraw = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (busy) return
    setBusy(true)
    setErr('')
    setDone(false)
    setQaInfo('')
    try {
      const stem = extractStem(editor, getPos)
      // 原图作为辅助参考：只有 dataURL 能直接给后端，外链图跳过（仍可靠题干重绘）
      const imageBase64 = src.startsWith('data:') ? src : ''
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/paper-tools/redraw-figure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ stem, imageBase64, caption: alt }),
      })
      const j = await res.json().catch(() => ({}))
      // ★ QA 未 PASS 的图绝不替换：接口 422 时原图保持不动
      if (!res.ok || !j.success || j?.qa?.verdict !== 'PASS') {
        const detail = String(j?.qaReport || j?.message || '').slice(0, 120)
        throw new Error(j?.message === 'AI 重绘失败，已为您转入深度自愈队列'
          ? `AI 重绘失败，已为您转入深度自愈队列${j?.taskId ? `（任务号 ${j.taskId}）` : ''}${detail ? `：${detail}` : ''}`
          : (detail || `重绘失败（${res.status}）`))
      }
      const pos = typeof getPos === 'function' ? getPos() : null
      if (typeof pos === 'number') {
        editor.chain().focus().setNodeSelection(pos)
          .updateAttributes('image', { src: j.dataUrl, alt: `第${j.spec?.shape || ''}题图（QA 已认证）`, ggbXml: ggbXml || null })
          .run()
      } else {
        editor.chain().focus().updateAttributes('image', { src: j.dataUrl }).run()
      }
      setQaInfo(`✓ 视觉终审通过${j.taskId ? ` · ${String(j.taskId).slice(0, 18)}` : ''}`)
      setDone(true)
      setTimeout(() => { setDone(false); setQaInfo('') }, 4200)
    } catch (e2: any) {
      const msg = String(e2?.message || '重绘失败')
      setErr(msg.includes('深度自愈队列') ? msg : `AI 重绘失败，已为您转入深度自愈队列：${msg}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos === 'number') editor.chain().focus().deleteRange({ from: pos, to: pos + 1 }).run()
  }

  return (
    <Wrapper as="span" className={`img-ai-wrap ${selected ? 'is-selected' : ''}`} contentEditable={false}>
      <img src={src} alt={alt} className="img-ai-el" draggable={false} />
      <span className="img-ai-bar">
        <button type="button" className="img-ai-btn img-ai-redraw" onClick={redraw} disabled={busy}
          title="用专家引擎按题干重绘成印刷级矢量图">
          {busy ? (
            <span className="img-ai-spin" />
          ) : (
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden><path d={ICON_WAND} /><path d="M13 11 4 20" /></svg>
          )}
          {busy ? '重绘中…' : 'AI 专家级重绘'}
        </button>
        <button type="button" className="img-ai-btn img-ai-del" onClick={remove} title="删除图片">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden><path d={ICON_TRASH} /></svg>
        </button>
      </span>
      {done && <span className="img-ai-toast">✓ QA 认证 · 已替换为精准重绘图{qaInfo ? `（${qaInfo}）` : ''}</span>}
      {err && <span className="img-ai-err" title="点击查看完整质检报告" onClick={() => setErr('')}>{err}</span>}
    </Wrapper>
  )
}

export function addImageAIView(Extension: any) {
  return Extension.extend({
    addNodeView() {
      return ReactNodeViewRenderer(ImageWithAIView)
    },
  })
}

export { ImageWithAIView }
