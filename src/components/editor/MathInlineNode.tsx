/**
 * Tiptap 行内/块级公式节点
 *
 * 数据：attrs.latex 存原始 LaTeX，这是唯一真相
 * 渲染：KaTeX 只读渲染（编辑态与导出态一致）
 * 交互：双击节点 → 工作台监听 math-edit 事件 → 弹 MathLive 键盘
 */
import { Node, mergeAttributes } from '@tiptap/core'
import { ReactNodeViewRenderer, NodeViewWrapper } from '@tiptap/react'
import katex from 'katex'
import { useMemo } from 'react'

function renderKatex(latex: string, display: boolean) {
  try {
    return katex.renderToString(latex || '', {
      throwOnError: false,
      displayMode: display,
      trust: true,
      strict: 'ignore',
    })
  } catch {
    return `<span style="color:#c00">${String(latex).replace(/[<>&]/g, '')}</span>`
  }
}

function MathView({ node, editor, getPos, extension }: any) {
  const isBlock = extension.name === 'mathBlock'
  const latex = String(node.attrs?.latex || '')
  const html = useMemo(() => renderKatex(latex, isBlock), [latex, isBlock])

  const openEditor = () => {
    const pos = typeof getPos === 'function' ? getPos() : null
    editor.emit('math-edit', { latex, pos, block: isBlock })
  }

  const removeSelf = (e: any) => {
    e.preventDefault()
    e.stopPropagation()
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos === 'number') {
      editor.chain().focus().deleteRange({ from: pos, to: pos + 1 }).run()
    }
  }

  const Wrapper: any = NodeViewWrapper
  return (
    <Wrapper
      as={isBlock ? 'div' : 'span'}
      className={`${isBlock ? 'math-block' : 'math-inline'} math-node`}
      data-math={latex}
      data-math-block={isBlock ? '1' : '0'}
      onDoubleClick={openEditor}
      title="双击编辑公式"
      style={isBlock
        ? { display: 'block', textAlign: 'center', margin: '3mm 0', cursor: 'pointer', position: 'relative' }
        : { display: 'inline-block', verticalAlign: 'baseline', lineHeight: 'inherit', cursor: 'pointer', position: 'relative' }}
    >
      <span dangerouslySetInnerHTML={{ __html: html }} />
      <button
        type="button"
        contentEditable={false}
        onClick={removeSelf}
        className="math-del"
        title="删除这个公式"
        aria-label="删除公式"
      >
        ×
      </button>
    </Wrapper>
  )
}

function createMathNode(name: 'mathInline' | 'mathBlock') {
  const isBlock = name === 'mathBlock'
  return Node.create({
    name,
    group: isBlock ? 'block' : 'inline',
    inline: !isBlock,
    atom: true,
    selectable: true,
    draggable: false,
    addAttributes() {
      return {
        latex: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-math') || '',
          renderHTML: (attrs: any) => ({ 'data-math': attrs.latex }),
        },
      }
    },
    parseHTML() {
      return [{ tag: isBlock ? 'div[data-math-block="1"]' : 'span[data-math-block="0"]' }]
    },
    renderHTML({ HTMLAttributes }: any) {
      // 只输出 LaTeX 原文 + data 属性；KaTeX 渲染在后端导出 PDF 时统一完成
      // （Tiptap 的 renderHTML 不支持 innerHTML，不能在这里塞渲染结果）
      const latex = String(HTMLAttributes['data-math'] || '')
      return [
        isBlock ? 'div' : 'span',
        mergeAttributes(HTMLAttributes, {
          class: isBlock ? 'math-block' : 'math-inline',
          'data-math-block': isBlock ? '1' : '0',
        }),
        latex,
      ]
    },
    addNodeView() {
      return ReactNodeViewRenderer(MathView)
    },
  })
}

export const MathInline = createMathNode('mathInline')
export const MathBlock = createMathNode('mathBlock')
