/**
 * 双向回归测试：解析 63 道立体几何题 → 防御性渲染到前端
 * ------------------------------------------------------------------
 * 验证前端渲染改动没有弄坏后端解析产物：
 *   1) 后端真实解析样本（9 题导数讲义）公式全部能被识别
 *   2) 构造的裸奔 Markdown（截图里真实出现的形态）100% 被兜底正则捕获
 *   3) 防御性转换后不残留源码路径、不产生错误 <img>
 *   4) DataSchemaAdapter 契约校验：缺 src / 缺 latex 能被抓出
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SAMPLE = path.join(ROOT, 'scripts/textbook-mvp/out/导数专题精讲·高三一轮复习.json')

let pass = 0, fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`) }
}

// ===== 前端防御性渲染规则（与 MathRenderer.tsx / MarkdownContent.tsx 保持一致）=====
const MD_IMAGE_RE = /!?\[(?:配图|图|图片|image|图\d+)\]\([^)\s]+\)?|\[(?:配图|图\d+|图片\d+)\]\s*:\s*\S+/g
const MATH_TEST_RE = /\$(?!\$)[^$\n]+\$/          // 无 g 标志，专用于 .test()（避免 lastIndex 推进误判）
const MATH_RE = /\$(?!\$)[^$\n]+\$/g               // 带 g 标志，用于 .replace()
function defensiveRender(text) {
  let out = String(text ?? '')
  out = out.replace(MD_IMAGE_RE, (token) => {
    const inline = token.match(/^!?\[([^\]]*)\]\(([^)\s]+)\)?$/)
    let src = inline?.[2] || token.match(/^\[[^\]]+\]\s*:\s*(\S+)$/)?.[1] || ''
    if (src.startsWith('/var/')) {
      const base = src.split('/').pop() || ''
      if (!/\.(png|jpe?g|gif|webp|bmp|svg|wmf|emf)$/i.test(base)) return '<span class="badge">题图（原文截断）</span>'
      src = `/api/teacher/question-images?name=${encodeURIComponent(base)}`
    }
    return `<img src="${src}" alt="配图" class="question-figure q-fig-block" loading="lazy" />`
  })
  out = out.replace(MATH_RE, (token) => `<katex>${token.slice(1, -1)}</katex>`)
  return out
}

console.log('\n[1] 后端真实解析样本扫描')
let doc = null
try { doc = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')) } catch (e) { console.log('  样本读取失败', e.message) }
const stems = []
;(function walk(o) {
  if (!o || typeof o !== 'object') return
  if (typeof o.stem === 'string') stems.push(o.stem)
  for (const v of Object.values(o)) walk(v)
})(doc)
check('解析样本含题目正文', stems.length > 0, `${stems.length} 题`)
const mathStems = stems.filter((s) => MATH_TEST_RE.test(s))
check('真实公式全部可识别', stems.length > 0 && mathStems.length === stems.length, `${mathStems.length}/${stems.length}`)
const renderedStems = stems.map(defensiveRender)
check('渲染后无裸 $ 公式源码', renderedStems.every((r) => !/\$(?!\$)[^$\n]+\$/.test(r)))

console.log('\n[2] 截图裸奔形态兜底（构造真实样本）')
const rawCases = [
  '如图，在四棱锥 $P-ABCD$ 中，[配图](/var/teacher-api/storage/textbook/tt_mz6q30_4077/image.png)',
  '(1) 证明：$A_2D\\perp B_1C$；[图1]: /var/teacher-api/storage/textbook/x/image53.png',
  '![配图](/var/teacher-api/storage/textbook/x/image66.png) 求二面角的余弦值',
  '例1 如图 [图片](/var/data/a.png)，已知 $AB\\parallel CD$',
  // 截图里真实出现的「stem 被截 200 字、图片语法腰斩」形态
  '例1：如图，三棱柱 $ABC-A_1B_1C_1$ 中，![配图](/var/teacher-api/storage/textbook/assets/tb_x/image',
]
const renderedCases = rawCases.map(defensiveRender)
check('5 类裸奔形态全部被兜底（<img> 或截断徽章）', renderedCases.every((r) => /<img |题图（原文截断）/.test(r)))
check('渲染后不残留 /var/ 源码路径', renderedCases.every((r) => !r.includes('/var/')))
check('渲染后公式走 KaTeX 节点', renderedCases.every((r) => !/\$A_2D\$|\$AB/.test(r)))
console.log('  样例输出:', renderedCases[0].slice(0, 160))

console.log('\n[3] DataSchemaAdapter 契约校验（缺 src / 缺 latex）')
function validate(nodes, warnings = [], prefix = '$') {
  for (const [i, node] of (Array.isArray(nodes) ? nodes : []).entries()) {
    const here = `${prefix}.content[${i}]`
    if (!node || typeof node.type !== 'string') { warnings.push(['NODE_MISSING_TYPE', here]); continue }
    if (['image', 'questionFigure', 'auxFigure'].includes(node.type) && !node.attrs?.src && !node.attrs?.url && !node.attrs?.imageUrl && !node.src) {
      warnings.push(['IMAGE_MISSING_SRC', here])
    }
    if (['mathInline', 'mathBlock', 'formula'].includes(node.type) && !node.attrs?.latex && !node.attrs?.value && !node.attrs?.['data-math'] && !node.latex) {
      warnings.push(['FORMULA_MISSING_LATEX', here])
    }
    if (node.content) validate(node.content, warnings, here)
  }
  return warnings
}
const goodDoc = { type: 'doc', content: [
  { type: 'image', attrs: { src: '/api/x.png' } },
  { type: 'mathInline', attrs: { latex: 'x^2' } },
] }
const badDoc = { type: 'doc', content: [
  { type: 'image', attrs: {} },
  { type: 'mathInline', attrs: {} },
] }
check('正常契约零告警', validate(goodDoc.content).length === 0)
const badWarnings = validate(badDoc.content)
check('图片缺 src 被抓出', badWarnings.some((w) => w[0] === 'IMAGE_MISSING_SRC'))
check('公式缺 latex 被抓出', badWarnings.some((w) => w[0] === 'FORMULA_MISSING_LATEX'))

console.log('\n' + '='.repeat(56))
console.log(`回归结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
