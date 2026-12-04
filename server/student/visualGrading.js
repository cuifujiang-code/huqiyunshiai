/**
 * 解答题 AI 视觉批改
 *
 * 背景：手写数学解答的 OCR 质量有限（公式识别错、推导链断裂），
 * 因此解答题不再走「OCR 文本 → 文本比对」，改为直接用多模态模型
 * 看学生手写原图，结合标准答案/参考解答判定得分与错因。
 *
 * 两阶段：
 *   ① 版面扫描（每图 1 次）：识别该页包含哪些题号
 *   ② 逐批批改（每批 ≤3 题）：给题干+标准答案+手写图，输出得分与错因
 *
 * 客观题仍走原有的精确匹配（answerResolver），不受本模块影响。
 */
import { callDoubaoVisionMultiAI } from '../doubaoClient.js'
import { ERROR_TYPES, ERROR_TYPE_NAMES, SUBJECTIVE_STEPS } from './errorTaxonomy.js'

/**
 * 视觉调用入口（可注入，便于单测与离线验证）
 * 生产环境不注入时走真实豆包接口。
 */
let visionCaller = callDoubaoVisionMultiAI
export function __setVisionCaller(fn) {
  visionCaller = typeof fn === 'function' ? fn : callDoubaoVisionMultiAI
}

/** 每批最多处理几道解答题 —— 太多会稀释模型注意力，导致漏判 */
const BATCH_SIZE = 3
/** 每张图最多扫描几道题的版面 */
const MAX_SCAN_QNOS = 40

const LAYOUT_SYSTEM = `你是高中数学试卷版面识别助手。请看图并找出这张答题卷上**学生作答了哪些题号**。

判断依据：题号通常出现在解答区域的起始位置（形如「15.」「15．」「(15)」「15、」），
可能带下划线、方框、括号等装饰。请只统计**解答区**的题号，不要统计试卷上的印刷题干。

输出严格的 JSON，格式：
{"qnos":[15,16,17]}

规则：
- 只输出 JSON，不要解释
- 找不到任何题号则输出 {"qnos":[]}
- 题号按从小到大排列`

