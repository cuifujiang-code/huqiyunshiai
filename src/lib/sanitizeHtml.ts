/**
 * 统一 HTML 消毒工具（2026-11-27 XSS 加固）
 *
 * 背景：MathRenderer / 文档预览 / 复盘页此前用 dangerouslySetInnerHTML 直接注入
 * 用户上传 DOCX/ZIP 或 AI 生成的富文本，存在 <script>/onerror/javascript: 等 XSS 攻击面。
 * 本模块用 DOMPurify 在「注入边界」统一消毒，并保留数学渲染所需的合法标签与属性。
 *
 * 允许白名单的关键点：
 *   - KaTeX 输出：<span class="katex...">、<annotation>、<math>，及 style/class 属性
 *   - 公式图片：<img src(data:/http/https/blob)>、class、data-wmf-*、alt、style
 *   - 基础排版：span / br / hr / strong / em / p / table 等
 *   - 严格禁止：<script>、on* 事件属性、javascript: 协议、srcdoc、iframe/object/embed
 */
import DOMPurify from 'dompurify'

/** 白名单：在 DOMPurify 默认基础上补充数学/公式相关标签 */
const ALLOWED_TAGS = [
  'span', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup',
  'p', 'div', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'img', 'math', 'semantics', 'annotation', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext',
  'annotation-xml', 'mfrac', 'msqrt', 'msub', 'msup', 'msubsup',
]

/** 允许的属性：data-* 全放行（公式 WMF 需要 data-wmf-b64），但事件属性一律禁止 */
const ALLOWED_ATTR = [
  'class', 'style', 'id', 'title', 'alt', 'src', 'width', 'height',
  'colspan', 'rowspan', 'data-wmf-fmt', 'data-wmf-b64', 'data-math-root',
  'aria-hidden', 'encoding', 'display',
]

/**
 * 合规剥离（2026-11-30 闭环）：任何 supabase 旧云端链接/字眼都绝不允许出现在老师屏幕上。
 * 先删整张违规 <img>（避免留下破图），再清残留 URL 与裸字眼。
 */
export function stripSupabaseRefs(input: string): string {
  return String(input ?? '')
    .replace(/<img\b[^>]*\bsrc\s*=\s*["'][^"']*supabase[^"']*["'][^>]*>/gi, '')
    .replace(/https?:\/\/[^\s"'<>]*supabase[^\s"'<>]*/gi, '')
    .replace(/supabase/gi, '')
}

let configured = false
function ensureConfig() {
  if (configured) return
  // 允许所有 data-* 属性（KaTeX/WMF 公式图依赖），DOMPurify 的 * 通配符
  DOMPurify.setConfig({
    ADD_TAGS: ALLOWED_TAGS.filter((t) => !['p', 'div', 'table'].includes(t)),
    ADD_ATTR: ['data-*'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|blob|data):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'form', 'input', 'svg', 'foreignObject'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'srcdoc', 'formaction', 'href'],
  })
  configured = true
}

/**
 * 消毒富文本 HTML，用于所有 dangerouslySetInnerHTML 注入点。
 * 保留数学公式结构，剥离脚本/事件/危险协议。
 */
export function sanitizeHtml(html: string): string {
  if (!html) return ''
  try {
    ensureConfig()
    const compliant = stripSupabaseRefs(String(html))
    return DOMPurify.sanitize(compliant, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
    }) as string
  } catch {
    // 消毒失败时返回空串，绝不返回未消毒内容
    return ''
  }
}

/**
 * 消毒「纯文本转 HTML」场景：先转义文本，再允许调用方替换的少量标记通过。
 * 用于复盘报告等把 **加粗** 转成 <strong> 的场景。
 */
export function escapeThenSanitize(text: string): string {
  const escaped = String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return sanitizeHtml(escaped)
}

export default { sanitizeHtml, escapeThenSanitize }
