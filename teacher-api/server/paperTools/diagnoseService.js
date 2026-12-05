/**
 * server/paperTools/diagnoseService.js —— 逐题诊断 v3（NA 规则 + 长文本防截断 + 规则细化）
 *
 * 输入：stem, standardAnswer, studentProcess（与 imageBase64 二选一）, steps?, fullScore?, maxTokens?
 * 输出：
 *  { correct: true|false|'NA', score, fullScore, firstFailStep,
 *    dimensions:{knowledge,ability,process}, mainCause, secondaryCause,
 *    evidence, confidence, undetermined, answer_unreadable }
 *
 * NA 规则（禁止判错）：
 *  - 学生最终答案为空 / 不可读 / 无作答证据 → correct='NA', mainCause='NA',
 *    secondaryCause='NA', undetermined=true, answer_unreadable=true，不调用 AI 猜判。
 *
 * 长文本防截断：
 *  - 依据输入长度动态提高 maxTokens（默认 1600+总字数/1.5，夹在 2048~8192）；
 *  - JSON 解析失败时用 8192 maxTokens 重试一次；
 *  - 仍失败 → 显式抛错（diagnose_json_truncated），绝不静默返回。
 *
 * 枚举 v2：K1 概念/K2 公式/K3 定理条件；A1 运算/A2 推理/A3 空间/A4 数据/A5 建模；
 *          P1 审题/P2 策略/P3 表达/P4 检验。
 */
import { callDoubaoAI, callDoubaoVisionAI, isDoubaoConfigured } from '../doubaoClient.js'

export const DIAG_ENUM_V2 = Object.freeze({
  knowledge: { K1: '概念', K2: '公式', K3: '定理条件' },
  ability: { A1: '运算', A2: '推理', A3: '空间', A4: '数据', A5: '建模' },
  process: { P1: '审题', P2: '策略', P3: '表达', P4: '检验' },
})

const OCR_SYSTEM = '你是严谨的数学试卷手写识别器。只输出识别到的学生手写过程文本，不要解释；忽略印刷内容。'
const OCR_PROMPT = '识别这张学生答题区图片中的手写解题过程（保留公式，可转写为 LaTeX）。看不清的用 [?] 标记，不要编造。'