const GRADE_SYSTEM = `你是高中数学阅卷老师，正在批改学生的手写解答卷。

你的任务：对照给出的标准答案/参考解答，判定学生每道解答题的得分与错因。

## 评分规则
- 按"踩点给分"：学生写出的有效步骤与参考解答的得分点吻合就给分，漏掉得分点就扣分。
- 过程分优先：思路正确但计算错，应给出过程分（通常给一半或按得分点占比）。
- 空白或完全跑偏：0 分。
- 给出分数不得超过该题满分。

## 错因判定（必须从下列七类中选，且只能选一个主因）
- 概念不清：概念、定理、公式用错或理解偏差（方向性错误，不是笔误）
- 审题不明：读错条件、目标、漏掉限制条件、漏掉分类讨论的一类
- 运算薄弱：思路与式子都对，但化简、代入、解方程出错
- 未见题型：卷面有作答原文证据表明无法切入（如反复涂改、写了与题意无关的式子），且题型是新定义或新情境；
  纯空白且无原文证据时禁止归此类，应标 needConfirm=true
- 计算失误：前面步骤全对，只是最后一步算错/抄错（只差一个符号、小数点、正负号）
- 看错题目：自行假设题目未给的条件、抄错数字、答非所问
- 时间不够：学生会做但没做完，或用了笨方法绕远

## 关键区分（务必遵守）
"计算失误"与"运算薄弱"的区别：
- 只有**最后一步**算错，前面步骤在参考解答中能找到 → 计算失误
- **中间步骤**就出错（化简、代入、解方程环节） → 运算薄弱
"概念不清"与"运算薄弱"的区别（最容易混淆，重点看）：
- 学生的式子**与参考解答写法一致**，只是数值算错 → 运算薄弱
- 学生把**公式/定理/基本关系式记错或用错**（如把椭圆的 b²=a²-c² 记成 b²=a²+c²、
  把双曲线当椭圆、忽略定义域、用错公式） → **概念不清**
  （哪怕他后面步骤都写对了，只要核心关系式用错，主因就是概念不清，不是运算薄弱）
"概念不清"与"计算失误"的区别：
- 若学生的式子里有"把双曲线当椭圆""忽略定义域""公式记反"这类方向性错误 → 概念不清
- 若式子与参考解答一致、只是算错 → 计算失误
"审题不明"与"看错题目"的区别：
- 目标/条件理解有偏差、漏掉限制条件、漏掉分类讨论 → 审题不明
- 把题目条件抄错、数字看错、凭空多加了条件 → 看错题目
"未见题型"与"时间不够"的区别：
- 完全空白且题型是**新定义/新情境**（学生无从下手） → 未见题型
- 会做但没做完 / 用了笨方法绕远 / 明显时间紧张 → 时间不够

## 归因要选根因，不要选表象（最重要的一条）
学生往往在一个错误之后连锁出错，要判断哪个是**根因**：
- 同一题既有"公式/定理/基本关系式记错"又有"后面没写完、时间紧"
  → 归 **概念不清**（根因是知识错误，没写完只是它的后果）
- 同一题既有"读错条件/看错目标"又有"后面算错"
  → 归 **审题不明**（根因是读题，后续错误是连锁反应）
- 同一题既有"完全没思路"又有"只写了一部分"
  → 归 **未见题型**（根因是不会，不是没时间）
- 只有当学生的解题步骤**与参考解答一致且正确**，纯粹是中途停下/没写完，
  才归 **时间不够**
判断口诀：先问"如果把这一步修正，学生后面能不能顺着做下去？"
能 → 是根因（概念/审题/未见题型）；不能、纯粹是没时间 → 时间不够

## 解答题三步分析法（每题都要给出）
1. 审题是否有误：学生是否读错条件或目标？或明确"审题无误"
2. 思路是否清晰：是否清楚求解目标、已知条件的功能、已知对目标的作用？指出"已知—目标"的衔接断点，或明确"思路正确"
3. 中间卡点：精确定位到断点所在的式子，说明缺的是"向下处理能力"还是"目标意识"

## 数据权威铁律（违反任一条即判为生成失败）
1. 标准答案与参考解答（评分细则）是绝对权威：逐字照抄，禁止自行推导、验算或"纠正"公式符号
   （尤其禁止把期望 E 与方差 D 混淆、把轨迹方程写反）。只能按细则列出的得分点踩点给分，不得发明得分点。
2. 你只给每题分数与错因，禁止计算总分、得分率、排名——这些由后端代码强制计算。
3. 每一个扣分点/断点都必须引用学生卷面原文（studentWork 里摘出学生实际写的式子），
   严禁使用"完全空白""只写了一点""没写""未作答"等模糊词汇。

## 多选题评分规则（若批改多选）
- 全部选对得满分；部分选对（无错选、有漏选）按评分细则给部分分；有错选得 0 分。绝不凭印象给分。

## 客观题手写公式的容错（2026-11-26 新增，重要）
学生在客观题（选择/填空）位置可能没有涂卡写 ABCD，而是**手写了一个数学表达式**
（如 $\\frac{\\sqrt{3}}{4}$、√3/4、0.433）。遇到这种情况：
1. **先做等值匹配**：把学生手写的公式与【标准答案】以及【各选项的值】逐一比对，
   判断数学上是否等值（分数可约分、根式可不同写法、小数与分数互转都算等值，如 2/4 与 1/2、√3/4 与 $\\frac{\\sqrt{3}}{4}$）。
2. **等值命中**：若与标准答案等值 → 按正确给分；若与某个选项等值 → 视为选了该选项，
   再按该客观题的评分规则判分。在 comment 里写明「学生手写公式，经等值判定与答案X一致」。
3. **无法匹配**：绝不能直接打 0 分，也不要简单标「待确认」。必须：
   - studentWork 原文照抄学生手写的公式；
   - score 记 0，correct=false；
   - comment 写明「学生手写了公式，未涂卡，人工复核可能给分」；
   - 设 needConfirm=true，confirmReason 填「学生手写公式未涂卡，需人工复核等值性」。
4. 禁止把此类作答归为「空白」或「未见题型」——卷面明明写了公式，那是有作答证据的。

## 输出格式（严格 JSON，不要 markdown 代码块）
{"results":[
  {
    "no": 15,
    "score": 10,
    "maxScore": 13,
    "studentWork": "从卷面摘出的学生真实作答原文（不超过80字，必须含学生写的式子，如'学生写了 y²=x²−a²'）",
    "correctParts": ["踩到的得分点1","得分点2"],
    "missingParts": ["缺失的得分点（每个都要对应 studentWork 里的证据）"],
    "errorType": "运算薄弱",
    "errorNode": "断点定位：学生在哪个式子/哪一步卡住，必须引用 studentWork 原文片段（或为'无明显卡点'）",
    "steps": {
      "step1": "审题是否有误的判定",
      "step2": "思路是否清晰的判定",
      "step3": "中间卡点的判定（必须引用学生原文式子）"
    },
    "comment": "给学生的针对性评语（不超过60字）",
    "needConfirm": false,
    "confirmReason": ""
  }
]}
- needConfirm：仅当卷面无作答证据、或手写公式无法等值匹配且需人工复核时设 true；其余为 false。
- confirmReason：needConfirm=true 时必填，写明需确认的原因（如「学生手写公式未涂卡，需人工复核等值性」）。

注意：
- results 的数量必须与给你的题目数一致，no 必须对应
- errorType 必须是上述七类之一
- 若卷面确实无该题作答内容：studentWork 填"卷面未识别到作答（无原文证据）"、score=0，
  并设 needConfirm=true，禁止强行编造"未见题型/时间不够"等归因——没有证据就不归因。`

