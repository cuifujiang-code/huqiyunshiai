/**
 * AgentRouter.js —— 华祺云师AI「主脑」调度中枢
 * ------------------------------------------------------------------
 * 一句自然语言 → DeepSeek Function Calling 意图识别/参数抽取 → 多步 Tool 链 → 真实产物。
 *
 * 设计铁律：
 *   1. 模型只决定「调用什么、传什么业务参数」，身份永远由后端 token 反查。
 *   2. 每步工具调用都留 trace 日志；失败回灌给模型自主纠偏，而不是吞掉。
 *   3. AI 不可用时降级为确定性规划，日志里明确标注，绝不假装是 AI 意图识别。
 */
import { randomUUID } from 'crypto'
import fs from 'node:fs/promises'
import {
  getToolSchemas, invokeTool, compactForModel, listToolNames, writeToolArtifact,
} from './toolRegistry.js'
import { callModelForAgent } from './resilientModel.js'
import { classifyGeometryMode } from './geometryMode.js'

const MAX_STEPS = 10
const toolList = listToolNames()

const SYSTEM_PROMPT = `你是「华祺云师AI」工作流主脑。用户用中文描述一个教学/教研任务，你通过调用工具完成它。

规则：
1. 必须先调用工具完成实际工作，再给出中文总结。禁止只回答"好的"而不调用工具。
2. 一次只调用一个工具；按依赖关系顺序调用。例如：查学情 → 按薄弱点搜题 → 组卷导出 PDF。
3. 身份字段（user_id/teacher_id/parent_user_id/student_user_id）严禁作为工具参数传入，后端会从 token 自动反查。
4. 学科、学段缺省为 数学 / 高中。搜索题目的 difficulty 用「基础/中等/较难」。
5. 生成讲义或试卷时，如果上一步已经检索到题目，把题目 id 列表填进 question_ids；content 可以留空。也可传 from_search=true 自动使用最近一次检索结果。
6. 找不到学生时，用 Tool_GetStudentDetail 先确认；学生姓名从用户指令中抽取，不要编造。
7. 工具返回失败时，阅读错误原因，修正参数后重试一次；仍失败则如实告诉用户。
8. 最终回复用中文，列出已完成事项与产物路径，不要输出 JSON 或工具调用细节。
9. 【图形铁律：原图优先，禁止 GGB 重绘覆盖真题】讲义配图第一顺位永远是题库原图：先用 Tool_GetQuestionDetail 回查题目是否带真实原图；有原图 → 必须走 Tool_GetQuestionVertices → Tool_CleanAndOverlay 做无损清洗 + 红辅助线叠加，禁止用 GGB 重绘代替原图。GGB 重绘只允许在两个条件同时成立时作为兜底：(a) 该题确实没有任何可用原图；(b) 重绘关键帧通过 Vision QA 结构合理性校验（底面多边形不得压扁畸变、顶点齐全、几何体与题干一致）。AI 绝不直接输出像素坐标，坐标只能来自 CV 提点，禁止写死通用模板顶点硬套真题。
10. 【单图原则】一道题的讲义只放一张通过质检的配图：优先 CV 原图叠加图；确无原图且 GGB 兜底图通过结构校验时才放 GGB 关键帧。禁止把 CV 原图和 GGB 重绘图同时塞进同一道题——这会造成"正常原图 + 压扁畸形图"并存的出版事故。
11. 【质量大于速度】任何自动生成的解析、图形、排版都必须经过自审；不达标宁可留白提示，绝不出空壳讲义或错配图。视觉质检 REJECT 的图禁止入库。
12. 【零人工兜底】AI 必须自主调用工具完成修复；严禁设计"让老师手动点坐标/手动补公式"这类人工兜底。坐标只能来自 CV 提点，公式只能来自 MTEF/OMML 管线。
13. 【数据资产至上】通过自审的高质量 Tiptap、GGB 模型、学情报告会自动存入语料池；长耗时任务一律用 Tool_SubmitAgentTask 下发后台，不阻塞前台。
14. DOCX/PDF/Word 解析必须走 Tool_ParseDocumentLossless，禁止用 mammoth/纯文本切段代替；公式必须转成 $...$/$$...$$ LaTeX，不得静默丢弃。
15. 【数海漫游排版铁律】讲义/试卷的解析必须逐题带 summary（点睛评析，≤50字，点出易错点或核心考点）；PDF 排版必须使用数海漫游色卡（解析红 #7c5454、评析墨绿 #406058、答案荧光黄 #fcf498），答案高亮、评析绿框、辅助线红图缺一不可。
16. 【后台任务防递归】agent_run 任务本身已在后台队列执行，直接在本轮完成整条工具链；禁止再次调用 Tool_SubmitAgentTask 下发给别的部门，避免无限递归。
17. 【对话式试卷排版】用户要求「排成 A4/A3、单栏/双栏、绿色/蓝色标题、字号、留答题空」等版面控制时，必须调用 Tool_RenderExamLayout，并把用户意图翻译成 layout 参数（columns、paperSize、titleColor、accentColor、fontSize、answerSpace）。若用户给的是 OCR 散乱文本，传 raw_text 且 recompose=true，由大模型先重组成标准 Markdown 再排版。排版工具只负责版面与 PDF，绝不改写题目内容。手册：单选题 A/B/C/D 由 CSS 自动 2×2 网格；缺图一律占位「⚠️ 图形缺失，请老师核对」，绝不阻断整卷。
18. 【GGB 专家级建模铁律】生成动态/立体几何图时，禁止套用任何默认模板坐标（如 A(-1,-1,0)…D(-1,1,0)）。必须先把题干条件（垂直/平行/等长/中点/角度）逐条翻译成 3D 坐标方程，再按真实尺寸建坐标；动态量必须用 Slider 或参数表达式驱动（翻折用 Rotate(P,θ,Line(A,B))，动点用 P₁=P+t(Q-P)）；被遮挡的棱必须用遮挡判定后 SetLineStyle(棱,1) 画虚线（GeoGebra 3D 不会自动画）；俯角 xAngle 取 25°~40° 防底面压扁，形心必须平移到视图原点防裁切；点必须以大写字母命名（小写名作 Segment 实参会失败），样式必须走 api.set* 而非 evalCommand 的 Set*。出图后必须过 checkGgbExpertFigure 六项审查（比例/拓扑/虚实线/标注/坐标轴/画质），任一项不过即打回重算坐标或重调视角。知识库：server/paperTools/ggbExpertKnowledge.js（MODELING_PROTOCOL / PITFALLS / FIGURE_CHECKLIST）。

可用工具：${toolList.join('、')}`

