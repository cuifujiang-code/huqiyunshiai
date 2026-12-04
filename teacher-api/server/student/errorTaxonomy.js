/**
 * 错因分类体系 —— 依据《期中考后如何做好考后分析以及制定后半程学习计划》课件
 *
 * 课件定义的主观题错因三步分析法：
 *   第一步 审题是否有误
 *   第二步 思路是否清晰（是否清楚求解目标、已知条件的功能、已知对目标的作用）
 *   第三步 中间卡点是什么（对目标式子无法下一步处理？还是不知求出结果后的作用？）
 */

export const ERROR_TYPES = [
  {
    code: 'CONCEPT',
    name: '概念不清',
    appliesTo: ['单选题', '多选题', '填空题', '解答题'],
    definition: '对概念的理解有误，根本性的知识漏洞。',
    objectiveHint: '错选答案 / 答案与教材定义不符',
    subjectiveHint: '解答中出现与定义相悖的表述，方向性错误',
    diagnosis: '定位到具体概念，说明误解了什么、正确表述是什么、教材原文怎么说',
    fix: '回到教材定义原文，抄写一遍并用自己的话复述，再做3道同类基础题验证',
    severity: 'high',
  },
  {
    code: 'MISREAD',
    name: '审题不明',
    appliesTo: ['单选题', '多选题', '填空题', '解答题'],
    definition: '没看清条件或问题，将"任意""存在"等词混淆，把"求最大"看错成"求最小"。',
    objectiveHint: '与正确答案选项"形近"（如差一个正负号、差一个"不"字）',
    subjectiveHint: '解答方向对但求的是另一个量；漏掉分类讨论中的某一类',
    diagnosis: '指出学生把哪个条件读成了什么，点明"任意/存在/所有/至少"这类关键词',
    fix: '读题时圈出量词与限制词，做完后逐字回读题干核对求什么',
    severity: 'high',
  },
  {
    code: 'COMPUTE',
    name: '运算薄弱',
    appliesTo: ['解答题', '填空题'],
    definition: '能把条件翻译成数学表达式，但对表达式之间的相互联系不能统一处理。'
      + '一是对式子的运算能力弱，二是整体思路混乱、对目标没有清晰方向。',
    objectiveHint: '—（客观题一般不属此类）',
    subjectiveHint: '式子写对了但化简/代入/解方程算错；算出的结果没有回到目标做检验',
    diagnosis: '定位到具体的运算断点，说明是哪一步算不下去、卡在哪种结构上',
    fix: '按"目标式←中间式←已知式"倒推写出运算链，再补齐缺失的那一步',
    severity: 'medium',
  },
  {
    code: 'NOVEL',
    name: '未见题型',
    appliesTo: ['单选题', '多选题', '填空题', '解答题'],
    definition: '从未见过，没有切入点，无从下手。',
    objectiveHint: '多选/单选中无法判断任何选项、或随机蒙',
    subjectiveHint: '新定义问题读不懂题意，无法把新情境翻译成旧模型；写出"解法一"就断',
    diagnosis: '说明"新"在哪里：是新情境、新定义、还是新设问方式，并给出翻译路径',
    fix: '拆解新定义的每一个字 → 找出它等价于哪个熟悉模型 → 记入"新定义翻译"笔记',
    severity: 'high',
  },
  {
    code: 'SLIP',
    name: '计算失误',
    appliesTo: ['单选题', '多选题', '填空题', '解答题'],
    definition: '上下抄写之间出现抄错，或者简单的数字加减出错等。',
    objectiveHint: '答案与正确答案只差一个符号、一个小数点',
    subjectiveHint: '前面步骤全对，最后一步算错（如 12 写成 21、漏一个负号）',
    diagnosis: '区分"真失误"与"伪失误"：如坐标系建错导致全错，'
      + '本质是对垂直关系理解不到位，不能归为粗心',
    fix: '过程分意识：保留每一步中间结果；大数计算用估算先验一遍',
    severity: 'low',
  },
  {
    code: 'CARELESS',
    name: '看错题目',
    appliesTo: ['单选题', '多选题', '填空题', '解答题'],
    definition: '将题目看错，或者题目条件少看漏看，或者惯性思维加上莫须有的条件。',
    objectiveHint: '答案对应的是题目里根本不存在的条件',
    subjectiveHint: '解答中用到了题目没给的条件（如自行假设图形对称）',
    diagnosis: '指出学生多看/漏看/加上了什么，画出错处位置',
    fix: '读题两遍：第一遍读设问，第二遍圈条件；图题必须自己画图再读',
    severity: 'medium',
  },
  {
    code: 'TIME',
    name: '时间不够',
    appliesTo: ['解答题', '填空题', '多选题'],
    definition: '会做但没时间做，或选择了笨方法导致做不完。',
    objectiveHint: '—',
    subjectiveHint: '方法可行但绕远；没有更优解；最后两问空着但前面的都做了',
    diagnosis: '区分"不会"与"没时间"：如果给足时间能做完，是效率问题不是能力问题',
    fix: '找更优解法（如建系方法 vs 几何方法）；限时训练；压轴题放在最后做',
    severity: 'medium',
  },
]