/** 解析模型返回的 JSON（容忍 markdown 包裹与前后缀） */
export function parseVisionJson(raw) {
  if (!raw) return null
  let s = String(raw).trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start >= 0 && end > start) s = s.slice(start, end + 1)
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

/** 判断视觉模型是否可用（避免批量任务中途才发现没配 key） */
export function isVisionGradingAvailable() {
  return Boolean(
    process.env.DOUBAO_API_KEY?.trim() &&
      (process.env.DOUBAO_VISION_MODEL?.trim() || process.env.DOUBAO_VISION_ENDPOINT?.trim()),
  )
}

/**
 * 把一张图片里的题号扫出来
 *
 * ⚠️ 这是一次独立的视觉调用（每张图一次）。现在优先走
 *    「OCR 文本推断题号」——OCR 阶段的输出本来就有「第N题」结构，
 *    再单独调一次模型扫版面纯属重复消耗（每张图多一次调用 + 一张图的 token）。
 *    只有 OCR 文本里推不出题号时才回退到这里。
 */
async function scanLayout(images) {
  try {
    const raw = await visionCaller(
      LAYOUT_SYSTEM,
      `请识别这张答题卷上学生作答的题号（最多 ${MAX_SCAN_QNOS} 个）。`,
      images,
      { label: 'Doubao-Vision-Layout', timeoutMs: 120000, temperature: 0.1, maxTokens: 1500 },
    )
    const parsed = parseVisionJson(raw)
    const qnos = Array.isArray(parsed?.qnos)
      ? parsed.qnos.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
      : []
    return [...new Set(qnos)].sort((a, b) => a - b)
  } catch (err) {
    console.warn('[VisualGrading] 版面扫描失败', err?.message || err)
    return []
  }
}

/**
 * 从 OCR 文本里推断题号（省掉版面扫描那次视觉调用）
 *
 * 复用 parseStudentAnswers 的「第N题」识别能力，但只取题号。
 */
function inferQnosFromOcrText(text) {
  const nums = new Set()
  const s = String(text || '')
  // ① 「第12题」「第 12 题」
  for (const m of s.matchAll(/第\s*([0-9]{1,3})\s*题/g)) {
    const n = Number(m[1])
    if (n > 0) nums.add(n)
  }
  // ② 行首题号：「12.」「12、」「12）」
  for (const m of s.matchAll(/(?:^|\n)\s*([0-9]{1,3})\s*[.．、)）]/g)) {
    const n = Number(m[1])
    if (n > 0) nums.add(n)
  }
  return [...nums].sort((a, b) => a - b)
}

/** 把客观题号补进答题卷题号集合（答题卡上的选择答案不算解答题） */
function mergeQnos(scanned, fallback) {
  const set = new Set(scanned)
  for (const n of fallback) set.add(n)
  return [...set].sort((a, b) => a - b)
}