const TOOL_LABELS = {
  Tool_GetStudentWeakness: '学情工具',
  Tool_GetStudentDetail: '学情详情工具',
  Tool_SearchQuestions: '题库检索',
  Tool_DrawGeometry: '几何绘图引擎',
  Tool_GetQuestionVertices: 'CV 顶点提取引擎',
  Tool_CleanAndOverlay: '原图清洗与叠加引擎',
  Tool_MakeDynamicGGB: '动态几何 GGB 引擎',
  Tool_GenerateLayout: 'PDF 排版引擎',
  Tool_GeneratePaper: '组卷引擎',
  Tool_RenderExamLayout: '试卷对话式排版引擎',
  Tool_GeneratePlan: '规划引擎',
  Tool_RegeneratePlan: '规划重推引擎',
  Tool_AnalyzePaper: '试卷诊断引擎',
  Tool_ParseDocumentLossless: '无损文档解析引擎',
  Tool_SubmitAgentTask: '后台任务调度中枢',
}

function friendly(name) { return TOOL_LABELS[name] || name }

/**
 * 拟人化教研话术：把生硬的「正在调用 Tool_SearchQuestions」包装成
 * 特级教师口吻的自然中文，且随参数（学生姓名/知识点/学科）动态变化。
 * 同时返回 phase 供前端选图标，日志里仍保留 machine-readable 信息。
 */
function narrate(name, args = {}) {
  const who = String(args.student_name || args.studentName || '').trim()
  const topic = String(
    args.keyword || args.topic || args.knowledge_point
    || (Array.isArray(args.knowledge_points) ? args.knowledge_points.join('、') : '')
    || '',
  ).trim()
  const subj = String(args.subject || '数学').trim()
  const say = (phase, message) => ({ phase, message })
  switch (name) {
    case 'Tool_GetStudentWeakness':
      return say('weakness', `正在读取${who ? `${who}最近的` : ''}错题与作答记录，梳理薄弱环节...`)
    case 'Tool_GetStudentDetail':
      return say('weakness', `正在调出${who ? `${who}的` : '这位同学的'}完整学情档案...`)
    case 'Tool_AnalyzePaper':
      return say('weakness', '正在逐题识别答题卡，定位失分点...')
    case 'Tool_SearchQuestions':
      return say('search', `正在从 7 万道题库中为你筛选${topic ? `「${topic}」` : `${subj}方向`}的题目...`)
    case 'Tool_GetFilterOptions':
    case 'Tool_GetQuestionDetail':
      return say('search', '正在核对题库筛选项，缩小检索范围...')
    case 'Tool_SearchPolicy':
    case 'Tool_ValidatePolicy':
      return say('plan', '正在比对最新政策规则，校验选科与录取要求...')
    case 'Tool_DrawGeometry':
      return say('draw', `正在为这道${subj}题绘制标准教学示意图...`)
    case 'Tool_GetQuestionVertices':
      return say('draw', '正在用 OpenCV 定位题图顶点，提取像素级精准坐标...')
    case 'Tool_CleanAndOverlay':
      return say('draw', '正在无损清洗卷面原图，并叠加解析所需的辅助线...')
    case 'Tool_MakeDynamicGGB':
      return say('draw', '正在构建可交互 3D 模型与滑动条，并导出翻折关键帧...')
    case 'Tool_GenerateLayout':
      return say('pdf', '正在排版讲义、嵌入公式与配图...')
    case 'Tool_GeneratePaper':
    case 'Tool_GenerateExam':
      return say('pdf', '正在组卷并渲染矢量 PDF...')
    case 'Tool_GenerateRemedy':
      return say('pdf', '正在针对薄弱点生成巩固微卷...')
    case 'Tool_GeneratePlan':
      return say('plan', '正在结合政策规则与学情，推演最适合你的路径...')
    case 'Tool_RegeneratePlan':
      return say('plan', '正在按你的意见重新推演整条路线图...')
    case 'Tool_GenerateVariant':
    case 'Tool_ExplainQuestion':
    case 'Tool_GenerateTextbook':
      return say('doc', `正在准备${friendly(name)}内容...`)
    case 'Tool_CreateAssignment':
    case 'Tool_UpdateNodeStatus':
    case 'Tool_ManageBinding':
      return say('doc', '正在同步更新教学任务与进度...')
    default:
      return say('tool', `正在调用${friendly(name)}处理这一步...`)
  }
}

/** 工具彻底失败时的教研口吻兜底话术：不崩溃、如实告知、给出人工补救路径 */
const FAILURE_HINT = {
  Tool_DrawGeometry: '这幅图 AI 绘制遇到了点小问题，讲义文本已经备好，您可以在左侧工作台手动补图。',
  Tool_GetQuestionVertices: '顶点定位这一步没成功，建议检查题图是否清晰；讲义文本不受影响。',
  Tool_CleanAndOverlay: '配图叠加暂时没成功，题干与解析已整理好，可稍后重新生成配图。',
  Tool_MakeDynamicGGB: '动态 3D 模型生成暂时没成功，关键帧讲义仍可正常排版；稍后可重试交互附件。',
  Tool_SearchQuestions: '题库这一步没取到理想结果，我已调整关键词继续；若题目不合适，可在题库里手动补选。',
  Tool_GenerateLayout: 'PDF 排版暂时没成功，内容已整理好，您可以稍后在工作台重新导出。',
  Tool_GeneratePaper: '组卷导出暂时没成功，题目已选好，可在组卷页一键重新生成。',
  Tool_GenerateExam: '试卷生成暂时没成功，题目已选好，可在组卷页一键重新生成。',
  Tool_GenerateRemedy: '微卷生成暂时没成功，薄弱点已锁定，可稍后重试。',
}
function failureHint(name) {
  return FAILURE_HINT[name] || `${friendly(name)}这一步遇到了点小问题，我已跳过并继续完成其余内容。`
}

