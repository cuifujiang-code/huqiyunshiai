import { gradeObjectiveExact, matchFormulaToChoice } from '../server/student/structuredGrading.js'

const opts = [
  'A. $\\frac{1}{4}$',
  'B. $\\frac{\\sqrt{3}}{4}$',
  'C. $\\frac{1}{2}$',
  'D. $\\frac{\\sqrt{3}}{2}$',
]
const cases = [
  ['填空 手写√3/4 vs 标准 \\frac{\\sqrt{3}}{4}',
    () => gradeObjectiveExact({ studentAnswer: '√3/4', standardAnswer: '\\frac{\\sqrt{3}}{4}', fullScore: 5 })],
  ['填空 手写公式不等值（√2/4）',
    () => gradeObjectiveExact({ studentAnswer: '\\frac{\\sqrt{2}}{4}', standardAnswer: '\\frac{\\sqrt{3}}{4}', fullScore: 5 })],
  ['选择 手写√3/4 应映射到选项 B',
    () => matchFormulaToChoice({ studentAnswer: '√3/4', options: opts })],
  ['选择 手写 \\frac{1}{2} 应映射到选项 C',
    () => matchFormulaToChoice({ studentAnswer: '\\frac{1}{2}', options: opts })],
  ['选择 普通字母答错仍判0（不放水）',
    () => gradeObjectiveExact({ studentAnswer: 'A', standardAnswer: 'B', fullScore: 5 })],
]
for (const [name, fn] of cases) console.log(name, '→', JSON.stringify(fn()))