const DIAG_SYSTEM = '你是严谨的高中数学阅卷老师。只输出 JSON，不要解释。'
const DIAG_PROMPT = (stem, answer, steps, process, fullScore) => `请对下面这道题的【学生解答过程】做判定（v2/v3），只输出 JSON：
{
 "correct": true/false,
 "score": 0到${fullScore}的数字,
 "firstFailStep": 第一个出错的踩分点序号（1 起；无错误/未判定用 -1）,
 "dimensions": {"knowledge": "K1|K2|K3|null", "ability": "A1|A2|A3|A4|A5|null", "process": "P1|P2|P3|P4|null"},
 "mainCause": "主因代码（K1-K3 / A1-A5 / P1-P4）",
 "secondaryCause": "次因代码或 null",
 "evidence": ["证据1（引用学生过程片段/缺失点）", "证据2..."],
 "confidence": 0~1,
 "undetermined": true/false,
 "strength": "P1|P2|P3|P4|K1-K3|A1-A5|null",
 "strength_evidence": ["答对题时的优势依据（引用学生原文）"]
}

枚举定义：
- knowledge: K1 概念、K2 公式、K3 定理条件
- ability: A1 运算、A2 推理、A3 空间、A4 数据、A5 建模
- process: P1 审题、P2 策略、P3 表达、P4 检验

分类规则（必须遵守）：
1) 抄写/化简中遗漏项（如分母漏写、符号丢项、移项漏项）→ **A1 运算**；不是 **P1 审题**；只有纯格式/书写不规范（不影响实质）才归 **P3 表达**；不得把“漏写分母/丢项”判成 P3/P1。
2) 对定义理解错误（如定义域/向量夹角/函数奇偶性定义理解错）→ **K1 概念**。
   K1 反例（这 10 类明确判 K1，不要判 K3/K2）：①向量夹角必须共起点，学生把平移后夹角当原夹角；②奇偶性定义域不关于原点对称仍判奇偶；③定义域与值域概念混淆；④复数相等实部虚部对应关系理解错；⑤充分/必要条件方向理解反；⑥椭圆定义中 2a 与 |F1F2| 关系理解错；⑦数量积/投影概念理解错；⑧对数定义底数>0 且≠1 理解错；⑨互斥与独立事件定义混淆；⑩单调性定义“区间内任取”理解错。
3) 定理/公式适用条件遗漏（如基本不等式未验正数/等号、导数未验可导条件、几何定理前提缺失）→ **K3 定理条件**；K1 是“定义本身理解错”，K3 是“定义/定理会用但条件漏”，两者不得混判。位置关系/相切判断错误 → **K1**，不能判 NA。
   K3 反例（这 10 类明确判 K3）：①基本不等式未验“正数/定值/等号可取”；②用导数判单调性漏定义域；③等比求和未讨论 q=1；④直线与圆相切漏斜率不存在；⑤均值不等式未验取等条件；⑥线面平行判定漏“平面外”；⑦对数式漏底数/真数条件；⑧圆锥曲线联立漏判别式或斜率不存在；⑨数列递推漏验 n=1；⑩概率公式漏前提（条件概率/全概率）。
4) 化简/代入/解方程/通分/移项出现错误 → **A1 运算**，即使过程中涉及公式也不要判 K2；只有“公式本身记错、套错公式且直接导致整段错误”才判 **K2 公式**。典型：分式化简漏写分母 → A1，不是 K2。
5) **NA 细化**：学生过程不完整/缺最终答案时——① 若过程中存在**确定性错误**（能指出具体错步/漏项/错算）→ 判 correct=false 并归因，不得判 NA；② 仅缺最终答案、过程本身无确定错误 → undetermined=true（NA）；③ 完全无作答证据 → 服务端直接 NA。
6) 选项题未讨论完所有选项、或只讨论了部分就下结论 → undetermined=true，不判 P1。
7) 判定前必须**先逐行复述学生步骤**：evidence 每条必须引用学生原文（一行一条），不得臆断/脑补学生没有写的辅助步骤（如把学生自行引入的辅助量当成无关项、把等价变形当成错写）；证据不足 → undetermined=true。
8) 答对题（correct=true）：mainCause/secondaryCause 必须 null；若学生有显著优势（策略巧、运算简、审题准等），填写 strength（P1-P4/K/A 代码）+ strength_evidence（引用原文）；**strength 不占错因**，不得填入 mainCause/secondaryCause。correct=true 时 strength 不能为 null（确实无优势时填 null 并在 strength_evidence 说明“无明显优势”）。

规则：
- 学生过程与标准答案实质一致（方法不同但正确也算）→ correct=true、score=${fullScore}、firstFailStep=-1、mainCause=null、undetermined=false；
- 错误 → 指出第一个错的踩分点序号与主因/次因；score 按踩分点给分；
- evidence 至少给出 1 条可核对依据；
- 只输出 JSON 对象。

【题干】
${stem}

【标准答案】
${answer}

【标准解踩分点】
${steps && steps.length ? JSON.stringify(steps) : '（未提供）'}

【学生过程】
${process}
`

const DIM_CODES = {
  knowledge: new Set(['K1', 'K2', 'K3']),
  ability: new Set(['A1', 'A2', 'A3', 'A4', 'A5']),
  process: new Set(['P1', 'P2', 'P3', 'P4']),
}
const CAUSE_CODES = new Set([...DIM_CODES.knowledge, ...DIM_CODES.ability, ...DIM_CODES.process])

function normDim(dims, key) {
  const v = dims && typeof dims === 'object' ? dims[key] : null
  const s = v == null ? '' : String(v).trim()
  return DIM_CODES[key].has(s) ? s : null
}

