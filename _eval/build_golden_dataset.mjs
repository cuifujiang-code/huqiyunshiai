/**
 * 从题库导出的原始 JSON 生成规范化黄金测试集
 * 产出：
 *   _eval/golden_dataset/questions.json  —— 10 题（含分类、模拟 OCR 原文、断言预期）
 *   _eval/golden_dataset/manifest.json   —— 分类清单 + 断言标准
 */
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.join(process.cwd(), '_eval/golden_dataset')
const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'questions_raw.json'), 'utf8'))

// 题号 → 分类（与选题时一致）
const PLAN = [
  { id: '35385ef7-dc6f-4ca6-bc7f-20b33c8daf0f', cat: 'geometry', note: '四棱锥 P-ABCD · 带原图 · 二面角' },
  { id: '2d28bb05-dd1c-43b8-81be-5bf82aaa48aa', cat: 'geometry', note: '四棱锥 · 带原图 · 平行+距离' },
  { id: 'ba10b9a3-fbb2-4618-b285-2a67afcfd688', cat: 'geometry', note: '四棱锥 · 带原图 · 垂直证明' },
  { id: 'd9a85646-9bb9-4519-87e0-b5a1b9c263d7', cat: 'fold', note: '菱形沿 CD 折起 · 多解法翻折' },
  { id: 'b51c21c6-d092-452e-a820-4160e7f1fcee', cat: 'fold', note: '等腰直角三角形沿中线翻折 · 直二面角' },
  { id: '5a3e510f-f89f-4e37-9d4c-28d11978f6cf', cat: 'formula', note: '双曲线标准方程 · 复杂分式（含 ABCD）' },
  { id: 'e676909b-6e7f-46bc-8379-2d7cf3fe201e', cat: 'formula', note: '平面四边形 · 根式运算 · 易乱码' },
  { id: '63946ae9-aa1d-4ad0-bf09-505f03c94dca', cat: 'choice', note: '多选 · 四个长选项 · 易吞选项' },
  { id: 'c0c7d600-ff1c-4832-9b9e-fb7fc72035c8', cat: 'choice', note: '集合运算 · 花括号易乱码' },
  { id: 'a32564e7-a312-46c7-93ff-66311f514af1', cat: 'missing_figure', note: '四棱锥 · 原带图，评测时剥离图片模拟缺图兜底' },
]

function stripTags(html) {
  return String(html || '')
    .replace(/<img[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

function firstImage(html) {
  const m = String(html || '').match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i)
  return m ? m[1] : null
}

const byId = new Map(raw.map((q) => [q.id, q]))
const questions = []
let seq = 0

for (const p of PLAN) {
  const q = byId.get(p.id)
  if (!q) { console.error('缺题', p.id); continue }
  seq++
  const options = Array.isArray(q.options) ? q.options : []
  const isChoice = options.length >= 2
  const stemText = stripTags(q.content)
  // 模拟 OCR 散乱原文：题干 + 选项挤在一起（真实 OCR 常见形态）
  const ocrText = isChoice
    ? `${stemText} ${options.join(' ')}`
    : stemText
  const imgSrc = firstImage(q.content)

  questions.push({
    case_id: `g${String(seq).padStart(2, '0')}`,
    id: q.id,
    category: p.cat,
    note: p.note,
    question_type: q.question_type,
    grade: q.grade,
    knowledge_point: q.knowledge_point || '',
    content_html: q.content,
    ocr_text: ocrText,
    options,
    is_choice: isChoice,
    has_figure: !!imgSrc,
    figure_src: imgSrc,
    // 该题原图是否在评测中被剥离（模拟缺图）
    force_missing_figure: p.cat === 'missing_figure',
    answer: q.answer || '',
    analysis: q.analysis || '',
    expect: {
      // 选择题必须完整含 A/B/C/D；解答题不要求选项
      required_options: isChoice ? ['A', 'B', 'C', 'D'] : [],
      // 每题都必须有 summary（点睛评析），≤50 字
      require_summary: true,
      // 解答题排版必须留答题区
      require_answer_space: /解答题|证明题/.test(q.question_type) || /解答/.test(p.cat),
      // 该题是否应触发缺图占位符
      expect_figure_placeholder: p.cat === 'missing_figure',
    },
  })
}

fs.writeFileSync(path.join(DIR, 'questions.json'), JSON.stringify(questions, null, 2), 'utf8')

const manifest = {
  version: '1.0',
  created_at: new Date().toISOString(),
  purpose: '自愈式多智能体质检 · 第一阶段黄金测试集',
  total: questions.length,
  categories: {
    geometry: '带复杂几何图的真题（验证绘图智能体原图比例与视觉质检）',
    fold: '多解法翻折题（验证 GGB 拓扑与解析双解法）',
    formula: '易乱码复杂公式（验证 LaTeX 保真）',
    choice: '四长选项选择题（验证 ABCD 完整性，最易吞选项）',
    missing_figure: '缺图需兜底（验证占位符不阻断、不错位）',
  },
  assertions: {
    parse: {
      owner: '解析智能体',
      rules: [
        '选择题 Markdown 必须包含完整 A/B/C/D 选项，缺任一即判 0 分',
        '每道题必须生成 summary（点睛评析），且 ≤50 字',
      ],
    },
    draw: {
      owner: '绘图智能体',
      rules: [
        '原图提取输出的图片宽高比与原图误差 < 2%',
        'GGB 生成图必须通过 Vision 模型拓扑审查（checkGgbStructureSanity=PASS）',
      ],
    },
    layout: {
      owner: '排版智能体',
      rules: [
        '生成的 HTML/PDF 正文中裸奔源码（未渲染的 $...$ 或 <img> 文本）必须为 0 处',
        '解答题必须留出答题空白区（.answer-space）',
      ],
    },
  },
  items: questions.map((q) => ({
    case_id: q.case_id, id: q.id, category: q.category, note: q.note,
    is_choice: q.is_choice, has_figure: q.has_figure,
  })),
}
fs.writeFileSync(path.join(DIR, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

console.log(`生成 ${questions.length} 题`)
for (const q of questions) {
  console.log(` ${q.case_id} [${q.category}] ${q.is_choice ? '选择' : '非选择'} 图:${q.has_figure ? '有' : '无'}${q.force_missing_figure ? '(评测剥离)' : ''} 选项:${q.options.length} · ${q.note}`)
}
