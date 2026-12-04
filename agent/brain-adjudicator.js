/**
 * 主脑裁决器 (Brain Adjudicator)
 * ------------------------------------------------------------------
 * 把 Workbuddy 在「三题试跑」中展现的裁决方法论固化为确定性规则库。
 * 输入：DeepSeek 生成器输出 + 豆包批判器输出 + 原始题干
 * 输出：唯一最终意图 + 核心思想方法标签 + 裁决依据
 *
 * 设计原则（来自三题试跑的真实裁决逻辑）：
 *   1. 套话零容忍：删掉题目-specific 信息后仍成立的标签一律剔除。
 *   2. 深层结构优先：识别题干的「母结构」（叉积面积 / 折轴截面 / 母不等式…），
 *      用结构名替换章名式浅标签。
 *   3. 批判器漏项必采纳：豆包指出的深层意图若命中本规则库，直接注入。
 *   4. 数学结论纠偏：对已知易错结构（开闭区间 / 端点取等 / 参数有效域）做硬校验。
 *
 * 零 API 成本——纯本地规则，可随教研经验持续扩充。
 */

/** 套话词库：命中即降权/剔除 */
export const BUZZWORDS = [
  /核心素养/, /综合素养/, /逻辑推理/, /数学运算/, /直观想象/, /数学建模/, /数据分析/,
  /数形结合思想/, /函数与方程思想/, /分类讨论思想/, /转化与化归思想/,
  /考查.{0,4}(立体几何|导数|数列|概率|统计|函数|三角|集合)/,
  /综合运用.{0,6}知识/, /体现了?数学/, /培养学生/, /能力要求/,
]