export const ERROR_TYPE_MAP = Object.fromEntries(ERROR_TYPES.map((t) => [t.code, t]))
export const ERROR_TYPE_NAMES = ERROR_TYPES.map((t) => t.name)

/** 客观题错误类型（课件给的子类型） */
export const OBJECTIVE_SUBTYPES = {
  CONCEPT: ['概念不清'],
  MISREAD: ['审题不明'],
  NOVEL: ['未见题型'],
  SLIP: ['计算失误'],
  CARELESS: ['看错题目'],
}

/** 解答题三步分析法的检查项 */
export const SUBJECTIVE_STEPS = [
  {
    step: 1,
    name: '审题是否有误',
    question: '学生是否读错了题？条件、求法目标有没有看错？',
    output: '指出读错的条件或目标，或明确"审题无误"',
  },
  {
    step: 2,
    name: '思路是否清晰',
    question: '是否清楚求解目标？是否知晓已知条件的功能？是否清楚已知对目标的作用？',
    output: '指出"已知—目标"的衔接断点，或明确"思路正确"',
  },
  {
    step: 3,
    name: '中间卡点是什么',
    question:
      '是对目标式子无法进行下一步的处理，还是不知道求出结果后面的作用？',
    output: '精确定位到断点所在的式子，并说明缺的是"向下处理能力"还是"目标意识"',
  },
]

/**
 * 错因归类的判定规则（供 AI 与规则引擎共用）
 */
export const ERROR_RULES = [
  {
    when: '答案与正确答案只差一个符号/小数点/正负号，且中间步骤在解析中存在',
    type: 'SLIP',
    note: '真计算失误：最后一步算错',
  },
  {
    when: '答案与正确答案形近，且解析中的关键定义被学生用错（如把双曲线当椭圆）',
    type: 'CONCEPT',
    note: '概念性错误：方向性偏差，不是笔误',
  },
  {
    when: '学生解答中出现题目未给出的条件（自行假设对称性等）',
    type: 'CARELESS',
    note: '惯性思维加条件',
  },
  {
    when: '学生求的是另一个量（如求最小值却算了最大值），或漏掉分类讨论的一类',
    type: 'MISREAD',
    note: '量词/目标读错',
  },
  {
    when: '学生完全无法切入（空白/随机蒙/只写"解法一"就断），且题型是新定义或新情境',
    type: 'NOVEL',
    note: '未见题型：缺少翻译路径',
  },
  {
    when: '学生方向对、式子写对，但化简/代入/解方程出错',
    type: 'COMPUTE',
    note: '运算能力弱或整体结构混乱',
  },
  {
    when: '学生会做但没做完/用了笨方法绕远，且解析给出的更优解法学生没想到',
    type: 'TIME',
    note: '效率问题而非能力问题',
  },
]

/** 失分性质（用于诊断口径分层） */
export const LOSS_NATURE = {
  CONCEPT: { name: '知识漏洞', advice: '必须回到教材概念，不能靠刷题解决' },
  MISREAD: { name: '习惯问题', advice: '训练读题标注量词与目标' },
  COMPUTE: { name: '运算能力', advice: '需要结构化运算训练，不是重复刷题' },
  NOVEL: { name: '建模能力', advice: '需要新定义翻译训练' },
  SLIP: { name: '习惯问题', advice: '过程分意识 + 大数估算检验' },
  CARELESS: { name: '习惯问题', advice: '读题两遍 + 画图核对' },
  TIME: { name: '效率问题', advice: '找最优解法 + 限时训练' },
}

/**
 * 生成 AI 批改与归因的 prompt
 * @param {Array} items 逐题数据 [{no, qtype, score, stem, options, answer, studentAnswer, knowledgePoint, topic, difficulty}]
 */