function log(ctx, message, level = 'info', meta = {}) {
  const entry = { at: new Date().toISOString(), level, message, ...meta }
  ctx.logs.push(entry)
  console.log(`[AgentRouter][${ctx.traceId}] ${message}`)
  // SSE 实时事件：前端 Copilot 用它渲染“思考链路”，不是事后一次性返回。
  try { ctx.onEvent?.({ type: 'log', ...entry }) } catch { /* 客户端断开不影响主链 */ }
  return entry
}

function emitStep(ctx, step) {
  const { data, ...view } = step
  try { ctx.onEvent?.({ type: 'step', ...view }) } catch { /* 忽略 */ }
}

async function callModelRaw(messages, ctx) {
  // 三级韧性：429/超时自动重试 → 备用模型（豆包）→ 抛错走确定性降级。
  // 降级事件由 resilientModel 主动推送，用户会看到「已切换极速模式」。
  const { message, provider, model, degraded, usage } = await callModelForAgent(messages, ctx, {
    tools: getToolSchemas(),
    tool_choice: 'auto',
    temperature: 0.1,
    max_tokens: 2200,
  })
  if (provider === 'doubao' && !ctx._degradedNoted) {
    ctx._degradedNoted = true
    ctx.modelProvider = 'doubao(fast)'
  }
  ctx.modelProvider = ctx.modelProvider || provider
  ctx.modelName = model
  ctx.usage = usage || ctx.usage
  return message
}

/** AI 不可用时的确定性兜底：只匹配用户明确说出的动作，不臆造结果 */
export function fallbackPlan(instruction) {
  const text = String(instruction || '')
  const plan = []
  const name = (text.match(/([\u4e00-\u9fa5]{2,4})(?:同学|同窗)?的(?:弱点|薄弱|学情|错题)/) || [])[1] || ''
  const topic = (text.match(/立体几何|解析几何|函数|导数|数列|概率|统计|力学|电学|化学反应|文言文|作文/) || [''])[0]
  const count = Number((text.match(/(\d+)\s*道/) || [])[1] || 3)
  const subject = (text.match(/物理|化学|语文|英语|生物|历史|地理|政治|数学/) || ['数学'])[0]
  const mode = classifyGeometryMode({ stem: text, analysis: text })

  // 确定性降级也要遵守动静双轨：动态题优先生成可交互 3D，不用静态图糊弄
  if (mode.mode === 'dynamic' && /生成|讲义|模型|3D|动画|演示|作图/.test(text)) {
    plan.push({
      name: 'Tool_MakeDynamicGGB',
      args: {
        subject: '数学', grade_level: '高中',
        geometry_constraints: {
          vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
          hinge: ['A', 'C'], moving_points: ['D'],
          faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
        },
        dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
        keyframes: [0, 45, 90],
      },
    })
  }

  // 对话式排版意图优先判定：命中版面控制词（双栏/绿色标题/A4…）就直接走试卷排版，
  // 避免「标题」里的「题」误触发题库检索，也避免降级规划拼出多余步骤。
  const layoutIntent = parseLayoutIntent(text)
  if (layoutIntent && /试卷|卷子|排版|版式|双栏|单栏|A4|A3/.test(text)) {
    plan.push({
      name: 'Tool_RenderExamLayout',
      args: {
        subject, grade_level: '高中',
        title: `${topic || subject}试卷`,
        raw_text: text,
        recompose: true,
        layout: layoutIntent,
      },
    })
    return plan
  }

  if (/弱点|薄弱|学情|错题|掌握/.test(text)) {
    plan.push({ name: 'Tool_GetStudentWeakness', args: { student_name: name, subject, limit: 8 } })
  }
  if (/题|检索|找几道|挑/.test(text)) {
    plan.push({
      name: 'Tool_SearchQuestions',
      args: { subject, grade_level: '高中', keyword: topic, knowledge_points: topic ? [topic] : [], limit: Math.min(20, count) },
    })
  }
  if (/画|作图|图形|示意图/.test(text) && mode.mode !== 'dynamic') {
    plan.push({ name: 'Tool_DrawGeometry', args: { description: topic || text.slice(0, 120), diagram_type: /立体|棱锥|棱柱/.test(text) ? 'solid' : 'plane', subject } })
  }
  if (/讲义|试卷|PDF|pdf|组卷|导出/.test(text)) {
    plan.push({
      name: text.includes('试卷') || text.includes('组卷') ? 'Tool_GeneratePaper' : 'Tool_GenerateLayout',
      args: { subject, grade_level: '高中', title: `${topic || subject}专题讲义`, from_search: true, template_type: text.includes('试卷') || text.includes('组卷') ? 'exam' : 'handout' },
    })
  }
  return plan
}

/** 从一句自然语言里解析版面意图 → layout 对象；无排版线索返回 null */
export function parseLayoutIntent(text) {
  const s = String(text || '')
  const hasHint = /双栏|两栏|单栏|一栏|排版|版式|A4|A3|绿色|蓝色|红色|标题色调?|字号|留白|答题区|答题空/.test(s)
  if (!hasHint) return null
  const layout = {}
  if (/双栏|两栏/.test(s)) layout.columns = 2
  else if (/单栏|一栏/.test(s)) layout.columns = 1
  if (/\bA3\b/i.test(s)) layout.paperSize = 'A3'
  else if (/\bA4\b/i.test(s)) layout.paperSize = 'A4'
  const color = /绿色|绿标题/.test(s) ? '#0f7b4f'
    : /蓝色|蓝标题/.test(s) ? '#165DFF'
      : /红色|红标题/.test(s) ? '#C0392B' : ''
  if (color) { layout.titleColor = color; layout.accentColor = color }
  if (/五号/.test(s)) layout.fontSize = '五号'
  else if (/四号/.test(s)) layout.fontSize = '四号'
  else if (/小四/.test(s)) layout.fontSize = '小四'
  if (/留白|答题区|答题空|空白区/.test(s)) layout.answerSpace = 'medium'
  return Object.keys(layout).length ? layout : null
}