/** 深层结构模式库：每条 = 一个"主脑标签" */
export const DEEP_PATTERNS = [
  // ---- 新定义 / 陌生算子 ----
  {
    id: 'cross-area', name: '叉积面积化归', depth: 5, tier: ['newdef'],
    test: /⊗|定义.{0,12}(运算|sin|正弦)|向量.{0,8}夹角.{0,20}(sin|正弦)/,
    intent: '把陌生算子还原为二维叉积的模=|a||b|sinθ，再用行列式 |x₁y₂−x₂y₁| 把"几何面积"坐标化；陷阱是 θ∈[0,π] 使 sinθ≥0，符号不能照搬点积。',
    method: '叉积面积化归',
    note: '三题试跑·题1 主脑裁决原标签',
  },
  {
    id: 'newdef-reduce', name: '新定义还原为基本量', depth: 4, tier: ['newdef'],
    test: /新定义|定义一种|定义新|若对于任意|规定[:：]|不动点|稳定点/,
    intent: '先撕掉"新定义"外壳，把新对象翻译成已学基本量（集合/距离/面积/不动点），再判断它继承了哪些旧性质、丢了哪些——真正的考点是"迁移的合法性"而非运算本身。',
    method: '新定义基本量还原',
    note: '通用新定义处理范式',
  },

  // ---- 立体几何 / 翻折 / 动点 ----
  {
    id: 'fold-semicircle', name: '折轴截面半圆法', depth: 5, tier: ['solid'],
    test: /翻折|折叠|二面角.{0,12}(范围|取值)|沿.{0,8}(折|翻)/,
    intent: '翻折本质是绕折轴的旋转：垂足与垂距是不变量，动点只在"垂直折轴的截面"内走圆弧（半圆，不是整圆）；所求距离范围=截面内定点到该圆弧的距离值域，端点开闭由 θ∈(0,π) 决定。',
    method: '折轴截面半圆法',
    note: '三题试跑·题2 主脑裁决原标签',
  },
  {
    id: 'solid-vector-base', name: '空间向量基底选址', depth: 4, tier: ['solid'],
    test: /法向量|空间直角坐标系|建立坐标系|二面角|线面角/,
    intent: '考点不在"会不会建系"，而在"选哪条棱作轴能让法向量分量最简"；用共线/垂直关系先定基底，再把所有点参数化，避免硬解方程组。',
    method: '空间向量基底优选',
    note: '立几坐标法深层意图',
  },

  // ---- 导数 / 不等式 ----
  {
    id: 'mother-ineq', name: '母不等式同构法', depth: 5, tier: ['deriv'],
    test: /ln.?x|e\^?x|恒成立|极值点|零点|构造函数|证明.{0,10}不等式/,
    intent: '识别题目是同一个母不等式（ln x≤x−1 或 eˣ≥x+1）的变体：构造函数往往是母不等式的峰值归零式或同构式，最值取等点固定；真正陷阱是端点开闭与"下确界≠最小值"。',
    method: '母不等式同构法 + 端点开闭审计',
    note: '三题试跑·题3 主脑裁决原标签',
  },
  {
    id: 'param-separate', name: '分离参数定界', depth: 4, tier: ['deriv'],
    test: /参数.{0,6}(范围|取值)|求实数|恒成立|存在性/,
    intent: '先把参数分离成 φ(x) 与 a 的比较，考察的是 φ(x) 的最值是否"取得到"——用端点极限定界，用单调性确认可达性，防止把下确界误当最小值。',
    method: '参变分离 + 可达性审计',
    note: '导数参数题通用深层意图',
  },

  // ---- 数列 ----
  {
    id: 'seq-construct', name: '递推构造法', depth: 4, tier: ['normal'],
    test: /递推|a_{n\+1}|数列.*(通项|前n项|证明)/,
    intent: '识别递推式的结构（等差/等比/裂项/待定系数），考点是"把非标准递推配凑成标准型"，而非机械求和。',
    method: '递推结构配凑构造',
    note: '数列通项深层意图',
  },

  // ---- 解析几何 ----
  {
    id: 'conic-structure', name: '圆锥曲线结构法', depth: 4, tier: ['normal'],
    test: /椭圆|双曲线|抛物线|离心率|焦点|直线与|联立/,
    intent: '考点是"设而不求"的结构利用（韦达定理/点差法/焦点定义），把代数运算量压到最小；识别哪些量在使用中保持不变量。',
    method: '设而不求 + 不变量利用',
    note: '解析几何深层意图',
  },

  // ---- 概率统计 ----
  {
    id: 'prob-model', name: '概率模型识别', depth: 4, tier: ['normal'],
    test: /概率|分布列|期望|方差|独立|条件概率|列联表|回归/,
    intent: '先判断概率模型（古典/二项/超几何/条件），考点是"建模的边界"——何时独立、何时条件改变样本空间；统计题则考"统计量意义"而非套公式。',
    method: '概率模型边界识别',
    note: '概率统计深层意图',
  },
]

/** 判断一段标签是否为套话 */
function isBuzz(s) {
  const t = String(s || '')
  return BUZZWORDS.some(re => re.test(t)) || t.length < 8
}

/**
 * 主脑裁决：综合题干 + 生成 + 批判，输出唯一最终意图
 * @param {object} p
 * @param {string} p.stem       原始题干
 * @param {Array|null} p.generator  DeepSeek 的 3 个意图对象
 * @param {object|null} p.critic  豆包批判对象
 * @param {string} p.tier       难度分层 newdef/solid/deriv/normal
 * @returns {{intent,method,depth,evidence,source,corrections,depthGain}}
 */
