/**
 * 无损解析例题容器节点
 *
 * 与后端 lossless_engine.py 输出的 Tiptap Block 严格对齐：
 *   { type:'exampleContainer', attrs:{index,label,rawTitle}, content:[paragraph, image, ...] }
 *
 * 编辑态显示卡片边框，导出态（renderHTML）输出 section[data-example]，
 * 内容原样保留，公式由 mathInline / KaTeX 管线渲染，配图由 image 节点渲染。
 */
import React from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'

function ExampleView({ node }: NodeViewProps) {
  const label = String(node.attrs.label || '例题')
  return (
    <NodeViewWrapper as="section" className="lossless-example" data-example="1" data-label={label}>
      <div className="lossless-example-badge">{label}</div>
      <NodeViewContent className="lossless-example-body" />
    </NodeViewWrapper>
  )
}

export const ExampleContainer = Node.create({
  name: 'exampleContainer',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      index: { default: 0 },
      label: { default: '' },
      rawTitle: { default: '' },
    }
  },
  parseHTML() {
    return [{ tag: 'section[data-example="1"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['section', mergeAttributes(HTMLAttributes, { 'data-example': '1', class: 'lossless-example' }), 0]
  },
  addNodeView() {
    return ReactNodeViewRenderer(ExampleView)
  },
})

export default ExampleContainer
