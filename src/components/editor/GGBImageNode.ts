/**
 * 带 GGB 构造 XML 的图片节点
 *
 * 为什么 XML 要 base64：XML 里全是 < > " 和换行，直接塞进 data-* 会让 HTML 属性提前闭合
 * （公式的 f'(x)>0 已经踩过一次），base64 之后绝对安全。
 */
import Image from '@tiptap/extension-image'

export function encodeXml(xml: string): string {
  try {
    return btoa(unescape(encodeURIComponent(xml))).replace(/=+$/, '')
  } catch {
    return ''
  }
}

export function decodeXml(b64: string): string {
  try {
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4))
    return decodeURIComponent(escape(atob(b64 + pad)))
  } catch {
    return ''
  }
}

export const GGBImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ggbXml: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const v = el.getAttribute('data-ggb-xml-b64')
          return v ? decodeXml(v) : null
        },
        renderHTML: (attrs: any) =>
          attrs.ggbXml ? { 'data-ggb-xml-b64': encodeXml(String(attrs.ggbXml)) } : {},
      },
    }
  },
})
