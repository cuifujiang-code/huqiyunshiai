/**
 * 考察意图三级裁判链 · 三题试跑
 * 生成器 DeepSeek → 批判器 豆包 → 裁决器 Workbuddy（人工/主脑裁决，输出另存）
 *
 * 运行：node _scripts/intent_judge_trial.mjs
 * 依赖：项目根 .env.local（DEEPSEEK_API_KEY / DOUBAO_API_KEY / DOUBAO_TEXT_MODEL）
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'

dotenv.config({ path: path.resolve(process.cwd(), '.env.local'), override: true })
dotenv.config()

const { callDeepSeekAI } = await import('../server/deepseekClient.js')
const { callDoubaoAI } = await import('../server/doubaoClient.js')

const QUESTIONS = [
  {
    key: 'newdef',
    category: '新定义运算 · 向量叉积型',
    source: '题库 id 84c22b6c-9158-4e77-b8fb-335cbcef6d07',
    stem: `设平面内两个非零向量 $\\vec{a}, \\vec{b}$ 的夹角为 $\\theta$，定义一种运算"$\\otimes$"：$\\vec{a}\\otimes\\vec{b}=|\\vec{a}||\\vec{b}|\\sin\\theta$．试求解下列问题：
(1) 已知 $|\\vec{a}|=1, |\\vec{b}|=2, \\vec{a}\\cdot\\vec{b}=1$，求 $\\vec{a}\\otimes\\vec{b}$ 的值；
(2) 在平面直角坐标系中，已知点 $A(1,2), B(3,4)$，$O$ 为坐标原点，求 $\\overrightarrow{OA}\\otimes\\overrightarrow{OB}$ 的值；
(3) 已知向量 $\\vec{m}=(\\cos x, \\sin x), \\vec{n}=(\\sqrt{3},1)$，求 $\\vec{m}\\otimes\\vec{n}$ 的最小值．`,
  },
  {
    key: 'solid',
    category: '立体几何 · 翻折动点与二面角范围',
    source: '队列 q_1062630578944524523.json 第18题',
    stem: `如图，在几何体中，四边形 $ABCD$ 为矩形，$AB=2, AD=1$，$EA\\perp$ 平面 $ABCD$，$EA\\parallel DC$，$EA=2$，点 $M$ 为线段 $AC$ 上一点，且 $CM=\\frac{1}{2}MA$．
(1) 在线段 $DA_1$ 上取点 $N$，使得 $NA_1=2DN$，证明：$EN\\parallel$ 平面 $A_1BM$；
(2) 如图，以 $DE$ 的中点 $O$ 为原点，$OD$ 所在直线以及相应的垂线分别为 $x,y,z$ 轴，建立空间直角坐标系，当平面 $A_1DE\\perp$ 平面 $ABCD$ 时，求点 $D$ 到平面 $A_1BE$ 的距离；
(3) 在 $\\triangle ADE$ 翻折过程中，设二面角 $A_1-DE-A$ 的平面角为 $\\theta$，$\\theta\\in(0,\\pi)$，求 $A_1B$ 的取值范围．`,
  },
  {
    key: 'deriv',
    category: '导数压轴 · 参变分离 + 恒成立最值',
    source: '队列 q_1715011279967727462.json',
    stem: `已知函数 $f(x)=x\\ln x$，$g(x)$ 满足 $g(x)=f'(x)$．
(1) 设 $h(x)=g(x)-ax$，求证：函数 $h(x)$ 在区间 $(0,\\frac{1}{a})$ 上为减函数，在区间 $(\\frac{1}{a},+\\infty)$ 上为增函数；
(2) 设 $F(x)=f(x)-g(x)$．
① 当 $x>1$ 时，求 $F(x)$ 的最小值；
② 若对任意实数 $x>0$，$F(x)\\ge bx-1$ 恒成立，求实数 $b$ 的取值范围．`,
  },
]

const GEN_SYS = `你是高中数学教研专家，擅长穿透题目表层、提炼真正的考察意图与思想方法。
只输出严格 JSON 数组，不要 markdown 代码块、不要解释。每道题输出恰好 3 个对象，字段：
{"intent":"这句话具体说明出题人想考什么（必须写清易错点/认知冲突，不许写'考查立体几何'这类章名）","method":"核心思想方法（一句话，可迁移到同类题）","depth":1到5的整数,"evidence":"题干中的哪个设计支撑这个判断"}
要求：三个意图必须分层——(1)概念/定义层 (2)方法/转化层 (3)陷阱/素养层；禁止套话；不要复述解题步骤。`

const CRITIC_SYS = `你是极其苛刻的高中数学命题审稿人。你的任务不是夸奖，而是找出"假大空"标签。
只输出严格 JSON 对象，不要 markdown 代码块、不要解释。字段：
{"buzzwords":["被判定为套话的标签原文"],"why":["一句话说明为什么它放到任何一道同章节题上都成立、因而无效"],"missing":["生成器漏掉的、这道题独有的深层意图"],"verdict":"一句话总评"}
判断标准：如果删掉题目-specific 信息后标签仍成立，就是套话；如果只写章名/通用能力词（逻辑推理、数学运算、建模），一律判为套话。`

function parseJson(raw) {
  let s = String(raw || '').trim()
  s = s.replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim()
  const m = s.match(/[\[{][\s\S]*[\]}]/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch { return null }
}

const out = []
for (const q of QUESTIONS) {
  console.log(`\n${'='.repeat(70)}\n【${q.key}】${q.category}\n${'='.repeat(70)}`)

  let gen = null
  try {
    const raw = await callDeepSeekAI(GEN_SYS, `题目：\n${q.stem}\n\n请输出 3 个考察意图。`, {
      maxTokens: 1800, temperature: 0.2, label: 'Gen-DeepSeek',
    })
    gen = parseJson(raw)
    console.log('[DeepSeek 生成器]\n', raw)
  } catch (e) {
    console.log('[DeepSeek 失败]', e?.message || e)
  }

  let critic = null
  if (gen) {
    try {
      const raw = await callDoubaoAI(CRITIC_SYS,
        `题目：\n${q.stem}\n\n生成器给出的 3 个考察意图：\n${JSON.stringify(gen, null, 2)}\n\n请严格批判。`,
        { maxTokens: 1600, temperature: 0.1, label: 'Critic-Doubao' })
      critic = parseJson(raw)
      console.log('[豆包 批判器]\n', raw)
    } catch (e) {
      console.log('[豆包失败]', e?.message || e)
    }
  }
  out.push({ ...q, generator: gen, critic })
}

const dst = path.resolve(process.cwd(), '_reports/intent_judge_trial.json')
fs.mkdirSync(path.dirname(dst), { recursive: true })
fs.writeFileSync(dst, JSON.stringify(out, null, 2), 'utf-8')
console.log(`\n[DONE] ${dst}`)