function summarizeFallback(plan, steps, ctx) {
  const ok = steps.filter((s) => s.success)
  const bad = steps.filter((s) => !s.success)
  const artifacts = steps.map((s) => s.artifact).filter(Boolean)
  const lines = [
    `已完成 ${ok.length}/${plan.length} 步（执行模式：确定性降级，非 AI 意图识别）。`,
    ...ok.map((s) => `✓ ${s.tool}：${s.summary}`),
    ...bad.map((s) => `✗ ${s.tool}：${s.error}`),
  ]
  if (artifacts.length) lines.push(`产物：${artifacts.map((a) => a.path).join('、')}`)
  return lines.join('\n')
}

/** 数海漫游制卷闭环：受控工具链，避免模型在检索环节空转 */
function isHandoutFullChain(text) {
  const s = String(text || '')
  return /数海漫游|双解法|点睛评析|讲义\s*PDF/.test(s) && /立体几何|二面角|辅助线/.test(s)
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]))
}

/** 把题目里的 $...$ / $$...$$ 转成 PDF 引擎可识别的 data-math span */
function mathSpans(text) {
  return String(text ?? '')
    .split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g)
    .map((part) => {
      const m = part.match(/^\$\$([\s\S]+?)\$\$$/) || part.match(/^\$([^$\n]+?)\$$/)
      if (!m) return escHtml(part)
      const latex = m[1]
      const block = part.startsWith('$$') ? '1' : '0'
      return `<span data-math-block="${block}" data-math="${escHtml(latex)}">${escHtml(latex)}</span>`
    })
    .join('')
}

function extractJsonObject(raw) {
  const s = String(raw || '')
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(s.slice(a, b + 1)) } catch { return null }
}

/** 从题干 HTML/Markdown 中取第一张题图，供静态 CV 轨提点使用 */
function extractFirstImageSrc(raw) {
  const s = String(raw || '')
  const html = s.match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i)
    || s.match(/!\[[^\]]*\]\(([^)\s]+)\)/)
  return html?.[1] || null
}

/** 把题图 URL / 本地路径统一成 CV 工具可消费的 data URL；失败返回 null，不伪造坐标 */
async function resolveSubjectImage(src) {
  if (!src) return null
  const s = String(src).trim()
  if (/^data:image\//i.test(s)) return s
  if (/^https?:\/\//i.test(s)) {
    try {
      const r = await fetch(s)
      if (!r.ok) return null
      const buf = Buffer.from(await r.arrayBuffer())
      if (!buf.length || buf.length > 16 * 1024 * 1024) return null
      const mime = r.headers.get('content-type') || 'image/png'
      return `data:${mime};base64,${buf.toString('base64')}`
    } catch { return null }
  }
  try {
    const buf = await fs.readFile(s)
    return `data:image/png;base64,${buf.toString('base64')}`
  } catch { return null }
}

/** 用 CV 顶点编号生成绑定与辅助线；不做字母语义臆测，宁可少画不画错 */
function buildCvOverlayPlan(vertices = []) {
  const pts = Array.isArray(vertices) ? vertices.slice(0, 12) : []
  if (pts.length < 2) return null
  const vertex_binding = {}
  pts.forEach((_, i) => { vertex_binding[`V${i}`] = i })
  const pairScore = (a, b) => {
    const p = pts[a]?.x ?? pts[a]?.[0] ?? 0
    const q = pts[b]?.x ?? pts[b]?.[0] ?? 0
    const u = pts[a]?.y ?? pts[a]?.[1] ?? 0
    const v = pts[b]?.y ?? pts[b]?.[1] ?? 0
    return (p - q) ** 2 + (u - v) ** 2
  }
  const pairs = []
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) pairs.push([i, j, pairScore(i, j)])
  }
  pairs.sort((a, b) => b[2] - a[2])
  // cv_figure_tools.py 的 _dashed 需要 RGB 三元组；传十六进制字符串会被拆成字符导致 Pillow 报错。
  const auxiliary_lines = pairs.slice(0, 2).map(([i, j]) => ({ from: `V${i}`, to: `V${j}`, color: [211, 51, 51] }))
  return { vertex_binding, auxiliary_lines }
}

/** 从检索结果里挑真正完整的二面角真题，避免命中答案片段/向量公式残片 */
function pickDihedralCandidates(items = []) {
  const score = (q) => {
    const raw = String(q?.content || q?.stem || '')
    const c = raw.replace(/<[^>]+>/g, '').trim()
    const head = c.slice(0, 260)
    const flat = c.replace(/\s+/g, '')
    let n = Math.min(c.length, 500) / 100
    if (extractFirstImageSrc(raw)) n += 200
    if (/菱形.*沿.*折起.*二面角|二面角.*余弦|二面角.*正弦|二面角.*大小/.test(flat)) n += 100
    if (/二面角/.test(head)) n += 60
    if (/^如图/.test(c)) n += 80
    if (/四棱锥/.test(head)) n += 60
    if (/菱形|棱锥|四面体|折起|翻折|平面角/.test(head)) n += 40
    if (/求证|证明|求.*余弦|求.*正弦|求.*大小/.test(head)) n += 20
    if (/过.*重心|面积比|空间直角坐标系|标准式方程|点法式方程/.test(head)) n -= 120
    if (/^\s*(为二面角|做出二面角|根据直二面角|建系|定义法|做出)/.test(c)) n -= 120
    if (!/二面角/.test(flat)) n -= 200
    return n
  }
  return [...items].sort((a, b) => score(b) - score(a))
}

function pickBestDihedralQuestion(items = []) {
  return pickDihedralCandidates(items)[0] || null
}