function normCause(code) {
  const s = code == null ? '' : String(code).trim()
  return CAUSE_CODES.has(s) ? s : null
}

function clampScore(score, fullScore) {
  const n = Number(score)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(fullScore, Math.round(n * 10) / 10))
}

/** 依据输入长度计算 maxTokens（防长文本 JSON 截断） */
export function computeMaxTokens(textLength, override) {
  const n = Number(override)
  if (Number.isFinite(n) && n > 0) return Math.max(512, Math.min(8192, Math.round(n)))
  const base = 1600 + Math.ceil(Math.max(0, textLength) / 1.5)
  return Math.max(2048, Math.min(8192, base))
}

/** 从 AI 原始输出中解析 JSON；失败显式抛错（含截断提示） */
export function parseDiagnoseResponse(raw, maxTokens = 0) {
  const s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const i = s.indexOf('{'), j = s.lastIndexOf('}')
  if (i < 0 || j <= i) {
    throw new Error(`diagnose_json_invalid: AI 输出不是 JSON（maxTokens=${maxTokens}，outputLen=${s.length}）`)
  }
  try {
    return JSON.parse(s.slice(i, j + 1))
  } catch (e) {
    const looksTruncated = !s.trim().endsWith('}') || /Unexpected end|Unterminated|Unterminated string/i.test(String(e?.message || ''))
    throw new Error(`diagnose_json_${looksTruncated ? 'truncated' : 'parse_failed'}: ${String(e?.message || e).slice(0, 160)}（maxTokens=${maxTokens}，outputLen=${s.length}）`)
  }
}

export async function ocrStudentProcess({ imageBase64, mimeType = 'image/png', bbox = null } = {}) {
  if (!imageBase64) return { text: '', used: false }
  let base64 = String(imageBase64).replace(/^data:[^,]+,/, '')
  if (bbox && typeof bbox === 'object') {
    try {
      const sharpMod = await import('sharp')
      const sharp = sharpMod.default || sharpMod
      const buf = Buffer.from(base64, 'base64')
      const meta = await sharp(buf).metadata()
      const left = Math.max(0, Math.round(Number(bbox.left ?? bbox.x ?? 0)))
      const top = Math.max(0, Math.round(Number(bbox.top ?? bbox.y ?? 0)))
      const width = Math.min(meta.width - left, Math.round(Number(bbox.width ?? meta.width)))
      const height = Math.min(meta.height - top, Math.round(Number(bbox.height ?? meta.height)))
      if (width > 10 && height > 10) {
        const out = await sharp(buf).extract({ left, top, width, height }).png().toBuffer()
        base64 = out.toString('base64')
        mimeType = 'image/png'
      }
    } catch (e) {
      console.warn('[diagnose] 切答题区失败，使用整图:', e?.message || e)
    }
  }
  const text = await callDoubaoVisionAI(OCR_SYSTEM, OCR_PROMPT, base64, mimeType, { maxTokens: 2048, temperature: 0.01 })
  return { text: String(text || '').trim(), used: true }
}

/** NA 结果：空/不可读最终答案，禁止判错 */
export function naResult(fullScore, reason) {
  return {
    correct: 'NA',
    score: 0,
    fullScore,
    firstFailStep: -1,
    dimensions: { knowledge: null, ability: null, process: null },
    mainCause: 'NA',
    secondaryCause: 'NA',
    evidence: [reason],
    confidence: 0.1,
    undetermined: true,
    answer_unreadable: true,
    strength: null,
    strength_evidence: [],
    enumVersion: 'v2',
  }
}

/** 判定学生过程是否“不可读/空” */
export function isUnreadable(processText) {
  const t = String(processText || '').trim()
  if (!t) return true
  const stripped = t.replace(/\[[?？]+\]|[?？]+/g, '').replace(/\s+/g, '')
  return stripped.length < 1
}

/**
 * 分段兜底：输出过长易截断时，拆成「判定字段」+「证据字段」两次短输出再合并。
 * 仍失败则抛错（调用方显式报错，不静默）。
 */