/**
 * 对解答题做 AI 视觉批改
 *
 * @param {object} p
 * @param {Array} p.subjectiveQuestions 解答题列表
 *   [{ no, qtype, score, stem, options, answer, referenceSolution, knowledgePoint, topic, difficulty }]
 * @param {Array<{base64:string, mimeType?:string, name?:string}>} p.answerSheetImages 答题卷图片
 * @param {Array<number>} p.detectedQnos OCR/答题卡已识别的题号（用于兜底）
 * @param {Function} p.onProgress 进度回调
 * @returns {Promise<Map<number, object>>} 题号 → 批改结果
 */
export async function gradeSubjectiveWithVision({
  subjectiveQuestions = [],
  answerSheetImages = [],
  detectedQnos = [],
  ocrParts = null,
  onProgress,
  maxImagesPerCall = 3,
} = {}) {
  const results = new Map()
  if (!subjectiveQuestions.length) return results
  if (!answerSheetImages.length) return results
  if (!isVisionGradingAvailable()) {
    console.warn('[VisualGrading] 豆包视觉未配置，跳过解答题视觉批改')
    return results
  }

  const questions = [...subjectiveQuestions].sort((a, b) => a.no - b.no)
  const qnoSet = new Set(questions.map((q) => q.no))

  // ── 阶段一：确定每张图上有哪些题号 ──
  // 优先用 OCR 阶段的逐页文本推断（零额外调用）；
  // 只有推断不出来的图才单独调模型扫版面。
  onProgress?.({ stage: 'layout', total: answerSheetImages.length, current: 0 })
  const perImageQnos = []
  let layoutCalls = 0

  for (let i = 0; i < answerSheetImages.length; i++) {
    let found = []
    const part = Array.isArray(ocrParts) ? ocrParts.find((p) => p.index === i + 1) : null
    if (part?.text) {
      found = inferQnosFromOcrText(part.text)
    }
    if (!found.length) {
      // OCR 没推出来 → 才调模型扫版面
      found = await scanLayout([answerSheetImages[i]])
      layoutCalls += 1
    }
    perImageQnos.push(found)
    onProgress?.({ stage: 'layout', total: answerSheetImages.length, current: i + 1 })
  }
  if (layoutCalls) {
    console.log(`[VisualGrading] 版面扫描额外调用 ${layoutCalls} 次（OCR 文本未覆盖的图）`)
  }

  // ── 阶段二：把题分配到图片 ──
  // 规则：一张图上的题号 = 该图扫出的题号 ∩ 待批改题号；
  //      扫不出题号的图 → 用剩余未分配题号兜底（避免完全漏批）
  const assignments = []
  const assigned = new Set()
  for (let i = 0; i < answerSheetImages.length; i++) {
    const hits = perImageQnos[i].filter((n) => qnoSet.has(n) && !assigned.has(n))
    hits.forEach((n) => assigned.add(n))
    assignments.push({ imageIndex: i, qnos: hits })
  }

  const unassigned = questions.filter((q) => !assigned.has(q.no)).map((q) => q.no)
  if (unassigned.length) {
    // 优先放到第一张没分配到题的图；再没有就放第一张
    let target = assignments.find((a) => a.qnos.length === 0)
    if (!target) {
      target = assignments[0]
    }
    target.qnos.push(...unassigned)
    target.qnos.sort((a, b) => a - b)
  }

  // ── 阶段三：逐批批改 ──
  const byNo = new Map(questions.map((q) => [q.no, q]))
  let done = 0
  const totalBatches = assignments.reduce((s, a) => s + Math.ceil(a.qnos.length / BATCH_SIZE), 0)
  let batchIndex = 0

  for (const assign of assignments) {
    if (!assign.qnos.length) continue
    const image = answerSheetImages[assign.imageIndex]
    for (let i = 0; i < assign.qnos.length; i += BATCH_SIZE) {
      const batchNos = assign.qnos.slice(i, i + BATCH_SIZE)
      const batch = batchNos.map((n) => byNo.get(n)).filter(Boolean)
      if (!batch.length) continue

      batchIndex += 1
      onProgress?.({
        stage: 'grading',
        total: totalBatches,
        current: batchIndex,
        qnos: batchNos,
      })

      const prompt = buildBatchPrompt(batch)
      try {
        const raw = await visionCaller(
          GRADE_SYSTEM,
          prompt,
          [{ ...image, label: image.name || `答题卷第${assign.imageIndex + 1}张` }],
          {
            label: `Doubao-Vision-Grade-${batchNos.join(',')}`,
            timeoutMs: 180000,
            temperature: 0.15,
            // 每题约 500 tokens 足够（studentWork + steps + comment），
            // 固定 6000 在多批时白烧配额。
            maxTokens: Math.min(6000, Math.max(1200, batch.length * 600)),
          },
        )
        const parsed = parseVisionJson(raw)
        const list = Array.isArray(parsed?.results) ? parsed.results : []
        for (const item of list) {
          const no = Number(item?.no)
          if (!Number.isFinite(no) || !qnoSet.has(no)) continue
          if (results.has(no)) continue
          results.set(no, normalizeGrade(item, byNo.get(no)))
        }
      } catch (err) {
        console.warn(`[VisualGrading] 第 ${batchNos.join(',')} 题视觉批改失败`, err?.message || err)
      }
      done += batch.length
    }
  }

  onProgress?.({ stage: 'done', total: totalBatches, current: totalBatches, graded: done })
  return results
}