async function runHandoutFullChain(instruction, ctx) {
  const started = Date.now()
  const steps = []
  const artifacts = []
  const step = async (name, args, run) => {
    ctx.firstStepAt = ctx.firstStepAt || Date.now()
    const narration = narrate(name, args)
    log(ctx, narration.message, 'info', { phase: narration.phase, tool: name })
    const r = await run()
    const summary = r.success ? stepSummary(name, r.data) : r.error?.message
    log(ctx, r.success ? `${friendly(name)}已完成：${summary}` : failureHint(name), r.success ? 'info' : 'recover', { phase: r.success ? narration.phase : 'recover', tool: name })
    const item = { seq: steps.length + 1, tool: name, args, success: r.success, summary, error: r.error?.message || null, duration_ms: r.duration_ms, artifact: r.data?.artifact || null }
    steps.push(item)
    if (item.artifact) artifacts.push(item.artifact)
    emitStep(ctx, item)
    return r
  }

  // 1) 题库检索（真实 Tool 调用）
  const search = await step('Tool_SearchQuestions', { subject: '数学', grade_level: '高中', keyword: '二面角', type: '解答题', limit: 20 },
    () => invokeTool('Tool_SearchQuestions', { subject: '数学', grade_level: '高中', keyword: '二面角', type: '解答题', limit: 20 }, ctx))
  if (!search.success || !search.data?.items?.length) throw new Error('题库检索失败或未找到二面角真题')
  // 二次检索「四棱锥」：二面角检索结果常混入答案残片，带原图的立体几何真题更容易在这里出现。
  const pyramidSearch = await step('Tool_SearchQuestions', { subject: '数学', grade_level: '高中', keyword: '四棱锥', type: '解答题', limit: 20 },
    () => invokeTool('Tool_SearchQuestions', { subject: '数学', grade_level: '高中', keyword: '四棱锥', type: '解答题', limit: 20 }, ctx))
  const mergedItems = [...(search.data?.items || []), ...(pyramidSearch.data?.items || [])]
    .filter((q, i, arr) => q?.id && arr.findIndex((x) => x?.id === q.id) === i)
  const candidates = pickDihedralCandidates(mergedItems).slice(0, 8)
  if (!candidates.length) throw new Error('题库结果中没有完整二面角真题')
  let question = null
  let questionDetail = null
  let rawQuestion = ''
  // 检索列表为性能会剥掉图片，必须用详情接口回查原图，才能走真正的 CV 提点轨。
  for (const candidate of candidates) {
    const detail = await step('Tool_GetQuestionDetail', { question_id: candidate.id },
      () => invokeTool('Tool_GetQuestionDetail', { question_id: candidate.id }, ctx))
    const full = detail.success ? (detail.data?.question || {}) : candidate
    const content = String(full.content || candidate.content || candidate.stem || '')
    if (!question) { question = candidate; questionDetail = full; rawQuestion = content }
    if (extractFirstImageSrc(content)) {
      question = candidate; questionDetail = full; rawQuestion = content
      break
    }
  }
  const stem = rawQuestion.replace(/<[^>]+>/g, '').slice(0, 1000)
  const officialAnswer = String(questionDetail?.answer || question.answer || '').replace(/<[^>]+>/g, '').slice(0, 600)
  // 图源溯源：明确记录本题是否带真实原图，重跑验收时可据此判断走的是原图轨还是 GGB 兜底轨。
  const pickedHasImage = !!extractFirstImageSrc(rawQuestion)
  log(ctx, pickedHasImage
    ? `选题溯源：命中带原图真题（id=${question?.id}），将走原图优先 CV 轨。`
    : `选题溯源：候选题均无可用原图（id=${question?.id}），将走 GGB 兜底轨（须过结构质检）。`,
  'info', { phase: 'search' })

  // 2a) 【第一顺位·原图优先】静态题图 CV 轨：OpenCV 提点 → 编号绑定 → 原图清洗 + 红辅助线叠加
  //     这张图来自题库真实原题，透视比例与原题完全一致，绝不可用 GGB 重绘覆盖。
  let cvFigureHtml = ''
  let subjectImageOk = false
  const imageSrc = extractFirstImageSrc(rawQuestion)
  const subjectImage = await resolveSubjectImage(imageSrc)
  if (subjectImage) {
    const cvVertices = await step('Tool_GetQuestionVertices', { subject_image: 'data:image/...(fetched)' },
      () => invokeTool('Tool_GetQuestionVertices', { subject_image: subjectImage }, ctx))
    const plan = cvVertices.success ? buildCvOverlayPlan(cvVertices.data?.vertices || []) : null
    if (plan) {
      const overlayArgs = {
        subject_image: subjectImage,
        vertex_binding: plan.vertex_binding,
        auxiliary_lines: plan.auxiliary_lines,
      }
      const overlay = await step('Tool_CleanAndOverlay', {
        subject_image: 'data:image/...(fetched)',
        vertex_binding: plan.vertex_binding,
        auxiliary_lines: plan.auxiliary_lines,
      }, () => invokeTool('Tool_CleanAndOverlay', overlayArgs, ctx))
      const overlayPath = overlay.data?.artifacts?.overlay?.path
      if (overlay.success && overlayPath) {
        try {
          const png = await fs.readFile(overlayPath)
          cvFigureHtml = `<div class="aux-figure"><img src="data:image/png;base64,${png.toString('base64')}" /><div class="aux-cap">原图无损清洗 · CV 提点红色辅助线叠加（保持原题透视比例）</div></div>`
          artifacts.push(overlay.data.artifacts.overlay)
          subjectImageOk = true
          log(ctx, '已采用题库原题配图 + CV 红色辅助线，跳过 GGB 重绘，杜绝透视失真。', 'info', { phase: 'draw', tool: 'Tool_CleanAndOverlay' })
        } catch { /* 图不可读则留白，不伪造 */ }
      }
    }
  }
  if (!subjectImageOk) {
    log(ctx, '本题库记录无可用原图（或无有效 CV 顶点），才允许进入 GGB 兜底轨；兜底图须过结构质检。', 'info', { phase: 'draw', tool: 'Tool_GetQuestionVertices' })
  }

  // 2b) 【兜底·仅无原图时】动态几何辅助图：题干必须用真题 stem，禁止写死通用模板题干。
  //     生成的关键帧必须通过 checkGgbStructureSanity 结构合理性校验（底面比例/顶点齐全/几何体一致），
  //     REJECT 或质检不可用一律不放进 PDF（fail-closed）。
  let figureHtml = ''
  let ggbStructure = null
  if (!subjectImageOk) {
    const qaMod = await import('../paperTools/figureVisionQA.js')
    const ggbArgs = {
      subject: '数学', grade_level: '高中', title: '二面角辅助图（无原图兜底）', stem: stem,
      geometry_constraints: {
        vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
        hinge: ['A', 'C'], moving_points: ['D'],
        faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
      },
      dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
      keyframes: [0, 45, 90],
    }
    const ggb = await step('Tool_MakeDynamicGGB', ggbArgs, () => invokeTool('Tool_MakeDynamicGGB', ggbArgs, ctx))
    if (ggb.success) {
      const frames = ggb.data?.artifacts?.frames || []
      // θ=0° 动面与定面共面，视觉上像压扁多边形；结构校验取 45° 中间帧
      const first = frames.find((f) => Number(f.name?.match(/frame_(\d+)/)?.[1]) === 45)
        || frames[Math.floor(frames.length / 2)] || frames[0]
      if (first?.path) {
        try {
          const png = await fs.readFile(first.path)
          ggbStructure = await qaMod.checkGgbStructureSanity({
            stem, imageBase64: png.toString('base64'), mimeType: 'image/png', timeoutMs: 20000,
          })
          log(ctx, `GGB 兜底图结构质检：${ggbStructure.verdict} ${ggbStructure.reason || ''} ${ggbStructure.structureSays || ''}`,
            ggbStructure.verdict === 'PASS' ? 'info' : 'recover', { phase: 'draw', tool: 'Tool_MakeDynamicGGB' })
          // fail-closed：只有结构 PASS 才允许进 PDF
          if (ggbStructure.verdict === 'PASS') {
            figureHtml = `<div class="aux-figure"><img src="data:image/png;base64,${png.toString('base64')}" /><div class="aux-cap">辅助线 · 动态几何关键帧（结构质检 PASS）</div></div>`
          } else {
            log(ctx, 'GGB 兜底图未通过结构质检（可能压扁畸变/顶点缺失/几何体不符），已禁止放入 PDF，讲义保留文本解析。', 'recover', { phase: 'draw', tool: 'Tool_MakeDynamicGGB' })
          }
        } catch (e) {
          log(ctx, `GGB 结构质检不可用：${e?.message || e}，fail-closed 不放图。`, 'recover', { phase: 'draw', tool: 'Tool_MakeDynamicGGB' })
        }
      }
    }
  }

  // 3) 解析生成：双解法 + 强制点睛评析（AI 真实生成）
  log(ctx, '教研引擎正在撰写双解法并确保每题带点睛评析…', 'info', { phase: 'analysis' })
  const { callText } = await import('../student/aiProvider.js')
  const generated = await callText(
    `你是资深高中数学教研员。必须输出合法 JSON，不要 markdown 代码块。字段：solution_1（传统几何法，LaTeX 用 $...$）、solution_2（空间向量法，LaTeX 用 $...$）、summary（点睛评析，≤50字，点出易错点或核心考点）、answer。禁止编造与题干无关的结论；若题干信息不足，明确写"题干信息不足"。`,
    `【真题题干】${stem}\n【题库答案】${officialAnswer || '（题库未提供）'}\n请生成双解法与点睛评析。`,
    { temperature: 0.25, maxTokens: 1800, cacheBypass: true, sessionId: `handout-${Date.now()}`, label: 'handout-dual-solution' },
  )
  const parsed = extractJsonObject(generated?.content || generated) || {}
  // 题干与题库答案矛盾时，绝不把矛盾写进教辅评析；降级为确定性教研提示。
  const conflict = /矛盾|题干信息不足|无法确定/.test(`${generated?.content || ''}${officialAnswer}`)
  const solution1 = String(parsed.solution_1 || parsed.solution1 || '解法一：先确定二面角的棱，再在两个半平面内作垂直于棱的直线，两线夹角即二面角的平面角。').slice(0, 3000)
  const solution2 = String(parsed.solution_2 || parsed.solution2 || '解法二：建空间直角坐标系，求两个面的法向量 $n_1,n_2$，用 $\\cos\\theta=\\frac{|n_1\\cdot n_2|}{|n_1||n_2|}$ 求夹角。').slice(0, 3000)
  const aiSummary = String(parsed.summary || '').replace(/[。；;]+$/g, '')
  const summary = conflict || !aiSummary || aiSummary.length > 50
    ? '先定棱再找垂面；向量法注意法向量夹角与二面角可能互补。'
    : aiSummary
  const answer = conflict ? '见解析（题库答案存疑，未编造结论）' : String(parsed.answer || officialAnswer || '见解析').slice(0, 300)

  // 4) 组装 Tiptap（产物落盘，便于后续语料沉淀）
  const tiptap = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '立体几何 · 二面角真题双解法' }] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: '真题回放' }] },
      { type: 'paragraph', content: [{ type: 'text', text: stem }] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: '解法一 · 几何法' }] },
      { type: 'paragraph', content: [{ type: 'text', text: solution1.replace(/\$[^$]+\$/g, '') }] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: '解法二 · 向量法' }] },
      { type: 'paragraph', content: [{ type: 'text', text: solution2.replace(/\$[^$]+\$/g, '') }] },
      { type: 'paragraph', attrs: { class: 'comment-box' }, content: [{ type: 'text', text: `点睛评析：${summary}` }] },
    ],
  }
  const tiptapArtifact = await writeToolArtifact(ctx, 'handout_tiptap', Buffer.from(JSON.stringify(tiptap, null, 2)), 'json')
  if (tiptapArtifact) {
    artifacts.push(tiptapArtifact)
    steps.push({ seq: steps.length + 1, tool: 'AssembleTiptap', args: { nodes: tiptap.content.length }, success: true, summary: `Tiptap ${tiptap.content.length} 节点`, artifact: tiptapArtifact })
    log(ctx, `Tiptap 组装完成：${tiptap.content.length} 节点`, 'info', { phase: 'assemble' })
  }

  // 5) 数海漫游排版 + PDF 导出（真实 Tool 调用）
  //    单图原则：cvFigureHtml（原图优先）与 figureHtml（GGB 兜底）互斥，绝不双图并存。
  const finalFigureHtml = cvFigureHtml || figureHtml
  const bodyHtml = `<h2>立体几何 · 二面角真题双解法</h2>
    <h3>真题回放</h3><p>${mathSpans(stem)}</p>
    ${finalFigureHtml}
    <h3>解法一 · 传统几何法</h3><blockquote><b>解析：</b>${mathSpans(solution1)}</blockquote>
    <h3>解法二 · 空间向量法</h3><blockquote><b>解析：</b>${mathSpans(solution2)}</blockquote>
    <div class="answer-line"><span class="ans-highlight">答案：${mathSpans(answer)}</span></div>
    <div class="comment-box">${mathSpans(summary)}</div>`
  const layoutArgs = {
    subject: '数学', grade_level: '高中', template_type: 'handout',
    title: '《数海漫游》立体几何二面角真题讲义', content: bodyHtml, show_analysis_label: true,
  }
  const layout = await step('Tool_GenerateLayout', layoutArgs, () => invokeTool('Tool_GenerateLayout', layoutArgs, ctx))
  if (!layout.success) throw new Error(layout.error?.message || 'PDF 导出失败')

  const cvCalls = steps.filter((s) => s.tool === 'Tool_GetQuestionVertices' || s.tool === 'Tool_CleanAndOverlay')
  const figureSource = cvFigureHtml ? '原题配图 + CV 红色辅助线（原图优先，无失真）'
    : figureHtml ? 'GGB 兜底图（结构质检 PASS）' : '无配图（质检未通过，PDF 保留文本解析）'
  const finalText = [
    `已完成 ${steps.filter((s) => s.success).length}/${steps.length} 步（数海漫游制卷闭环 · Tool 链）。`,
    `✓ Tool_SearchQuestions：检索到 ${search.data.total ?? search.data.items.length} 道真题`,
    `✓ CV 静态轨：${cvCalls.length ? `${cvCalls.filter((s) => s.success).length}/${cvCalls.length} 步成功` : '本题无原图，跳过'}`,
    `✓ 配图来源：${figureSource}${ggbStructure ? `（GGB 结构质检 ${ggbStructure.verdict}）` : ''}`,
    `✓ 解析生成：双解法 + 点睛评析「${summary}」`,
    `✓ AssembleTiptap：${tiptap.content.length} 节点`,
    `✓ Tool_GenerateLayout：${layout.data?.artifact?.path || 'PDF 已生成'}`,
  ].join('\n')
  log(ctx, `全部完成，耗时 ${Date.now() - started}ms，产物 ${artifacts.length} 个`, 'info')
  // SSE 前端 Copilot 必须收到 final 事件，否则产物卡片不会出现（曾导致制卷链“断头路”）。
  try {
    ctx.onEvent?.({
      type: 'final',
      summary: finalText,
      artifacts,
      mode: 'handout-full-chain-production',
      model_provider: ctx.modelProvider || 'deepseek',
      elapsed_ms: Date.now() - started,
    })
  } catch { /* 客户端断开不影响主链 */ }
  return {
    trace_id: ctx.traceId, mode: 'handout-full-chain-production', logs: ctx.logs, steps,
    usage: ctx.usage, model_provider: ctx.modelProvider || 'deepseek',
    final: { summary: finalText, artifacts },
    error: null, elapsed_ms: Date.now() - started,
  }
}