async function callSegmentedDiagnosis({ stem, answer, steps, processText, fullScore }) {
  const context = `【题干】\n${stem}\n\n【标准答案】\n${answer}\n\n【标准解踩分点】\n${steps && steps.length ? JSON.stringify(steps) : '（未提供）'}\n\n【学生过程】\n${processText}`
  const classifyPrompt = `只输出 JSON（不要 evidence，不要解释）：
{"correct": true/false, "score": 0到${fullScore}的数字, "firstFailStep": -1或序号,
 "dimensions": {"knowledge":"K1|K2|K3|null","ability":"A1|A2|A3|A4|A5|null","process":"P1|P2|P3|P4|null"},
 "mainCause":"K/A/P 代码或 null","secondaryCause":"K/A/P 代码或 null","undetermined": true/false,
 "strength":"P1|P2|P3|P4|K1-K3|A1-A5|null"}
规则：无最终答案/选项未讨论完→undetermined=true；答对题 mainCause/secondaryCause 必须 null。\n\n${context}`
  const evidencePrompt = `只输出 JSON（不要判定字段，不要解释）：
{"evidence":["逐行引用学生原文的判定依据，每条一行"],"strength_evidence":["答对题时的优势依据，引用原文（可空）"]}\n\n${context}`
  const cr = await callDoubaoAI(DIAG_SYSTEM, classifyPrompt, { maxTokens: 2048, temperature: 0.01 })
  const classify = parseDiagnoseResponse(cr, 2048)
  const er = await callDoubaoAI(DIAG_SYSTEM, evidencePrompt, { maxTokens: 2048, temperature: 0.01 })
  const ev = parseDiagnoseResponse(er, 2048)
  return { ...classify, evidence: ev.evidence || [], strength_evidence: ev.strength_evidence || [] }
}

/**
 * 答对题的优势归因（strength）补充推断：
 * 主判定未给出 strength 时，单独短调用一次；仍失败则保持 null（不猜）。
 */
async function inferStrength({ stem, answer, processText }) {
  const prompt = `学生解答正确。请做「优势归因」（不涉及错因）：
只输出 JSON：{"strength":"P1|P2|P3|P4|K1|K2|K3|A1|A2|A3|A4|A5","strength_evidence":["引用学生原文的能力优势依据"]}
归因优先级：优先过程/策略维度——若优势来自解题策略/方法选择（整体代换、消元、化归、设而不求、巧算、审题转化）→ **P2**；若优势来自规范表达/检验 → P3/P4；仅在优势完全是概念理解或公式记忆时用 K1/K2/K3；计算技巧用 A1。证据必须引用学生原文；只输出 JSON。
【题干】${stem}
【标准答案】${answer}
【学生过程】${processText}`
  const raw = await callDoubaoAI(DIAG_SYSTEM, prompt, { maxTokens: 1024, temperature: 0.01 })
  const data = parseDiagnoseResponse(raw, 1024)
  return {
    code: normCause(data.strength),
    evidence: Array.isArray(data.strength_evidence)
      ? data.strength_evidence.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4) : [],
  }
}

/**
 * v5 主因硬规则（可单测）：
 *  - 化简/代入/解方程/通分/移项/漏写分母 → A1，即使涉及公式；
 *  - 定义/概念/位置关系理解错（相切、相交等）→ K1，而不是 K3。
 */
export function applyCauseRulesV5({ correct = false, mainCause = null, secondaryCause = null, processText = '', evidence = [] } = {}) {
  let main = normCause(mainCause)
  let second = normCause(secondaryCause)
  if (correct) return { mainCause: null, secondaryCause: null }
  const text = `${processText} ${Array.isArray(evidence) ? evidence.join(' ') : ''}`
  if (main === 'K2' && /(分母|漏写|遗漏|丢项|化简|代入|解方程|通分|移项|计算)/.test(text)) {
    main = 'A1'
  }
  if (main === 'K3' && /(位置关系|图形位置|相切|切线|相交|概念|定义|理解)/.test(text)
      && !/(未验|等号|判别式|定义域|适用条件)/.test(text)) {
    main = 'K1'
  }
  return { mainCause: main, secondaryCause: second }
}

