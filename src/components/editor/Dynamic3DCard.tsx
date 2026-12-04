/**
 * 动态 3D 演示卡片节点（Tiptap）
 *
 * 数据：payload 为后端 Tool_MakeDynamicGGB 返回的产物描述（base64 JSON 存属性，避免引号转义）
 * 渲染：编辑态用 React NodeView（三帧缩略图 + ▶ 按钮）；导出态用 renderHTML 输出静态帧 + 说明
 * 交互：点击 ▶ 触发 editor.emit('open-3d-preview', { url })，由工作台弹 iframe
 */
import { Node, mergeAttributes } from '@tiptap/core'
import { ReactNodeViewRenderer, NodeViewWrapper } from '@tiptap/react'

export function encodePayload(obj: unknown): string {
  try {
    return btoa(unescape(encodeURIComponent(JSON.stringify(obj)))).replace(/=+$/, '')
  } catch {
    return ''
  }
}

export function decodePayload<T = any>(b64: string): T | null {
  try {
    if (!b64) return null
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - b64.length % 4)
    return JSON.parse(decodeURIComponent(escape(atob(b64 + pad)))) as T
  } catch {
    return null
  }
}

export interface Dynamic3DPayload {
  title?: string
  stem?: string
  mode?: string
  keyframes?: number[]
  frames?: { angle: number; name: string; url: string }[]
  ggb?: { name: string; url: string }
  preview?: { name: string; url: string }
  handout?: { name: string; url: string }
  generatedBy?: string
}

const ICON_PLAY = 'M8 5v14l11-7z'

function Dynamic3DView({ node, editor, getPos }: any) {
  const Wrapper: any = NodeViewWrapper
  const p = (decodePayload<Dynamic3DPayload>(node.attrs?.payload) || {}) as Dynamic3DPayload
  const frames = Array.isArray(p.frames) ? p.frames : []
  const previewUrl = p.preview?.url || '#'

  const open = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    editor.emit('open-3d-preview', { url: previewUrl, title: p.title || '动态 3D 演示' })
  }

  const remove = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos === 'number') editor.chain().focus().deleteRange({ from: pos, to: pos + 1 }).run()
  }

  return (
    <Wrapper as="figure" className="dynamic-3d-card" contentEditable={false} data-preview-url={previewUrl}>
      <div className="d3d-head">
        <span className="d3d-badge">动态 3D</span>
        <span className="d3d-title">{p.title || '动态几何演示'}</span>
        <button type="button" className="d3d-del" onClick={remove} title="移除这张卡片" aria-label="移除卡片">×</button>
      </div>
      <div className="d3d-frames">
        {frames.map((f, i) => (
          <div className="d3d-frame" key={f.name || i}>
            <img src={f.url} alt={`关键帧 ${f.angle}°`} />
            <span>{f.angle}°</span>
          </div>
        ))}
      </div>
      <div className="d3d-foot">
        <button type="button" className="d3d-play" onClick={open}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden><path d={ICON_PLAY} /></svg>
          点击体验 3D 动态
        </button>
        <span className="d3d-hint">扫描二维码或点击链接查看动态 3D 演示</span>
      </div>
    </Wrapper>
  )
}

export const Dynamic3DCard = Node.create({
  name: 'dynamic3DCard',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      payload: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-dynamic-3d') || '',
        renderHTML: (attrs: any) => ({ 'data-dynamic-3d': attrs.payload || '' }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'figure[data-dynamic-3d]' }]
  },
  renderHTML({ HTMLAttributes }: any) {
    const p = (decodePayload<Dynamic3DPayload>(HTMLAttributes['data-dynamic-3d']) || {}) as Dynamic3DPayload
    const frames = Array.isArray(p.frames) ? p.frames : []
    const previewUrl = p.preview?.url || '#'
    return [
      'figure',
      mergeAttributes(HTMLAttributes, { class: 'dynamic-3d-card' }),
      ['div', { class: 'd3d-head' },
        ['span', { class: 'd3d-badge' }, '动态 3D'],
        ['span', { class: 'd3d-title' }, p.title || '动态几何演示'],
      ],
      ['div', { class: 'd3d-frames' },
        ...frames.map((f) => ['div', { class: 'd3d-frame' },
          ['img', { src: f.url, alt: `关键帧 ${f.angle}°` }],
          ['span', {}, `${f.angle}°`],
        ]),
      ],
      ['div', { class: 'd3d-foot' },
        ['a', { href: previewUrl, 'data-open-3d': '1', class: 'd3d-play' }, '▶ 点击体验 3D 动态'],
        ['span', { class: 'd3d-hint' }, '扫描二维码或点击链接查看动态 3D 演示'],
      ],
    ]
  },
  addNodeView() {
    return ReactNodeViewRenderer(Dynamic3DView)
  },
})