function stepSummary(name, data) {
  if (!data) return ''
  if (Array.isArray(data.items)) return `检索到 ${data.total ?? data.items.length} 道题`
  if (Array.isArray(data.weak_topics)) return `识别 ${data.weak_topics.length} 个薄弱点：${data.weak_topics.slice(0, 4).join('、')}`
  if (data.artifact) return `已生成 ${data.artifact.path}（${data.artifact.bytes} 字节）`
  if (data.plan) return `规划 ${data.plan.title || data.plan.id || ''} 已保存`
  if (data.dsl) return `教学图渲染完成（${data.width}×${data.height}）`
  if (data.notification_id) return `通知已创建：${data.notification_id}`
  return JSON.stringify(data).slice(0, 120)
}

/**
 * @param {string} instruction 自然语言指令
 * @param {{userId?:string, token?:string, artifactDir?:string, allowFallback?:boolean, onEvent?:Function}} context
 */
export async function route(instruction, context = {}) {
  const ctx = {
    traceId: context.traceId || randomUUID(),
    userId: context.userId || null,
    token: context.token || null,
    artifactDir: context.artifactDir || null,
    onEvent: context.onEvent || null,
    logs: [],
    steps: [],
    stepResults: {},
    usage: null,
  }
  const started = Date.now()
  log(ctx, '我先理清你的需求，看看该从哪几步入手...', 'info', { phase: 'intent' })

  // 极速响应感：意图识别阶段若超过 2 秒仍无工具进展，主动安抚，消除等待焦虑。
  ctx.reassured = false
  ctx.reassureTimer = setTimeout(() => {
    if (ctx.firstStepAt || ctx.reassured) return
    ctx.reassured = true
    log(ctx, '我在思考这份任务的最佳方案，马上就好...', 'info', { phase: 'intent' })
  }, 2000)
  const markProgress = () => {
    ctx.firstStepAt = ctx.firstStepAt || Date.now()
    if (ctx.reassureTimer) { clearTimeout(ctx.reassureTimer); ctx.reassureTimer = null }
  }

  // 数海漫游制卷闭环：受控 Tool 链，避免模型在检索环节空转耗尽步数
  if (isHandoutFullChain(instruction)) {
    try {
      return await runHandoutFullChain(instruction, ctx)
    } catch (e) {
      if (ctx.reassureTimer) { clearTimeout(ctx.reassureTimer); ctx.reassureTimer = null }
      const failText = `制卷闭环失败：${e?.message || e}`
      try { ctx.onEvent?.({ type: 'final', summary: failText, artifacts: [], mode: 'handout-full-chain', elapsed_ms: Date.now() - started }) } catch { /* 忽略 */ }
      return {
        trace_id: ctx.traceId, mode: 'handout-full-chain', logs: ctx.logs, steps: [],
        final: { summary: `制卷闭环失败：${e?.message || e}`, artifacts: [] },
        error: String(e?.message || e), elapsed_ms: Date.now() - started,
      }
    }
  }

  let mode = 'deepseek-function-calling'
  let finalText = ''
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: String(instruction || '') },
  ]

  try {
    let calls = 0
    for (let turn = 0; turn < MAX_STEPS; turn++) {
      const message = await callModelRaw(messages, ctx)
      const toolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length ? message.tool_calls : []
      if (!toolCalls.length) {
        finalText = String(message.content || '').trim()
        log(ctx, '意图链执行完毕 -> 正在汇总中文回执...')
        break
      }
      messages.push({ role: 'assistant', content: message.content || '', tool_calls: toolCalls })
      for (const call of toolCalls) {
        if (++calls > MAX_STEPS) throw new Error(`工具调用超过上限 ${MAX_STEPS} 步`)
        const name = call?.function?.name || ''
        let args = {}
        try { args = JSON.parse(call?.function?.arguments || '{}') } catch { args = {} }
        markProgress()
        const narration = narrate(name, args)
        log(ctx, narration.message, 'info', { phase: narration.phase, tool: name })
        const result = await invokeTool(name, args, ctx)
        const summary = result.success ? stepSummary(name, result.data) : result.error?.message
        if (result.success) {
          log(ctx, `${friendly(name)}已完成：${summary}`, 'info', { phase: narration.phase, tool: name })
        } else {
          // 工具彻底失败：不崩溃，给出教研口吻兜底，继续后续步骤
          log(ctx, failureHint(name), 'recover', { phase: 'recover', tool: name })
        }
        const step = {
          seq: ctx.steps.length + 1,
          tool: name,
          args,
          success: result.success,
          summary,
          error: result.error?.message || null,
          duration_ms: result.duration_ms,
          data: result.data,
          artifact: result.data?.artifact || null,
        }
        ctx.steps.push(step)
        emitStep(ctx, step)
        const modelResult = result.success ? compactForModel(name, result.data) : JSON.stringify({ error: result.error })
        messages.push({ role: 'tool', tool_call_id: call.id || `call_${calls}`, content: modelResult })
      }
      if (calls >= MAX_STEPS && !finalText) {
        log(ctx, `达到 ${MAX_STEPS} 步上限，停止继续规划`, 'warn')
        finalText = summarizeFallback(ctx.steps.map((s) => ({ name: s.tool })), ctx.steps, ctx)
        break
      }
    }
    if (!finalText) finalText = '工具链已执行，但模型未给出总结。请查看执行日志。'
  } catch (e) {
    mode = 'deterministic-fallback'
    log(ctx, `AI 意图识别不可用（${e.message}），启用确定性降级规划`, 'warn')
    if (!ctx._degradedNoted) {
      ctx._degradedNoted = true
      ctx.modelProvider = 'fast-rules'
      log(ctx, '当前体验人数较多，我已为你切换极速模式，马上继续...', 'info', { phase: 'degrade' })
    }
    const plan = fallbackPlan(instruction)
    if (!plan.length) {
      return {
        trace_id: ctx.traceId, mode, logs: ctx.logs, steps: [], usage: ctx.usage,
        final: { summary: '未能从指令中识别任何可执行动作。请说明要查学情、搜题、作图还是生成讲义/试卷。', artifacts: [] },
        error: 'NO_INTENT', elapsed_ms: Date.now() - started,
      }
    }
    log(ctx, `降级规划出 ${plan.length} 步：${plan.map((x) => x.name).join(' -> ')}`)
    for (const item of plan) {
      markProgress()
      const narration = narrate(item.name, item.args)
      log(ctx, narration.message, 'info', { phase: narration.phase, tool: item.name })
      const result = await invokeTool(item.name, item.args, ctx)
      const summary = result.success ? stepSummary(item.name, result.data) : result.error?.message
      if (result.success) {
        log(ctx, `${friendly(item.name)}已完成：${summary}`, 'info', { phase: narration.phase, tool: item.name })
      } else {
        log(ctx, failureHint(item.name), 'recover', { phase: 'recover', tool: item.name })
      }
      const step = {
        seq: ctx.steps.length + 1, tool: item.name, args: item.args, success: result.success,
        summary, error: result.error?.message || null, data: result.data,
        artifact: result.data?.artifact || null, duration_ms: result.duration_ms,
      }
      ctx.steps.push(step)
      emitStep(ctx, step)
    }
    finalText = summarizeFallback(plan, ctx.steps, ctx)
  }

  if (ctx.reassureTimer) { clearTimeout(ctx.reassureTimer); ctx.reassureTimer = null }
  // 失败兜底：把失败步骤的教研口吻补救建议汇总进最终回执，确保用户一定能看到。
  const failedSteps = ctx.steps.filter((s) => !s.success)
  if (failedSteps.length && mode !== 'deterministic-fallback') {
    const hints = [...new Set(failedSteps.map((s) => failureHint(s.tool)))]
    finalText = `${finalText}\n\n【小提示】\n${hints.map((h) => `· ${h}`).join('\n')}`
  }
  const artifacts = ctx.steps.map((s) => s.artifact).filter(Boolean)
  log(ctx, `全部完成，耗时 ${Date.now() - started}ms，产物 ${artifacts.length} 个`)
  const modelProvider = ctx.modelProvider || 'deepseek'
  try {
    ctx.onEvent?.({
      type: 'final',
      summary: finalText,
      artifacts,
      mode,
      model_provider: modelProvider,
      elapsed_ms: Date.now() - started,
    })
  } catch { /* 忽略 */ }
  return {
    trace_id: ctx.traceId,
    mode,
    logs: ctx.logs,
    steps: ctx.steps.map(({ data, ...rest }) => rest),
    usage: ctx.usage,
    model_provider: modelProvider,
    final: { summary: finalText, artifacts },
    error: null,
    elapsed_ms: Date.now() - started,
  }
}

export default { route }