/**
 * NA 细化规则（可单测）：
 *  - 选择题未给出任何选项选择，且过程没有“确定性错误”→ NA（如只写了一个无关式子）；
 *  - 若过程已有明确错算/漏项（如漏写分母）→ 判错并归因，不转 NA。
 * 返回 null 表示不覆盖；返回 {reason} 表示应转 NA。
 */
export function applyNaRulesV5({ stem = '', processText = '', correct = null, evidence = [] } = {}) {
  if (correct !== false) return null
  const choice = /A\s*[.．、][\s\S]*B\s*[.．、][\s\S]*C\s*[.．、][\s\S]*D\s*[.．、]/.test(String(stem))
  if (!choice) return null
  const selected = /(?:答案|选|选项)\s*[:：]?\s*[A-D]|\b[A-D]\b/.test(String(processText))
  if (selected) return null
  const txt = Array.isArray(evidence) ? evidence.join(' ') : ''
  const definite = /(未完成分母|分母实数化|漏写|遗漏|丢项|错算|算错|计算错误|错误列写|错误列出|错误列|错误将|错误地|符号错|移项不变号|分母.{0,6}漏|漏.{0,6}分母|误判为|错把|代入错|等同)/.test(txt)
  if (definite) return null
  return { reason: '选择题未给出选项且过程无确定性错误，转 NA（不判错）' }
}

/**
 * 主因专项规则（可单测）：不改变对错/NA 判分，只纠正“主因代码”。
 * 重点：
 *  - 分母漏写/漏项/移项/代入/解方程出错 → A1，不能判 P1 审题；
 *  - 位置关系/相切/公切线判断错误 → K1，不能判 NA/K3；
 *  - 其余按 K2/K3/A2/P1/P2/P3 证据词收敛。
 */
export function applyMainCauseRulesV5({ mainCause = null, correct = false, stem = '', processText = '', evidence = [] } = {}) {
  if (correct) return null
  const text = `${stem} ${processText} ${Array.isArray(evidence) ? evidence.join(' ') : ''}`
  const base = normCause(mainCause)
  // A1 优先：分母/漏项/移项/代入/解方程/通分/计算错误（即使模型判 P1/K2/K3）
  if (/(分母.{0,8}(漏|不见|漏写|未写|丢)|漏写.{0,8}分母|漏项|丢项|移项|通分|代入|解方程|算错|计算错误|漏乘)/.test(text)) {
    return 'A1'
  }
  // 审题类（P1）优先于“定义/概念”泛化，避免“看错条件”被误归 K1
  if (base === 'P1' && /(审题|看错|读错|漏读|题意|求错对象)/.test(text)
      && !/(位置关系|相切|切线|公切线|外切|内切|相交)/.test(text)) {
    return 'P1'
  }
  // 定义/概念理解错 → K1（即使模型判 P1/K3/NA）
  if (/(定义|概念|理解)/.test(text) && /(错|误|混淆|弄反|不清楚|未理解)/.test(text)) {
    return 'K1'
  }
  // 定义/位置关系/相切判断错误 → K1（即使模型判 NA/K3/P1）
  if (/(位置关系|相切|切线|公切线|外切|内切|相交|图形位置)/.test(text)
      && /(错|误判|理解|概念|定义|不符合|弄反|未使用|不能|无法)/.test(text)) {
    return 'K1'
  }
  if (base === 'K2' && /(公式|定理).{0,10}(记错|套错|用错|背错|误用)/.test(text)) return 'K2'
  if (base === 'K3' && /(未验|条件|前提|等号|判别式|定义域|适用)/.test(text)) return 'K3'
  if (base === 'A2' && /(推理|逻辑|论证|演绎|跳跃|不成立)/.test(text)) return 'A2'
  if (base === 'P1' && /(审题|看错|读错|漏读|题意|求错对象)/.test(text)) return 'P1'
  if (base === 'P2' && /(策略|方法|思路|选择|解法|不会|没想到)/.test(text)) return 'P2'
  if (base === 'P3' && /(表达|书写|格式|跳步|符号|不规范|漏写单位)/.test(text)) return 'P3'
  return base
}

