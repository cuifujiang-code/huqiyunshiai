// 验证 sanitizeHtml 是否放行 supabase/huqiyunshiai img，以及 renderLatexText 输出是否保留 <img>
import jsdomPkg from 'jsdom'
const document = jsdomPkg.jsdom('<!doctype html><html><body></body></html>')
const window = document.defaultView
globalThis.window = window
globalThis.document = document
globalThis.DOMParser = window.DOMParser
globalThis.Node = window.Node
globalThis.NodeFilter = window.NodeFilter
globalThis.Element = window.Element
globalThis.HTMLElement = window.HTMLElement

const { sanitizeHtml } = await import('../src/lib/sanitizeHtml.ts')

const supabaseImg = '<img src="https://mvcdpeddwugpenvsegim.supabase.co/storage/v1/object/public/batch-exam-images/question-bank/import/715b6c4c5d019529dcfc287cbbcc9a53.jpeg" alt="图形" class="question-figure" style="display:block;max-width:100%;height:auto;" />'
const ownImg = '<img src="https://huqiyunshiai.online/storage/exam-papers/xxx.png" alt="图" />'
const localImg = '<img src="/api/teacher/question-images?name=abc.png" alt="图" />'
const badImg = '<img src="javascript:alert(1)" onerror="alert(1)" />'

for (const [name, html] of [['supabase', supabaseImg], ['own-domain', ownImg], ['local-api', localImg], ['malicious', badImg]]) {
  const out = sanitizeHtml(html)
  console.log(`\n[${name}]`, out)
  console.log('  HAS_IMG=', /<img\b/i.test(out), 'HAS_SRC=', /src=/.test(out))
}

// 同时验证 renderLatexText 对含 img + 公式混合文本的处理
const { renderLatexText } = await import('../src/components/common/MathRenderer.tsx')
const mixed = `如图，函数 $f(x)=\\begin{cases}x^2,&x\\ge0\\\\-x,&x<0\\end{cases}$ 的图象如下 ${supabaseImg} 求 $f(0)$.`
const rendered = renderLatexText(mixed, true, [])
console.log('\n[RENDER_MIXED] img preserved =', /<img\b/i.test(rendered), 'katex =', /katex/.test(rendered))
console.log(rendered.slice(0, 900))