/** 组装单批 prompt */
function buildBatchPrompt(batch) {
  const blocks = batch.map((q) => {
    const opts = (q.options || []).length ? `\n选项：${q.options.join('  ')}` : ''
    const ref = q.referenceSolution
      ? `\n参考解答（评分点来源）：\n${String(q.referenceSolution).slice(0, 1500)}`
      : ''
    const ans = q.answer ? `\n标准答案：${q.answer}` : ''
    return [
      `【第${q.no}题】满分 ${q.score} 分${opts}`,
      `题目：${String(q.stem || '').slice(0, 900)}`,
      ans,
      ref,
      q.knowledgePoint ? `所涉知识点：${q.knowledgePoint}` : '',
      q.topic ? `所属专题：${q.topic}` : '',
      q.difficulty ? `难度层次：${q.difficulty}` : '',
      `请在图片中定位第${q.no}题学生的解答区域并批改。`,
    ]
      .filter(Boolean)
      .join('\n')
  })

  return `请批改以下 ${batch.length} 道解答题：\n\n${blocks.join('\n\n---\n\n')}\n\n请按规定的 JSON 格式输出这 ${batch.length} 道题的批改结果。`
}

/** 归一化模型输出，兜住非法值 */
function normalizeGrade(item, question) {
  const maxScore = Number(item?.maxScore) || Number(question?.score) || 0
  let score = Number(item?.score)
  if (!Number.isFinite(score)) score = 0
  if (score < 0) score = 0
  if (maxScore > 0 && score > maxScore) score = maxScore

  let errorType = String(item?.errorType || '').trim()
  if (!ERROR_TYPE_NAMES.includes(errorType)) {
    // 尝试按编码匹配
    const code = String(item?.errorType || '').trim().toUpperCase()
    const hit = ERROR_TYPES.find((t) => t.code === code)
    errorType = hit ? hit.name : ''
  }

  const steps = item?.steps || {}
  return {
    no: Number(item?.no),
    score,
    maxScore,
    scored: true,
    scoredBy: 'vision',
    studentWork: String(item?.studentWork || '').slice(0, 300),
    correctParts: toArray(item?.correctParts).slice(0, 10),
    missingParts: toArray(item?.missingParts).slice(0, 10),
    errorType,
    errorNode: String(item?.errorNode || '').slice(0, 300),
    steps: {
      step1: String(steps?.step1 || '').slice(0, 300),
      step2: String(steps?.step2 || '').slice(0, 300),
      step3: String(steps?.step3 || '').slice(0, 300),
    },
    comment: String(item?.comment || '').slice(0, 200),
    // 保留三步分析法的检查项，供前端展示
    methodSteps: SUBJECTIVE_STEPS.map((s) => ({
      step: s.step,
      name: s.name,
      result: String(steps?.[`step${s.step}`] || '').slice(0, 300),
    })),
  }
}

function toArray(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  if (v == null) return []
  return String(v)
    .split(/[；;、,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

export { BATCH_SIZE }