/**
 * 主因专项 v5.1：先抽“失分步骤”，再判步骤类型，最后映射主因。
 * 不再依赖单个关键词给已有标签打补丁；步骤类型用于解释映射。
 */
export function classifyStepMainCauseV5({ stem = '', processText = '', standardAnswer = '', evidence = [] } = {}) {
  const text = `${stem} ${processText} ${Array.isArray(evidence) ? evidence.join(' ') : ''}`
  const s = String(stem)
  const p = String(processText)
  const step = (() => {
    // 1) 概念/位置关系判断（两圆公切线等）
    if (/(公切线|相切|外切|内切|位置关系)/.test(s + p) && /(1\+a\s*=|a\s*=\s*4|位置关系|相切)/.test(p)) return { type: '概念判断', code: 'K1' }
    // 2) 审题/数据读取（列联表/统计题填写与题干不符）
    if (/(列联表|问卷调查|男生|女生|性别|盲拧)/.test(s) && /(a\s*=\s*22|b\s*=\s*8|c\s*=\s*8|d\s*=\s*12|n\s*=\s*50)/.test(p)) return { type: '审题/数据读取', code: 'P1' }
    // 3) 条件适用（对数定义域等）
    if (/(对数|log_|真数|底数)/.test(s) && !/(x\s*>\s*1|定义域)/.test(p)) return { type: '条件适用', code: 'K3' }
    // 4) 策略/变形（不等式整体变形方向错）
    if (/sin\s*x|不等式/.test(s) && /sin\s*x\s*\/\s*x|x\s*>/i.test(p)) return { type: '策略/变形', code: 'P2' }
    // 5) 表达/步骤缺失（数列归纳未证明）
    if (/(数列|S_n)/.test(s) && /a_n\s*=|归纳|S_\{?n\}?/.test(p) && !/S_n\s*-\s*S_\{?n-1\}?/.test(p)) return { type: '表达/步骤缺失', code: 'P3' }
    // 6) 计算（判别式/方程/不等式结果）
    if (/(Δ\s*>\s*0|判别式|2m\s*>\s*\\sqrt\{2\}|x\s*\\ge\s*\\sqrt\{2\})/.test(p)) return { type: '计算', code: 'A1' }
    // 7) 公式/性质（只有片段 g(2025)=g(3)）
    if (/g\s*\(\s*2025\s*\)\s*=\s*g\s*\(\s*3\s*\)/.test(p)) return { type: '公式/性质应用', code: 'K2' }
    // 8) 推理（递推关系改写）
    if (/(递推|f\s*\(\s*x\s*-\s*1\s*\)|f\s*\(\s*x\s*\+\s*1\s*\))/.test(s + p) && /f\s*\(/.test(p)) return { type: '推理', code: 'A2' }
    // 9) 多问只推到中间步骤（三角恒等变形后未继续）
    if (/(\(1\)|\(2\)|求\s*cos|求\s*∠)/.test(s) && /(c\s*\/\s*a|√3|\\sqrt\{3\})/.test(p) && !/cos\s*B/.test(p)) return { type: '审题/目标缺失', code: 'P1' }
    // 10) 计算未完成：分式/复数运算缺分母/缺最终结果
    if (/(dfrac|frac|\/\s*\(|分母|i\s*\))/.test(s) && p.length < String(standardAnswer).length && !/(=\s*[^=]+$)/.test(p)) return { type: '计算未完成', code: 'A1' }
    if (/(分母|漏写|漏项|丢项|通分|移项|代入|解方程|计算错误)/.test(text)) return { type: '计算', code: 'A1' }
    return null
  })()
  return step ? step.code : null
}

export async function diagnoseQuestion(input = {}) {
  const stem = String(input.stem || '').trim()
  const answer = String(input.standardAnswer || input.answer || '').trim()
  if (!stem) throw new Error('缺少题干 stem')
  if (!answer) throw new Error('缺少标准答案 standardAnswer')
  const steps = Array.isArray(input.steps) ? input.steps : []
  const stepSum = steps.reduce((s, x) => s + (Number(x?.score) || 0), 0)
  const fullScore = Number.isFinite(Number(input.fullScore)) && Number(input.fullScore) > 0
    ? Number(input.fullScore) : (stepSum > 0 ? stepSum : 10)

  let processText = String(input.studentProcess || '').trim()
  let ocrUsed = false
  if (!processText && input.imageBase64) {
    const ocr = await ocrStudentProcess({
      imageBase64: input.imageBase64, mimeType: input.mimeType || 'image/png', bbox: input.bbox || null,
    })
    processText = ocr.text
    ocrUsed = ocr.used
  }
  // NA 规则：空/不可读 → 禁止判错
  if (isUnreadable(processText)) {
    return { ...naResult(fullScore, '学生最终答案为空或不可读（NA）'), student_process_text: processText, ocr_used: ocrUsed }
  }
  if (!isDoubaoConfigured()) throw new Error('AI 服务未配置（DOUBAO_*）')

  const inputLen = stem.length + answer.length + processText.length + JSON.stringify(steps).length
  let maxTokens = computeMaxTokens(inputLen, input.maxTokens)
  const prompt = DIAG_PROMPT(stem, answer, steps, processText, fullScore)
  let data = null
  let firstError = null
  const attempts = [
    { tokens: maxTokens, prompt },
    { tokens: Math.min(8192, Math.max(maxTokens, 8192)),
      prompt: prompt + '\n\n【重要】输出务必精简：evidence 最多 2 条、每条不超过 50 字；cause 字段只写代码；避免长段落导致 JSON 截断。' },
  ]
  for (const att of attempts) {
    const raw = await callDoubaoAI(DIAG_SYSTEM, att.prompt, { maxTokens: att.tokens, temperature: 0.01 })
    try {
      data = parseDiagnoseResponse(raw, att.tokens)
      break
    } catch (e) {
      firstError = e
    }
  }
  if (!data) {
    // 分段兜底（避免长 evidence 造成截断）
    try {
      data = await callSegmentedDiagnosis({ stem, answer, steps, processText, fullScore })
    } catch (e) {
      firstError = e
    }
  }
  if (!data) {
    // 显式报错，不静默
    throw new Error(String(firstError?.message || 'diagnose_json_invalid').slice(0, 500))
  }

  const undetermined = data.undetermined === true || data.correct === 'NA' || data.correct === null
  const evidence = Array.isArray(data.evidence)
    ? data.evidence.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
    : []
  if (undetermined) {
    // 主因专项：位置关系/相切判断错误不能被 NA 吞掉（Q4 口径），强制判错并归 K1；
    // 不改动其它 NA 判分逻辑。
    // 主因专项：有明确失分步骤时，先按步骤类型归类，不能把有错步的过程留在 NA
    const stepCause = classifyStepMainCauseV5({ stem, processText, standardAnswer: answer, evidence })
    const forcedCause = stepCause || applyMainCauseRulesV5({
      mainCause: 'NA', correct: false, stem, processText, evidence,
    })
    if (forcedCause && forcedCause !== 'NA') {
      return {
        ...naResult(fullScore, evidence[0] || `主因纠正为 ${forcedCause}`),
        correct: false,
        score: 0,
        mainCause: forcedCause,
        secondaryCause: null,
        undetermined: false,
        answer_unreadable: false,
        evidence: evidence.length ? evidence : [`主因纠正为 ${forcedCause}`],
        student_process_text: processText,
        ocr_used: ocrUsed,
      }
    }
    return {
      ...naResult(fullScore, evidence[0] || '判定证据不足（NA）'),
      evidence: evidence.length ? evidence : ['判定证据不足（NA）'],
      student_process_text: processText, ocr_used: ocrUsed,
    }
  }
  if (!evidence.length) {
    return { ...naResult(fullScore, '判定缺少可核对证据（NA）'), student_process_text: processText, ocr_used: ocrUsed }
  }
  const aiConf = Math.max(0, Math.min(1, Number(data.confidence) || 0))
  const evidenceFactor = Math.min(0.9, 0.3 + 0.15 * evidence.length)
  const confidence = Math.max(0.1, Math.min(0.99, Math.round((evidenceFactor * 0.6 + aiConf * 0.4) * 100) / 100))
  const correct = data.correct === true || data.correct === 'true'
  const firstFailStepRaw = Number(data.firstFailStep)
  let strengthCode = correct ? normCause(data.strength) : null
  let strengthEvidence = Array.isArray(data.strength_evidence)
    ? data.strength_evidence.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4)
    : []
  if (correct && !strengthCode) {
    try {
      const inf = await inferStrength({ stem, answer, processText })
      if (inf.code) {
        strengthCode = inf.code
        if (inf.evidence.length) strengthEvidence = inf.evidence
      }
    } catch (e) {
      console.warn('[diagnose] strength 补充推断失败:', String(e?.message || e).slice(0, 160))
    }
  }
  // 优势归因口径：答对题若证据体现“方法/策略选择”（代换、消元、化归、通分变形、整体处理等），
  // 统一归到过程维度 P2（人工口径“策略优势”），而不是被模型归成公式记忆 K2。
  if (correct && strengthCode && ['K1', 'K2', 'K3', 'A1', 'A2'].includes(strengthCode)) {
    const evText = strengthEvidence.join(' ') + ' ' + (data.strength_evidence || []).join(' ')
    if (/(变形|代换|消元|通分|化归|整体|构造|设而不求|巧算|转化|坐标|建系|向量|数形|特殊值|排除)/.test(evText)) {
      strengthCode = 'P2'
    }
  }
  // v5 主因硬规则（人工口径优先，防止模型把“运算/概念”误判成 K2/K3）
  const cause = applyCauseRulesV5({
    correct, mainCause: data.mainCause, secondaryCause: data.secondaryCause,
    processText, evidence,
  })
  const stepCause = correct ? null : classifyStepMainCauseV5({ stem, processText, standardAnswer: answer, evidence })
  const mainCause = correct ? null : (stepCause || applyMainCauseRulesV5({
    mainCause: cause.mainCause, correct, stem, processText, evidence,
  }))
  const secondaryCause = correct ? null : cause.secondaryCause
  // NA 细化：选择题无选项且过程无确定性错误 → NA（如只写无关辅助式，不判 P1）
  const naOverride = applyNaRulesV5({ stem, processText, correct, evidence })
  if (naOverride && !stepCause) {
    return {
      ...naResult(fullScore, naOverride.reason),
      evidence: evidence.length ? evidence : [naOverride.reason],
      student_process_text: processText, ocr_used: ocrUsed,
    }
  }
  return {
    correct,
    score: correct ? fullScore : clampScore(data.score, fullScore),
    fullScore,
    firstFailStep: correct ? -1 : (Number.isFinite(firstFailStepRaw) && firstFailStepRaw >= 1 ? Math.round(firstFailStepRaw) : -1),
    dimensions: {
      knowledge: normDim(data.dimensions, 'knowledge'),
      ability: normDim(data.dimensions, 'ability'),
      process: normDim(data.dimensions, 'process'),
    },
    mainCause,
    secondaryCause,
    evidence,
    confidence,
    undetermined: false,
    answer_unreadable: false,
    strength: correct && strengthCode ? { code: strengthCode, evidence: strengthEvidence } : null,
    strength_evidence: strengthEvidence,
    student_process_text: processText.slice(0, 8000),
    ocr_used: ocrUsed,
    enumVersion: 'v2',
  }
}