export function buildGradingPrompt(items) {
  const qText = items
    .map((it) => {
      const opts = (it.options || []).length ? `\n选项：${it.options.join('  ')}` : ''
      // 评分细则（来自解析版【答案】【解析】段）——作为权威踩分点输入，禁止 AI 自行发明
      const rubric = it.scoringRubric || it.referenceSolution || ''
      const rubricLine = rubric
        ? `高考评分细则/参考解答（唯一踩分点依据，禁止自行发明得分点）：${String(rubric).replace(/\s+/g, ' ').slice(0, 1500)}`
        : '高考评分细则：未提供（禁止自行发明得分点，此题若需按步骤给分请标记待确认）'
      // OCR 识别原文（学生写了什么的唯一证据）
      const ocrLine = `学生卷面 OCR 识别原文（判错/归因必须引用此原文片段作证据）：${it.ocrEvidence ?? it.studentAnswer ?? '（OCR 未识别到内容）'}`
      return [
        `【第${it.no}题】${it.qtype}，满分 ${it.score} 分${opts}`,
        `题目：${it.stem}`,
        it.knowledgePoint ? `所涉知识点：${it.knowledgePoint}` : '',
        it.topic ? `所属专题：${it.topic}` : '',
        it.difficulty ? `难度层次：${it.difficulty}` : '',
        `标准答案（唯一正确答案，逐字照抄，禁止自行推导/验算/改写公式符号）：${it.answer ?? '未提供'}`,
        rubricLine,
        ocrLine,
        `学生规范化作答：${it.studentAnswer ?? '（空白）'}`,
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n---\n\n')

  const typeDesc = ERROR_TYPES.map(
    (t) => `- ${t.name}（${t.code}）：${t.definition}`,
  ).join('\n')

  const ruleDesc = ERROR_RULES.map((r, i) => `${i + 1}. ${r.when} → ${r.type}（${r.note}）`).join('\n')

  const stepDesc = SUBJECTIVE_STEPS.map(
    (s) => `第${s.step}步 ${s.name}：${s.question} → ${s.output}`,
  ).join('\n')

  return `你是资深高中数学教师，正在批改学生的试卷并做错因归因。

## 一、错因类型（必须从中选择，不要自创）
${typeDesc}

## 二、归因判定规则（按顺序排查）
${ruleDesc}

## 三、解答题专项三步分析法
${stepDesc}

## 四、数据权威铁律（违反任一条即判为生成失败）
1. **标准答案唯一且必须照抄**：逐字照抄每题的「标准答案」，绝对禁止自行推导、验算或"纠正"。
   严禁把期望 E 与方差 D 混淆、严禁把轨迹方程（如 x²/a²−y²=1）写成其它形式、严禁改写任何公式符号。
2. **无答案不判卷**：若标准答案为「未提供/未知」，该题必须标记 needConfirm=true，不求解、不猜测、不给分。
3. **评分细则唯一**：只能按传入的「高考评分细则/参考解答」列出的得分点给分扣分，不得发明细则里没有的得分点。
4. **只给逐题分，禁止算总分**：你只输出每题 score 和错因；总分、失分率、错因失分排序由系统后端代码强制计算，
   你禁止输出任何总分/得分率/排名等汇总数字。

## 五、多选题评分规则（强制执行，不得自行裁量）
- 全部选对：得满分。
- 部分选对（所选均为正确选项但有漏选，且无错选）：按评分细则给部分分；细则未给分时按已选对选项占比给分
  （例：6 分题标准答案 ABCD、学生选 ABD 漏 C → 部分分，按占比 6×3/4≈4.5，细则若规定漏选得 4 分则以细则为准）。
- 有错选（选了标准答案以外的任何选项）：该题 0 分。

## 六、批改与归因要求
1. **逐题判定对错**：客观题以标准答案为准（并遵守上方多选规则）；主观题严格按评分细则踩点给分，保留过程分。
2. **只对错题做错因归因**，对的题不写错因。
3. **错因必须引用 OCR 原文作证据**：每个扣分点/断点必须附上学生实际写的式子片段（evidenceQuote 字段），
   严禁使用"完全空白""只写了一点""没写""未作答"等模糊词汇。
   若 OCR 原文确实为空，写「OCR 未识别到该题作答内容（证据：原文为空）」并标记 needConfirm=true，不强行归因。
4. **错因必须具体到"哪一步、哪个式子、哪个概念"**，禁止写"粗心""基础不牢"这类空话。
5. **区分真失误与伪失误**：如果前面步骤全对只是最后算错，是"计算失误"；
   如果前面就有认知偏差（如建系建错导致全错），必须归到"概念不清"或"审题不明"，
   并在深度原因中明确指出——这是课件特别强调的点。
6. **解答题必须走三步分析法**：即使只错在最后一步，也要说明前面两步是否正确。
7. 若题目信息不足（无标准答案或学生作答无法辨认），该题标记为"待确认"，不强行归因。

## 七、待批改内容
${qText}

## 八、输出格式（严格 JSON，不要 markdown 代码块包裹）
{
  "results": [
    {
      "no": 1,
      "correct": true,
      "score": 5,
      "fullScore": 5,
      "errorType": null,
      "errorTypeName": null,
      "deepReason": "",
      "evidenceQuote": "",
      "knowledgePoint": "",
      "objectiveAnswer": "A",
      "studentAnswer": "B",
      "steps": null,
      "needConfirm": false,
      "confirmReason": ""
    }
  ]
}

其中：
- errorType 只能是：${ERROR_TYPES.map((t) => t.code).join(' / ')}
- evidenceQuote（错题必填）：从「学生卷面 OCR 识别原文」里逐字摘出的一小段学生真实作答，作为扣分/断点证据。
  例："学生写了 y²=x²−a²，而正确轨迹应为 x²/a²−y²=1"，evidenceQuote 填 "y²=x²−a²"。
  严禁填"完全空白""只写了一点"等模糊词；OCR 原文为空时该字段留空并设 needConfirm=true。
- 主观题（解答题/填空题）的 steps 字段填三步分析结果：
  {"step1":"...","step2":"...","step3":"...","breakPoint":"断点所在的式子（必须引用 OCR 原文片段）","missing":"向下处理能力/目标意识"}
- deepReason 格式："1. 具体问题（引用学生原文）；2. 具体问题"（分点写，可多条）
- knowledgePoint 填这题实际考查的知识点（教材用语）
- 禁止在输出里出现总分、得分率、排名等任何汇总数字

请只输出 JSON。`
}
