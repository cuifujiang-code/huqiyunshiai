// 验证 repairLatexSnippet / prepareLatexContent 修复效果
// 用真实线上原文（单反斜杠作为 cases 分隔符 + 合法命令 \leqslant \dfrac）
const m = await import('../src/lib/ocrContentNormalize.ts')
const katex = (await import('katex')).default

// JS 字符串里 \\ 表示一个真实反斜杠。cases 分隔符在库里是单个 '\'，合法命令也是单个 '\'。
const cases = [
  {
    name: '线上真实 cases（单斜杠分隔符 + leqslant + dfrac）',
    text: '已知函数 $f(x)=\\begin{cases}|\\lg x|,0 < x \\leqslant 1 \\ -\\dfrac{1}{2}x+6,x > 10\\end{cases}$,求 $f(0)$ 的值.',
  },
  {
    name: '标准双斜杠 cases（不应被改动）',
    text: '$f(x)=\\begin{cases} 0, & x<0 \\\\ 2, & 0\\le x<1 \\\\ 10, & x\\ge 1 \\end{cases}$',
  },
  {
    name: 'leqslant 单独行内公式（绝不能被加斜杠）',
    text: '则不等式 $f(x^2-4)+f(2-2x)\\leqslant 12$ 的解集为______.',
  },
  {
    name: '含换行的 cases（旧正则无法提升块级）',
    text: '函数 $f(x)=\\begin{cases}\nx^2, & x\\ge 0\n-x, & x<0\n\\end{cases}$ 的图象',
  },
  {
    name: '合法间距命令 \\, \\; 不能被误伤',
    text: '$a\\,b\\;c\\!d\\{e\\}$',
  },
]

let allOk = true
for (const c of cases) {
  const prepared = m.prepareLatexContent(c.text)
  // 抽取所有 $$ 块和 $ 行内公式，逐个修复 + KaTeX 渲染
  const pieces = []
  const blockRe = /\$\$([\s\S]*?)\$\$/g
  let mm, last = 0, rest = prepared
  while ((mm = blockRe.exec(rest)) !== null) {
    pieces.push({ kind: 'text', v: rest.slice(last, mm.index) })
    pieces.push({ kind: 'block', v: mm[1] })
    last = mm.index + mm[0].length
  }
  rest = rest.slice(last)
  const inlineRe = /\$((?:\\.|[^$])+)\$/g
  last = 0
  while ((mm = inlineRe.exec(rest)) !== null) {
    pieces.push({ kind: 'text', v: rest.slice(last, mm.index) })
    pieces.push({ kind: 'inline', v: mm[1] })
    last = mm.index + mm[0].length
  }
  pieces.push({ kind: 'text', v: rest.slice(last) })

  const rendered = []
  let ok = true
  for (const p of pieces) {
    if (p.kind === 'text') {
      if (p.v.trim()) rendered.push('TEXT:' + p.v.trim().slice(0, 60))
      continue
    }
    const repaired = m.repairLatexSnippet(p.v)
    // 关键校验：合法命令不能被加双斜杠
    const corrupted = /\\[\\]*leqslant/.test(repaired) && !/\\leqslant/.test(repaired.replace(/\\\\leqslant/g, ''))
    const doubleCmd = /\\\\(?:leqslant|dfrac|frac|begin|end|lg|le|ge|sqrt|text)/.test(repaired)
    try {
      katex.renderToString(repaired, { throwOnError: true, strict: 'ignore' })
      rendered.push(`${p.kind.toUpperCase()}_OK`)
      if (doubleCmd) { ok = false; rendered.push('!!命令被误伤双斜杠!!') }
    } catch (e) {
      ok = false
      rendered.push(`${p.kind.toUpperCase()}_FAIL: ${e.message.slice(0, 70)}`)
    }
    rendered.push('   repaired=' + JSON.stringify(repaired.slice(0, 160)))
  }
  if (!ok) allOk = false
  console.log(`\n=== ${c.name} ===`)
  console.log('PREPARED:', JSON.stringify(prepared.slice(0, 240)))
  console.log(rendered.join('\n'))
  console.log('RESULT:', ok ? 'PASS' : 'FAIL')
}
console.log('\n===== ALL:', allOk ? 'PASS' : 'FAIL', '=====')
process.exit(allOk ? 0 : 1)
