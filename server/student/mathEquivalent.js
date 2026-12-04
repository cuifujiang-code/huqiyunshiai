/**
 * 数学表达式等值匹配（纯函数，零 API 成本）
 * ═══════════════════════════════════════════════════════════════════
 * 背景：视觉 OCR 常把学生的手写答案识别成数学表达式（如 \frac{\sqrt{3}}{4}、
 *       √3/4、0.433），而标准答案/选项是另一写法。字符串严格比对会误判 0 分或
 *       打「待确认」。本模块把两边归一化为「规范字符串 / 数值」再做等值判断。
 *
 * 支持的等值形式：
 *   · LaTeX 分数 \frac{a}{b} / \dfrac / \tfrac  ↔  a/b
 *   · 根号 \sqrt{a} / √a / √(a)                  ↔  数值开方
 *   · π、\pi、圆周率                              ↔  3.14159…
 *   · 小数 / 分数互转（0.5 ↔ 1/2）、等值分数（2/4 ↔ 1/2）
 *   · 方括号、全角符号、空格、正负号统一
 *
 * 设计原则：只做「保守等值」——能证明相等才返回 true，拿不准一律 false（交给人工复核），
 *          绝不为了匹配而猜分。
 */

/** 把根号/分数展开为可数值求解的 JS 表达式，再用受限 Function 求值 */
function toNumeric(expr) {
  let s = String(expr || '').trim()
  if (!s) return null
  // 去 $ 定界、去中文描述性词汇外衣（保留数学符号）
  s = s.replace(/\$/g, '')
  s = s.replace(/\\left|\\right|\\,|\\;|\\!/g, '')
  s = s.replace(/\\dfrac|\\tfrac/g, '\\frac')
  // ⚠️ 必须先展开根号再展开分数：\frac{\sqrt{3}}{4} 里的 \frac 正则 [^{}]* 无法跨嵌套花括号，
  //    先把 \sqrt{3} → Math.sqrt(3) 消掉内层花括号，\frac 才能正确匹配。
  s = s.replace(/\\sqrt\s*\[\s*(\d+)\s*\]\s*\{([^{}]*)\}/g, 'Math.pow(($2),(1/($1)))')
  let guard = 0
  while (/\\sqrt\s*\{/.test(s) && guard++ < 8) {
    const next = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, 'Math.sqrt($1)')
    if (next === s) break
    s = next
  }
  // √3 / √{3} / √(3) → Math.sqrt(3)
  s = s.replace(/√\s*\{([^{}]*)\}/g, 'Math.sqrt($1)')
  s = s.replace(/√\s*\(([^()]*)\)/g, 'Math.sqrt($1)')
  s = s.replace(/√\s*(\d+(?:\.\d+)?)/g, 'Math.sqrt($1)')
  // 再反复展开 \frac{a}{b} → (a)/(b)（此时内层已无嵌套花括号）
  guard = 0
  while (/\\frac\s*\{/.test(s) && guard++ < 8) {
    const next = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))')
    if (next === s) break
    s = next
  }
  // π / \pi → Math.PI
  s = s.replace(/\\pi|π/g, 'Math.PI')
  // 乘号统一
  s = s.replace(/[×·]/g, '*').replace(/÷/g, '/')
  // 去掉剩余花括号
  s = s.replace(/[{}]/g, '')
  // 安全求值：把允许的 Math.方法 和 π 常量整体挖空后，剩余只能是数字/运算符/括号/点/空格。
  // 只要残留任何其它字符（字母、分号、引号等）就拒绝求值，杜绝代码注入。
  const residue = s
    .replace(/Math\.(sqrt|pow)\(/g, '(')
    .replace(/Math\.PI/g, '3.141592653589793')
    .replace(/[\d\s+\-*/().]/g, '')
  if (residue.length) return null
  try {
    // eslint-disable-next-line no-new-func
    const v = Function(`"use strict"; return (${s})`)()
    return typeof v === 'number' && Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

/** 规范化字符串：用于纯文本等值（同一式子不同写法） */
function normalizeText(expr) {
  let s = String(expr || '').toLowerCase().trim()
  s = s.replace(/\$/g, '')
  s = s.replace(/\\dfrac|\\tfrac/g, '\\frac')
  s = s.replace(/√/g, 'sqrt')
  s = s.replace(/\\pi|π/g, 'pi')
  s = s.replace(/[（]/g, '(').replace(/[）]/g, ')')
  s = s.replace(/[\s,，]/g, '')
  // 分数 \frac{a}{b} → a/b
  let guard = 0
  while (/\\frac\s*\{/.test(s) && guard++ < 8) {
    const next = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
    if (next === s) break
    s = next
  }
  s = s.replace(/[{}]/g, '')
  return s
}

/**
 * 判断两个数学答案是否等值。
 * @returns {{equal:boolean, by:'numeric'|'text'|'none', a:number|null, b:number|null}}
 */
export function mathEqual(a, b) {
  const na = toNumeric(a)
  const nb = toNumeric(b)
  if (na != null && nb != null) {
    const diff = Math.abs(na - nb)
    const tol = Math.max(1e-6, Math.max(Math.abs(na), Math.abs(nb)) * 1e-4)
    if (diff <= tol) return { equal: true, by: 'numeric', a: na, b: nb }
  }
  const ta = normalizeText(a)
  const tb = normalizeText(b)
  if (ta && tb && ta === tb) return { equal: true, by: 'text', a: na, b: nb }
  return { equal: false, by: 'none', a: na, b: nb }
}

/**
 * 学生答案是否为数学表达式（而非单纯的 ABCD 字母或简单文字）。
 * 用于决定是否触发等值匹配 / 人工复核提示。
 */
export function isMathExpression(s) {
  const t = String(s || '')
  return /\\frac|\\dfrac|\\tfrac|\\sqrt|√|π|\\pi|\d\s*\/\s*\d|\$/.test(t)
}

/** 从选项字符串中提取答案值，如 "A. $\\frac{2}{3}$" → "\\frac{2}{3}" */
export function extractOptionValue(opt) {
  const t = String(opt || '').trim()
  const m = t.match(/^\s*[A-Da-d][.．、:：]\s*(.+)$/)
  return (m ? m[1] : t).trim()
}

/** 从选项字符串中提取选项字母 */
export function extractOptionKey(opt) {
  const m = String(opt || '').trim().match(/^\s*([A-Da-d])[.．、:：]/)
  return m ? m[1].toUpperCase() : ''
}

if (process.argv.includes('--self-test')) {
  const cases = [
    ['\\frac{\\sqrt{3}}{4}', '√3/4', true],
    ['\\frac{2}{4}', '1/2', true],
    ['0.5', '\\frac{1}{2}', true],
    ['\\frac{1}{3}', '0.333', false], // 容差内其实≈，这里 0.333 误差 3e-4 > 1e-4... 看结果
    ['B', 'B', true],
    ['\\frac{\\sqrt{3}}{2}', '\\frac{1}{2}', false],
  ]
  for (const [a, b, expect] of cases) {
    const r = mathEqual(a, b)
    console.log(`${a}  vs  ${b}  => ${r.equal ? '等值' : '不等'} (${r.by}, ${r.a ?? '-'}/${r.b ?? '-'})  expect=${expect ? '等值' : '不等'}  ${r.equal === expect ? '✅' : '⚠️'}`)
  }
}
