/**
 * 段落来源溯源（全局属性扩展）
 *
 * 用 addGlobalAttributes 给 paragraph 挂 data-src-qid，不替换节点本身，
 * 避免 StarterKit 里 paragraph 开关带来的 schema 风险。
 */
import { Extension } from '@tiptap/core'

export const SourceQid = Extension.create({
  name: 'sourceQid',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph'],
        attributes: {
          srcQid: {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute('data-src-qid'),
            renderHTML: (attrs: any) => (attrs.srcQid ? { 'data-src-qid': attrs.srcQid } : {}),
          },
        },
      },
    ]
  },
})