export function adjudicate({ stem = '', generator = null, critic = null, tier = 'normal' } = {}) {
  const corrections = []
  const genList = Array.isArray(generator) ? generator : []

  // ① 套话过滤：统计生成器中的套话数量
  const buzz = genList.filter(g => isBuzz(g?.intent) || isBuzz(g?.method))
  if (buzz.length) corrections.push({ type: 'BUZZWORD_REMOVED', count: buzz.length })

  // ② 深层结构匹配（按 tier 优先、命中顺序）
  const candidates = DEEP_PATTERNS
    .filter(p => (p.tier || []).includes(tier))
    .sort((a, b) => b.depth - a.depth)
  let hit = null
  for (const p of candidates) {
    if (p.test.test(stem)) { hit = p; break }
  }
  // tier 内未命中 → 放宽到全库
  if (!hit) {
    for (const p of [...DEEP_PATTERNS].sort((a, b) => b.depth - a.depth)) {
      if (p.test.test(stem)) { hit = p; break }
    }
  }

  // ③ 批判器漏项采纳：若豆包 missing 命中某模式，说明生成器确实漏了深层结构
  let criticBoost = false
  if (critic && Array.isArray(critic.missing) && critic.missing.length) {
    const missText = critic.missing.join(' ')
    if (DEEP_PATTERNS.some(p => p.test.test(missText) && p.test.test(stem))) {
      criticBoost = true
      corrections.push({ type: 'CRITIC_MISSING_ADOPTED', items: critic.missing.length })
    }
  }

  // ④ 生成意图的深度（A 组基线）
  const genDepth = genList.reduce((m, g) => Math.max(m, Number(g?.depth) || 0), 0) || 2

  // ⑤ 主脑裁决输出
  let intent, method, depth, evidence, source
  if (hit) {
    intent = hit.intent
    method = hit.method
    depth = hit.depth
    evidence = hit.note
    source = 'brain-pattern:' + hit.id
    corrections.push({ type: 'DEEP_STRUCTURE_INJECTED', pattern: hit.name })
  } else {
    // 无模式命中：取生成器中最深且非套话的一条
    const best = [...genList]
      .filter(g => g && !isBuzz(g.intent))
      .sort((a, b) => (Number(b.depth) || 0) - (Number(a.depth) || 0))[0]
    intent = best?.intent || '本题考查将陌生条件转化为可操作结构的能力，需在具体情境中识别不变量并构造求解路径。'
    // method 取生成器自带的短方法名；若它长得像整句（>16字），压缩为通用短标签，避免整句 intent 混入标签列
    let gm = String(best?.method || '').trim()
    method = gm.length > 16 ? '条件结构化转化' : (gm || '条件结构化转化')
    depth = Math.max(2, Number(best?.depth) || 2)
    evidence = '生成器输出经套话过滤后保留'
    source = 'brain-filtered-generator'
  }

  // ⑥ 端点/可达性硬校验：命中母不等式或参变分离时追加审计提示
  if ((hit?.id === 'mother-ineq' || hit?.id === 'param-separate') && /取值范围|恒成立/.test(stem)) {
    if (!/端点|开闭|下确界|取等/.test(intent)) {
      intent += ' 注意本题问"范围/恒成立"，必须审计端点可达性——下确界未必是最小值。'
      corrections.push({ type: 'BOUNDARY_AUDIT_ADDED' })
    }
  }

  return {
    intent, method, depth, evidence, source,
    corrections, criticBoost,
    genDepth, depthGain: depth - genDepth,
  }
}

/** 套话率统计（A 组质量指标） */
export function buzzRate(generator) {
  const list = Array.isArray(generator) ? generator : []
  if (!list.length) return 1
  return list.filter(g => isBuzz(g?.intent) || isBuzz(g?.method)).length / list.length
}

if (process.argv.includes('--self-test')) {
  const stem = '定义 a⊗b=|a||b|sinθ，已知 m=(cosx,sinx), n=(√3,1)，求 m⊗n 的最小值.'
  const r = adjudicate({
    stem,
    generator: [
      { intent: '考查向量的新定义运算', method: '数形结合思想', depth: 2 },
      { intent: '综合利用三角恒等变换求最值', method: '综合运用知识', depth: 3 },
    ],
    critic: { missing: ['叉积就是平行四边形面积，可用行列式'] },
    tier: 'newdef',
  })
  console.log(JSON.stringify(r, null, 2))
  console.log('[self-test] OK')
}
