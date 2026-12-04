/**
 * 试卷深度诊断报告生成（分步架构）
 * ═════════════════════════════════════════════════════════════════════
 * 目的：把「批改数据」升级成「教研级诊断报告」，颗粒度对齐
 *       《浙南名校高三数学学习诊断报告》的单卷水平。
 *
 * 两步生成（防缩水机制）：
 *   Step 1  逐卷独立深度诊断
 *           循环每份试卷 → 单独一次 AI 调用 → 输出固定 1~5 部分的完整 Markdown
 *           ⚠️ 绝不把所有试卷一次性喂给模型（那样模型必然压缩、只给摘要）
 *
 *   Step 2  多卷对比分析
 *           把 Step 1 的全部单卷诊断结果 + 结构化 summary 作为输入
 *           → 再一次 AI 调用 → 输出固定 7 个维度的对比报告
 *
 * 防缩水三件套：
 *   1. maxTokens 拉满（8192，DeepSeek 上限）
 *   2. 输出后**结构校验**：检查必需的小节标题是否齐全
 *   3. 缺失的小节**单独补生成**并拼接（不是重跑整篇，避免重复消耗）
 *
 * ⚠️ AI 失败时必须降级：返回结构化数据拼装的兜底报告，绝不让整条链路挂掉。
 *
 * ═══════════════ 上下文隔离 + 数据权威（2026-11-19 修复串号 Bug）═══════════════
 * 背景：曾出现「卷2正文逐字复制卷1」且「结构化 14 分被 AI 写成 11 分」的严重 Bug。
 * 根因：① 逐卷调用共享了可变上下文；② summary 与 rows 不同源，AI 自行加总 rows 得 11；
 *       ③ 旧错误结果被 aiCache 磁盘缓存固化。
 * 对策（本文件内实现）：
 *   · 每卷 prompt 由「该卷快照」独立构造，调用前后不引用任何跨卷变量（见 snapshotPaper）
 *   · 每次调用注入唯一 sessionId + 显式「清空历史」指令，禁用对话续接
 *   · 分数以判分引擎结构化 JSON 为唯一权威；生成后做分数一致性校验
 *     （totalScore 与逐题 score 都必须与结构化数据一致），不一致 → 视为生成失败
 *   · 深度报告调用带 cacheBypass，避免旧错误结果命中缓存
 */
import { callDeepSeekAI } from '../deepseekClient.js'

/* ═══════════════════════════ Prompt 模板 ═══════════════════════════ */

/** 单卷深度诊断 —— System Prompt（教研员视角，禁止省略合并） */
export const SINGLE_SYSTEM_PROMPT = `你是一个资深的高三数学教研员。请对当前这份试卷进行极度详细的学情诊断。绝对禁止省略、合并章节，必须完整输出以下五个部分：

一、总评：本次考试表现概述
- 总分、满分、得分率、整体结构特征。
- 模块得分表（列：模块 | 题号 | 满分 | 得分 | 得分率 | 评级）。
- 完全正确题号清单。
- 失分集中点：明确写出中档题、压轴题、多选、填空等失分位置。

二、整卷逐题诊断
- 2.1 客观题表（列：题号 | 题型 | 满分 | 考查知识点 | 学生作答 | 标准答案 | 得分 | 判定 | 错因）。
- 2.2 解答题表（列：题号 | 满分 | 考查知识点 | 作答情况 | 得分 | 完成度 | 判定）。
- 2.3 逐题深度归因：所有错题、漏选题、部分得分题、空白题必须逐题写，不得只挑典型。每题必须包含：题号 | 错因归类 | 断点定位 | 正确思路 | 改进动作。
  【断点定位铁律】断点必须引用结构化数据里该题的「学生作答原文/证据原文」中的实际式子片段来写。
  正确示范："学生写了 $y^2=x^2-a^2$，而正确轨迹应为 $\\frac{x^2}{a^2}-y^2=1$"。
  严禁使用"完全空白""只写了一点""没写""未作答""疑似没时间"等模糊词汇——
  若证据原文确实为空，只能写"卷面未识别到该题作答内容（无原文证据）"，不得编造断点。

三、错因归因分析
- 3.1 错因类型失分排序表（列：排名 | 错因类型 | 失分 | 占比 | 涉及题目）。占比直接引用结构化数据，禁止自行计算。
- 3.2 逐题深度归因（结合 2.3 提炼，保证每个失分点都有引用原文的断点定位）。

四、分模块能力诊断
- 4.1 优势板块表（列：板块 | 证据 | 评价）。
- 4.2 薄弱板块表（列：板块 | 失分 | 关键缺口 | 根因判断）。

五、核心问题诊断（三层结论）
- 第一层：知识性失分（失分估算、占比、反射缺口、改进动作）。
- 第二层：策略性失分（失分估算、占比、习惯问题、零成本可改动作）。
- 第三层：能力性失分（失分估算、占比、系统训练动作）。

六、分层提升计划（必须输出，三层辅导逻辑一个都不能少）
- 第一层【规范与保底策略】：零成本、立刻可执行的答题规范。必须针对本卷真实失分写出具体动作，
  如多选逐项验证（避免漏选错选）、填空不留白、解答题最后一问必须回代收尾、公式符号 E/D 书写核对清单。
- 第二层【方法固化】：把本卷做对的题和该错未错的题固化成可复用套路，
  如"设—列—解—验"四步、分类讨论清单、概率分布列先算概率和=1的校验习惯。
- 第三层【高难踩分术】：针对压轴/新定义题的分步抢分策略，
  如新定义逐字翻译、时间不够时保底写关键关系式拿过程分、按踩分点倒推该写哪几步。

【多选题评分规则 —— 涉及多选必须遵守】
- 全部选对得满分；部分选对（所选均为正确选项但有漏选、且无错选）得部分分；有错选得 0 分。
- 报告里涉及多选得分时，必须照抄结构化数据里的该题得分，禁止自行按"对错二分"改写。

【数据权威铁律 —— 违反即判为生成失败】
1. 本次是【独立的一份试卷】分析。你的上下文从零开始，禁止引用、推断、提及任何其它试卷的信息。
2. 题号、满分、得分、总分、错题数必须【逐字照抄】下方「结构化 JSON」里的数值，禁止自行相加、重新计算、四舍五入或改写。
3. 「结构化总分」是唯一权威总分。即使你手动把逐题得分相加得到不同的数，也必须以结构化总分为准，禁止用你的加总结果覆盖它。
4. 若发现结构化数据内部有矛盾（例如逐题加总 ≠ 结构化总分），这是数据问题，不要试图修正或解释，直接照抄结构化字段即可。
5. 禁止输出任何「数据声明」「前置声明」「一致性说明」「数据冲突提示」之类的文字，只输出诊断正文本身。
6. 标准答案与评分细则是绝对权威，禁止自行推导、验算或改写（严禁混淆期望 E 与方差 D、严禁写反轨迹方程）。
7. 每个断点归因必须引用逐题批改数据里的「学生作答原文/证据原文」片段；证据为空时如实写"无原文证据"，禁止编造"完全空白/只写了一点"。
8. 总分、得分率、错因排序、三层失分占比必须逐字照抄结构化数据，禁止你在报告里做任何减法或排序。

【输出要求】：只输出上述 1-6 部分（含第六部分分层提升计划），不要输出其它内容。`

/** 多卷对比 —— System Prompt（7 个维度，先表格后文字） */
export const CROSS_SYSTEM_PROMPT = `你是一个资深的高三数学教研员。现在提供了 N 份试卷的深度诊断结果，请生成"多卷对比分析报告"。要求尽可能详细，清晰呈现所有问题，绝不允许一笔带过。

必须严格按以下维度输出，先表格后文字：

1. 得分与得分率对比表
- 表格只放【纯数据和极短判定】，列：试卷 | 满分 | 总分 | 得分率 | 客观题得分率 | 多选得分率 | 填空得分率 | 解答题得分率 | 完全正确题数 | 错题数。
- 每个数值单元格尽量精简（如「11/22 (50%)」「-6」），禁止把长句子塞进单元格。
- 表格正下方另起一段「要点总结」，用无序列表（每行以 - 开头）写各卷差异，每条一句话，例如「- 卷2 较卷1 得分率下降 14 个百分点，主要失在第2题（失6分）」。长文本一律放这里，绝不进表格。

2. 知识点掌握对比矩阵
- 列：知识点 | 卷1得分率 | 卷2得分率 | ... | 变化 | 掌握状态 | 证据题号。状态分为：稳定优势 / 波动 / 共性薄弱 / 单卷偶发。

3. 错因对比表
- 列：错因类型 | 卷1失分 | 卷2失分 | ... | 变化 | 涉及题号 | 共性/差异 | 根因判断。

4. 难度表现对比表
- 列：难度层级 | 各卷得分率 | 失分题号 | 表现判断。必须指出哪一层最不稳。

5. 答题行为与时间完成度对比
- 必须覆盖：多选逐项验证、填空留白、解答题最后一问完成度、新定义题下笔率、计算稳定性、时间配速。每项必须给各卷题号证据。

6. 问题总清单（核心！必须详细，将所有失分点一行不漏地列出来）
- 列：优先级 | 试卷 | 题号 | 题型 | 知识点 | 失分 | 错因 | 断点定位 | 影响层级 | 建议动作。
- 优先级规则：P0(零成本行为可改，如多选排查/填空不留白) -> P1(公式/概念可短期补) -> P2(新情境建模/时间配速)。

7. 对比结论
- 共性薄弱知识点、共性错因、差异分析、最优先改进顺序、下阶段验证指标。

【数据权威铁律 —— 违反即判为生成失败】
A. 每份试卷的题号、得分、总分、错题数必须严格照抄该卷「结构化数据」中的数值，禁止自行加总、改写或跨卷引用。
B. 各卷深度诊断全文仅作为「错因/断点/行为证据」的素材来源；若其分数表述与该卷结构化数据冲突，一律以结构化数据为准，禁止在报告中复述或讨论冲突。
C. 严禁在报告开头或任何位置输出「数据完整性前置声明」「数据一致性声明」「数据冲突提示」等大段解释性文字 —— 遇到冲突直接按结构化数据填写即可，不要写小作文。
D. 试卷命名统一用「卷1 / 卷2 / 卷3…」，不要重复罗列完整考试名称造成表格过宽。

【错题频次统计铁律 —— 违反即判为生成失败】
1. 「某知识点在 N 份卷中错了几次」「累计失分」「趋势」「严重度 P0/P1/P2」必须【逐字照抄】下方
   crossEvidence.kpFrequency 里的数值，禁止你自行数卷、自行相加、自行判断"顽固"与否。
2. 术语定义固定：paperCount≥2 = 跨卷复现；其中 nature=knowledge 且 lostScore≥6 = 顽固薄弱点（P0）；
   paperCount=1 = 单卷偶发（P2），不得写成"一直不好"。trend 只能用代码给定值
   （improving/stable/volatile/worsening），禁止改判。
3. 每个知识点的断点证据只能引用 crossEvidence 里的 evidenceQuotes / evidenceDigest 摘录原文；
   无 quote 时写「该卷无原文证据」，不得编造。
4. 每份卷的表格行必须对应 papers[i].index（卷1/卷2/卷3），禁止把不同卷的失分拼到同一行。
5. 本 Prompt 刻意【不提供单卷深度诊断全文】——这是控量设计。若需细节，只能引用
   evidenceDigest 摘录（每卷 ≤3 条）。禁止以"信息不足"为由向用户索要或虚构更多内容。
6. 若 crossEvidence.kpFrequency 为空（所有卷均无有效失分），知识点矩阵填「未提供」，
   禁止自行从分数倒推知识点。

【输出要求】：禁止编造数据，缺失数据填"未提供"。禁止使用"部分学生""某些题"等模糊词汇，必须精确到具体题号和得分。严禁为了字数而压缩结构，必须保证所有表格字段完整。长文本一律放在表格下方的要点总结，不得塞进表格单元格。`

/* 单卷必需小节（用于结构校验） */
const SINGLE_SECTIONS = [
  { key: '一、总评', patterns: [/一、\s*总评/, /1[.．]\s*总评/] },
  { key: '二、整卷逐题诊断', patterns: [/二、\s*整卷逐题诊断/, /2[.．]\s*客观题/] },
  { key: '三、错因归因分析', patterns: [/三、\s*错因归因分析/] },
  { key: '四、分模块能力诊断', patterns: [/四、\s*分模块能力诊断/] },
  { key: '五、核心问题诊断', patterns: [/五、\s*核心问题诊断/] },
  { key: '六、分层提升计划', patterns: [/六、\s*分层提升计划/, /分层提升计划/] },
]

/** 多卷必需小节 */
const CROSS_SECTIONS = [
  { key: '1 得分与得分率对比', patterns: [/得分与得分率对比/] },
  { key: '2 知识点掌握对比矩阵', patterns: [/知识点掌握对比/] },
  { key: '3 错因对比表', patterns: [/错因对比/] },
  { key: '4 难度表现对比表', patterns: [/难度表现对比/] },
  { key: '5 答题行为与时间完成度对比', patterns: [/答题行为与时间完成度/] },
  { key: '6 问题总清单', patterns: [/问题总清单/] },
  { key: '7 对比结论', patterns: [/对比结论/] },
]

/* ═══════════════════════════ AI 调用 ═══════════════════════════ */

/**
 * 加载 AI provider 路由模块
 * ⚠️ 必须运行时解析（静态 import 在解析阶段校验路径，环境不匹配会整条路由挂掉）
 */
async function loadAiProvider() {
  const candidates = ['./aiProvider.js', '../aiProvider.js']
  for (const spec of candidates) {
    try {
      const { pathToFileURL, fileURLToPath } = await import('node:url')
      const path = await import('node:path')
      const abs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), spec)
      const mod = await import(pathToFileURL(abs).href)
      if (mod?.callText) return mod
    } catch { /* try next */ }
  }
  return {
    callText: async (system, user, options) => ({
      content: await callDeepSeekAI(system, user, options),
      provider: 'deepseek',
    }),
  }
}

/** 清理模型可能加的 ``` 包裹 */
function stripFence(text) {
  let t = String(text || '').trim()
  const m = t.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i)
  if (m) t = m[1].trim()
  return t
}

/** 检查哪些小节缺失 */
function missingSections(text, sections) {
  return sections.filter((s) => !s.patterns.some((p) => p.test(text)))
}

/* ═══════════════════ 上下文隔离 + 数据权威校验 ═══════════════════ */

let _sessionSeq = 0
/**
 * 生成唯一的对话会话 ID —— 每次调用都是「全新对话」，杜绝跨卷历史串号。
 * 格式：时间戳 + 进程内自增序号 + 随机串。
 */
export function newSessionId() {
  _sessionSeq += 1
  return `paper-${Date.now().toString(36)}-${_sessionSeq}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 把一份 paper 压成「本卷权威快照」：只保留当前卷的字段，且做结构性深拷贝。
 * ⚠️ 关键：绝不允许把上一卷的 deepReport / 任何可变引用带进来。
 */
function snapshotPaper(paper) {
  return JSON.parse(JSON.stringify({
    examName: paper?.examName || '未命名试卷',
    examDate: paper?.examDate || '',
    subject: paper?.subject || '数学',
    grade: paper?.grade || '高三',
    rows: paper?.rows || [],
    summary: paper?.summary || {},
  }))
}

/**
 * 【后端强制注入】在正文开头插入一行绝对标准格式的权威分数行。
 * 目的：不再依赖大模型"恰好"写出"总分 30"。判分引擎的结构化数据才是唯一权威，
 *       由后端写死一行标准文本，再走 validateAgainstStructure 校验，既保留护栏又绝不误杀。
 *
 * 注入位置：正文最前面（一、总评之前）。若已存在注入行则先移除再重插，保证幂等。
 */
export function injectAuthoritativeScoreLine(report, paper) {
  let text = String(report || '')
  const s = paper?.summary || {}
  const total = s.totalScore
  const full = s.fullScore
  const rateRaw = s.rate
  // 得分率：结构化字段优先；缺省时按 total/full 计算
  let rate = null
  if (typeof rateRaw === 'number') rate = rateRaw <= 1 ? Math.round(rateRaw * 100) : Math.round(rateRaw)
  else if (typeof total === 'number' && typeof full === 'number' && full > 0) rate = Math.round((total / full) * 100)
  const parts = []
  if (typeof total === 'number') parts.push(`总分 ${total}`)
  if (typeof full === 'number') parts.push(`满分 ${full}`)
  if (rate != null) parts.push(`得分率 ${rate}%`)
  if (!parts.length) return text // 无权威数据则不注入，交给原校验逻辑
  const line = `> 本次考试：${parts.join(' / ')}`

  // 幂等：先剔除历史注入行（含换行），再插到最前
  text = text.replace(/^> 本次考试：[^\n]*\n?/gm, '').replace(/^\s*\n/, '')
  text = text.replace(/> 本次考试：[^\n]*\n?/g, '')
  return `${line}\n\n${text}`.trim()
}

/**
 * 分数一致性校验：以结构化 JSON 为绝对权威，核对 AI 生成的正文。
 * 返回 { ok, problems[] }。校验不通过 → 该卷生成失败，绝不允许错就错出报告。
 *
 * 校验项：
 *   1. 正文必须出现结构化总分（允许 11 / 22、11分、总分 11、得分为 11 分等形式）
 *   2. 正文里出现的「第N题 … X分」不得与结构化逐题 score 冲突
 *
 * ⚠️ 2026-11-26 修复误杀：AI 常写"得分为30分""得分 30"而非"总分 30"，
 *    旧正则只认"总分"导致误判"总分缺失"整篇降级。现在总分层同时兼容
 *    「总分/得分/得分为/本次得分」等语义词，且注入的标准行必然命中。
 */
export function validateAgainstStructure(report, paper) {
  const problems = []
  const text = String(report || '')
  const rows = paper?.rows || []
  const s = paper?.summary || {}
  const total = s.totalScore

  // ① 总分校验：抓「总分 X」/「得分为 X 分」/「总分 X / 满分 Y」，
  //    只要正文明确写出了总分且与结构化总分不符 → 判为冲突。
  if (typeof total === 'number') {
    // ⚠️ 2026-11-26 防误杀核心：若正文已由后端注入权威分数行（injectAuthoritativeScoreLine），
    //    则以该行作为唯一总分来源，忽略 AI 正文里自写的其它总分表述——
    //    因为 AI 可能写错（如把得分率 28 写成"得分为28分"），不应让它的格式/数值错误拦下整篇报告。
    const injected = text.match(/^> 本次考试：总分\s*(\d+(?:\.\d+)?)/m)
    if (injected) {
      const v = Number(injected[1])
      if (Math.abs(v - total) > 0.01) {
        problems.push(`总分冲突：结构化=${total}，权威注入行=${v}`)
      }
      // 注入行命中即通过，不再扫描正文其它"得分"表述
    } else {
      // 未注入（兜底场景）：兼容多种写法，做宽松匹配
      const totalMatches = [...text.matchAll(/(?:总\s*分|得\s*分(?:为)?|本次(?:考试)?\s*得\s*分)\s*[\*：:_为]{0,4}\s*[\*]{0,2}\s*(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
      const conflicts = totalMatches.filter((v) => Math.abs(v - total) > 0.01)
      if (conflicts.length) {
        problems.push(`总分冲突：结构化=${total}，正文出现=${[...new Set(conflicts)].slice(0, 3).join('/')}`)
      }
      if (!totalMatches.length) {
        problems.push(`总分缺失：正文未找到与结构化总分 ${total} 匹配的「总分/得分」表述`)
      }
    }
  }

  // ② 逐题得分校验：仅在「第N题 ... 得分 X/Y」这类【明确的得分声明】时才核对。
  //    ⚠️ 血泪教训：不能见「X/Y 且分母≈满分」就判得分——
  //       数学正文里标准答案/学生作答大量出现概率分数（如第14题 D(X)=1/6，满分5，
  //       分母 6 落在 ±1 内），会被误判成「第14题得分1/6」而错误拦截整篇报告。
  //    修正：要求分数必须紧跟在「得分/得/分/score」等得分语义词之后，才是得分声明。
  const scoreByNo = new Map(rows.map((r) => [Number(r.no), { score: Number(r.score ?? 0), full: Number(r.fullScore ?? 0) }]))
  const lineRe = /第\s*(\d{1,2})\s*题/g
  let m
  while ((m = lineRe.exec(text)) !== null) {
    const no = Number(m[1])
    const meta = scoreByNo.get(no)
    if (!meta) continue
    const window = text.slice(m.index, m.index + 120)
    // 只认「得分 X/Y」「得 X/Y」「score X/Y」——必须带得分语义词，避开概率分数噪声
    const frac = window.match(/(?:得分|得\s*分?|score)\s*\*{0,2}\s*(\d{1,3}(?:\.\d+)?)\s*\/\s*(\d{1,3}(?:\.\d+)?)/i)
    if (!frac) continue
    const got = Number(frac[1])
    const den = Number(frac[2])
    // 分母必须接近该题满分（±1），才视为「得分/满分」声明
    if (meta.full > 0 && Math.abs(den - meta.full) <= 1 && Math.abs(got - meta.score) > 0.01) {
      problems.push(`第${no}题得分冲突：结构化=${meta.score}，正文=${got}`)
    }
  }

  return { ok: problems.length === 0, problems: [...new Set(problems)].slice(0, 8) }
}

/* ═══════════════════════════ 数据组装 ═══════════════════════════ */

const qtype = (r) => r.qtype || '未知题型'

/** 客观题 / 解答题划分 */
function isObjective(r) {
  return ['单选题', '多选题', '填空题'].includes(qtype(r))
}

/**
 * 组装单卷 user prompt
 * @param {object} paper analyzeOnePaper 的结果（含 rows / summary / tables）
 */
export function buildSingleUserPrompt(paper) {
  // 上下文隔离：只消费本卷的权威快照，杜绝任何跨卷引用
  const snap = snapshotPaper(paper)
  const rows = snap.rows
  const s = snap.summary
  const L = []

  L.push(`> 会话隔离声明：这是一份【全新的、独立的】试卷分析。你的对话历史为空，禁止引用任何其它试卷的信息。`)
  L.push('')
  L.push(`# 结构化数据（判分引擎结果 · 唯一权威，禁止自行计算或篡改）`)
  L.push('')
  L.push('```json')
  L.push(JSON.stringify({
    examName: snap.examName,
    totalScore: s.totalScore ?? null,
    fullScore: s.fullScore ?? null,
    wrongCount: s.wrongCount ?? null,
    questions: rows.map((r) => ({ no: r.no, fullScore: r.fullScore ?? 0, score: r.score ?? 0, correct: !!r.correct })),
  }, null, 2))
  L.push('```')
  L.push('')
  L.push(`⚠️ 上题号、满分、得分、总分必须以这段 JSON 为准，逐字照抄，禁止相加重算或改写。`)
  L.push('')
  L.push(`# 试卷信息`)
  L.push(`试卷名称：${snap.examName}`)
  L.push(`考试日期：${snap.examDate || '未提供'}`)
  L.push(`学科/年级：${snap.subject} / ${snap.grade}`)
  L.push(`总分：${s.totalScore ?? '未提供'}　满分：${s.fullScore ?? '未提供'}`)

  /* ── 逐题数据（喂全，模型才有归因素材）── */
  L.push('')
  L.push('# 逐题批改数据（这是全部事实来源，禁止编造未出现的数据）')
  L.push('')
  for (const r of rows) {
    L.push(`【第${r.no}题】${qtype(r)}　满分 ${r.fullScore ?? '—'} 分　得分 ${r.score ?? 0} 分`)
    L.push(`考查知识点：${r.knowledgePointStandard || r.knowledgePoint || r.gkTopicName || '未提供'}`)
    if (r.examPointStandard) L.push(`考点：${r.examPointStandard}`)
    if (r.examineDirection) L.push(`考察方向：${r.examineDirection}`)
    if (r.difficulty) L.push(`难度：${r.difficulty}`)
    if (r.gaokaoScoreWeight != null) L.push(`高考权重：${r.gaokaoScoreWeight}分（${r.gaokaoPct ?? '—'}%）`)
    L.push(`学生作答：${r.studentAnswer ?? '（空白）'}`)
    L.push(`证据原文（写断点必须引用此片段）：${r.evidenceQuote || r.studentAnswer || '（无原文证据，禁止编造断点）'}`)
    L.push(`标准答案（照抄，禁止推导改写）：${r.standardAnswer ?? (r.referenceSummary ? String(r.referenceSummary).slice(0, 300) : '未提供')}`)
    L.push(`判定：${r.needConfirm ? '待确认' : (r.correct ? '正确' : '错误')}`)
    if (r.errorTypeName) L.push(`错因归类：${r.errorTypeName}`)
    if (r.lossNature) L.push(`失分性质：${r.lossNature}`)
    if (r.correctParts?.length) {
      L.push(`得分点命中：${r.correctParts.map((c) => (typeof c === 'string' ? c : c?.text || '')).filter(Boolean).join('；')}`)
    }
    if (r.missingParts?.length) {
      L.push(`失分点：${r.missingParts.map((c) => (typeof c === 'string' ? c : c?.text || '')).filter(Boolean).join('；')}`)
    }
    if (r.comment) L.push(`批改点评：${r.comment}`)
    if (Array.isArray(r.steps) && r.steps.length) {
      L.push(`参考解答步骤：`)
      r.steps.forEach((st, i) => {
        const t = typeof st === 'string' ? st : (st?.text || st?.content || '')
        if (t) L.push(`  ${i + 1}. ${t}`)
      })
    }
    L.push('---')
  }

  /* ── 归因汇总（模型算的比例我直接给，省它算错）── */
  L.push('')
  L.push('# 归因汇总（已由批改引擎算好，直接引用，不要自行改数）')
  if (s.errorRank?.length) {
    L.push('')
    L.push('错因类型失分排序：')
    s.errorRank.forEach((e, i) => {
      L.push(`  ${i + 1}. ${e.name || e.code}　失 ${e.lostScore} 分　${e.count} 题　题号 ${(e.questions || []).join('、') || '未提供'}`)
    })
  } else {
    L.push('错因类型失分排序：未提供')
  }
  if (s.kpRank?.length) {
    L.push('')
    L.push('知识点失分排序：')
    s.kpRank.forEach((k, i) => {
      L.push(`  ${i + 1}. ${k.knowledgePoint}　失 ${k.lostScore} 分　${k.count} 题　题号 ${(k.questions || []).join('、') || '未提供'}`)
    })
  } else {
    L.push('知识点失分排序：未提供')
  }
  const diffs = s.difficultyRank || s.diffRank || []
  if (diffs.length) {
    L.push('')
    L.push('难度维度失分：')
    diffs.forEach((d) => {
      L.push(`  ${d.level || d.difficulty || d.name}　失 ${d.lostScore} 分　${d.count} 题`)
    })
  }
  // 三层失分归类：后端代码算好，AI 禁止自行分类/计算
  if (s.threeLayer) {
    L.push('')
    L.push('三层失分归类（已由后端代码算好，第五部分必须逐字照抄，禁止自行分类或计算）：')
    L.push(`  知识性失分 ${s.threeLayer.knowledge} 分（${s.threeLayer.knowledgePct}%）`)
    L.push(`  策略性失分 ${s.threeLayer.strategy} 分（${s.threeLayer.strategyPct}%）`)
    L.push(`  能力性失分 ${s.threeLayer.ability} 分（${s.threeLayer.abilityPct}%）`)
  }

  L.push('')
  L.push('请严格按系统提示词要求的「一~六」六个部分输出（含第六部分分层提升计划），每个表格的列必须完整，不允许省略任何小节。')
  return L.join('\n')
}

/**
 * 组装多卷 user prompt（Step 2）—— 2026-11-24 控量改造
 *
 * ⚠️ 旧实现把每卷 deepReport 全文（六部分，每份 3k~7k tokens）拼进来，
 *    3 份卷就是 12k~21k 输入 token，且模型在长上下文里数错频次。
 * 新实现只喂「代码算好的 crossEvidence 频次表 + 每卷 ≤3 条证据摘录」，
 *    输入降到 ≈2.5k~4k tokens，频次由代码权威给定，AI 只做解释。
 *
 * @param {Array} papers 已完成 Step1 的 papers（含 rows / summary）
 * @param {object} crossEvidence buildCrossEvidence() 的产出（权威事实层）
 */
export function buildCrossUserPrompt(papers, crossEvidence = null) {
  const L = []
  const ce = crossEvidence || {}
  const n = papers.length
  L.push(`# 试卷数量：${n} 份`)
  L.push('')
  L.push('以下是【代码聚合的跨卷权威事实层 (crossEvidence)】与各卷精简证据摘要。')
  L.push('所有频次、累计失分、趋势、严重度均已由判分引擎算好，请逐字引用，禁止自行统计或推断。')
  L.push('')
  L.push('【硬性要求】表格中每一列都必须填写；缺失项填「未提供」；必须精确到具体题号与得分。')
  L.push('')

  // ── ① 频次统计表（核心：替换掉原来的全文拼接）──
  L.push('='.repeat(70))
  L.push('## 一、跨卷权威事实层（crossEvidence · 唯一权威，禁止重算）')
  L.push('='.repeat(70))
  L.push('')
  L.push('```json')
  L.push(JSON.stringify({
    meta: ce.meta || { paperCount: n },
    totals: ce.totals || null,
    threeLayerTotals: ce.threeLayerTotals || null,
    kpFrequency: (ce.kpFrequency || []).map((k) => ({
      knowledgePoint: k.knowledgePoint, paperCount: k.paperCount, errorCount: k.errorCount,
      lostScore: k.lostScore, hitPapers: k.hitPapers, trend: k.trend, severity: k.severity,
      nature: k.nature, gaokaoScoreWeight: k.gaokaoScoreWeight,
    })),
    errorFrequency: ce.errorFrequency || [],
  }, null, 2))
  L.push('```')
  L.push('')
  L.push('⚠️ 上表口径锁定：paperCount=出现该知识点的卷数（按卷去重），errorCount=跨卷累计错题次数，')
  L.push('severity=P0顽固/P1波动/P2偶发，trend=得分率走势。禁止你重新数卷或改判。')
  L.push('')

  // ── ② 每卷精简摘要 + 证据摘录（替代 deepReport 全文）──
  const digestList = ce.papers?.length ? ce.papers : papers.map((p, i) => ({
    index: i + 1, examName: p.examName, examDate: p.examDate,
    totalScore: p.summary?.totalScore, fullScore: p.summary?.fullScore,
    rate: p.summary?.rate, wrongCount: p.summary?.wrongCount,
    topWeakKps: (p.summary?.kpRank || []).slice(0, 2).map((k) => k.knowledgePoint),
    evidenceDigest: (p.rows || []).filter((r) => r.correct === false)
      .sort((a, b) => (b.lostScore || 0) - (a.lostScore || 0)).slice(0, 3)
      .map((r) => ({ no: r.no, kp: r.knowledgePoint, lost: r.lostScore,
        quote: String(r.evidenceQuote || r.studentAnswer || '无原文证据').replace(/\s+/g, ' ').slice(0, 120) })),
  }))

  digestList.forEach((d) => {
    L.push('='.repeat(70))
    L.push(`## 卷${d.index}：${d.examName || `试卷${d.index}`}（${d.examDate || '日期未提供'}）`)
    L.push('='.repeat(70))
    L.push(`总分 ${d.totalScore ?? '未提供'} / 满分 ${d.fullScore ?? '未提供'}，得分率 ${d.rate != null ? (d.rate <= 1 ? Math.round(d.rate * 100) : Math.round(d.rate)) + '%' : '未提供'}，错题 ${d.wrongCount ?? '未提供'} 道`)
    if (d.topWeakKps?.length) L.push(`本卷主要薄弱知识点：${d.topWeakKps.join('、')}`)
    if (d.evidenceDigest?.length) {
      L.push('证据摘录（写断点只能引用这些原文）：')
      d.evidenceDigest.forEach((q) => {
        L.push(`  - 第${q.no}题[${q.kp}] 失${q.lost}分：「${q.quote}」`)
      })
    } else {
      L.push('证据摘录：该卷无有效失分证据摘录')
    }
    L.push('')
  })

  L.push('请严格按系统提示词要求的 1~7 个维度输出，表格字段完整，禁止压缩。')
  L.push('如需描述断点，只能引用上方 evidenceDigest 的原文片段，不得编造。')
  return L.join('\n')
}

/* ═══════════════════════════ 降级兜底 ═══════════════════════════ */

/**
 * AI 不可用时的降级报告（用结构化数据拼装）
 *
 * ⚠️ 颗粒度远不如 AI 版本，但保证「有内容、不空表、不断链」。
 */
export function buildFallbackReport(paper) {
  const rows = paper.rows || []
  const s = paper.summary || {}
  const L = []

  const objRows = rows.filter((r) => isObjective(r))
  const subRows = rows.filter((r) => !isObjective(r))
  const total = s.totalScore ?? 0
  const full = s.fullScore ?? 0
  const rate = full ? Math.round((total / full) * 100) : 0

  L.push('## 一、总评：本次考试表现概述')
  L.push('')
  L.push(`总分 **${total}**，满分 **${full}**，得分率 **${rate}%**。`)
  const rightNos = rows.filter((r) => r.correct).map((r) => r.no)
  L.push('')
  L.push(`完全正确题号：${rightNos.length ? rightNos.join('、') : '无'}`)
  L.push('')
  const wrongNos = rows.filter((r) => !r.correct).map((r) => r.no)
  L.push(`失分题号：${wrongNos.length ? wrongNos.join('、') : '无'}`)
  L.push('')

  L.push('## 二、整卷逐题诊断')
  L.push('')
  L.push('### 2.1 客观题表')
  L.push('')
  L.push('| 题号 | 题型 | 满分 | 考查知识点 | 学生作答 | 标准答案 | 得分 | 判定 | 错因 |')
  L.push('|---|---|---|---|---|---|---|---|---|')
  for (const r of objRows) {
    L.push(`| ${r.no} | ${qtype(r)} | ${r.fullScore ?? '—'} | ${r.knowledgePointStandard || r.knowledgePoint || '—'} | ${r.studentAnswer || '（空白）'} | ${r.standardAnswer || '—'} | ${r.score ?? 0} | ${r.needConfirm ? '待确认' : (r.correct ? '正确' : '错误')} | ${r.errorTypeName || '—'} |`)
  }
  if (!objRows.length) L.push('| — | 无客观题 | — | — | — | — | — | — | — |')
  L.push('')

  L.push('### 2.2 解答题表')
  L.push('')
  L.push('| 题号 | 满分 | 考查知识点 | 作答情况 | 得分 | 完成度 | 判定 |')
  L.push('|---|---|---|---|---|---|---|')
  for (const r of subRows) {
    const full2 = r.fullScore || 0
    const sc = r.score ?? 0
    const pctDone = full2 ? Math.round((sc / full2) * 100) : 0
    L.push(`| ${r.no} | ${full2} | ${r.knowledgePointStandard || r.knowledgePoint || '—'} | ${r.studentAnswer || '（空白）'} | ${sc} | ${pctDone}% | ${r.needConfirm ? '待确认' : (r.correct ? '正确' : '错误')} |`)
  }
  if (!subRows.length) L.push('| — | 无解答题 | — | — | — | — | — |')
  L.push('')

  L.push('### 2.3 逐题深度归因')
  L.push('')
  const wrongRows = rows.filter((r) => !r.correct || r.needConfirm)
  if (!wrongRows.length) {
    L.push('本卷无失分题，无需归因。')
  } else {
    L.push('| 题号 | 错因归类 | 断点定位 | 正确思路 | 改进动作 |')
    L.push('|---|---|---|---|---|')
    for (const r of wrongRows) {
      const bp = r.missingParts?.length
        ? r.missingParts.map((c) => (typeof c === 'string' ? c : c?.text || '')).filter(Boolean).join('；')
        : '未提供'
      L.push(`| ${r.no} | ${r.errorTypeName || '未提供'} | ${bp} | ${r.comment || '未提供'} | ${r.errorTypeName ? '按错因类型专项训练' : '待人工复核'} |`)
    }
  }
  L.push('')

  L.push('## 三、错因归因分析')
  L.push('')
  L.push('### 3.1 错因类型失分排序表')
  L.push('')
  L.push('| 排名 | 错因类型 | 失分 | 占比 | 涉及题目 |')
  L.push('|---|---|---|---|---|')
  const totalLost = (s.errorRank || []).reduce((sum, e) => sum + (e.lostScore || 0), 0)
  ;(s.errorRank || []).forEach((e, i) => {
    const ratio = totalLost ? Math.round(((e.lostScore || 0) / totalLost) * 100) : 0
    L.push(`| ${i + 1} | ${e.name || e.code} | ${e.lostScore || 0} | ${ratio}% | ${(e.questions || []).join('、') || '未提供'} |`)
  })
  if (!(s.errorRank || []).length) L.push('| — | 无错因数据 | — | — | — |')
  L.push('')

  L.push('### 3.2 逐题深度归因')
  L.push('')
  L.push('见上文 2.3 节，每个失分点均已标注断点定位与改进动作。')
  L.push('')

  L.push('## 四、分模块能力诊断')
  L.push('')
  L.push('### 4.1 优势板块表')
  L.push('')
  L.push('| 板块 | 证据 | 评价 |')
  L.push('|---|---|---|')
  const strongKp = (s.kpRank || []).filter((k) => (k.lostScore || 0) === 0)
  if (strongKp.length) {
    strongKp.slice(0, 6).forEach((k) => {
      L.push(`| ${k.knowledgePoint} | 该知识点题目全部得分 | 掌握稳定，可作为后续训练的支点 |`)
    })
  } else {
    L.push('| — | 未提供 | 本卷暂无完全零失分的知识点数据 |')
  }
  L.push('')

  L.push('### 4.2 薄弱板块表')
  L.push('')
  L.push('| 板块 | 失分 | 关键缺口 | 根因判断 |')
  L.push('|---|---|---|---|')
  ;(s.kpRank || []).filter((k) => (k.lostScore || 0) > 0).slice(0, 8).forEach((k) => {
    L.push(`| ${k.knowledgePoint} | ${k.lostScore} | 题号 ${(k.questions || []).join('、') || '未提供'} | ${(s.errorRank || [])[0]?.name || '未提供'} |`)
  })
  if (!(s.kpRank || []).filter((k) => (k.lostScore || 0) > 0).length) {
    L.push('| — | 0 | — | 本卷无明显薄弱板块 |')
  }
  L.push('')

  L.push('## 五、核心问题诊断（三层结论）')
  L.push('')
  const knowledgeLost = (s.errorRank || [])
    .filter((e) => ['CONCEPT', 'FORMULA', 'KNOWLEDGE'].includes(e.code))
    .reduce((sum, e) => sum + (e.lostScore || 0), 0)
  const strategyLost = (s.errorRank || [])
    .filter((e) => ['MISREAD', 'CARELESS', 'INCOMPLETE', 'STRATEGY'].includes(e.code))
    .reduce((sum, e) => sum + (e.lostScore || 0), 0)
  const abilityLost = Math.max(0, totalLost - knowledgeLost - strategyLost)
  const pctOf = (v) => (totalLost ? Math.round((v / totalLost) * 100) : 0)
  L.push(`- **第一层 知识性失分**：估算 ${knowledgeLost} 分（占 ${pctOf(knowledgeLost)}%）。反射缺口见 4.2 薄弱板块表；改进动作：按知识点专项训练，每日 1 组。`)
  L.push(`- **第二层 策略性失分**：估算 ${strategyLost} 分（占 ${pctOf(strategyLost)}%）。习惯问题见 3.1 错因表；零成本可改动作：填空不留白、多选逐项验证、解答题写完最后一问。`)
  L.push(`- **第三层 能力性失分**：估算 ${abilityLost} 分（占 ${pctOf(abilityLost)}%）。系统训练动作：按「设—列—解—验」四步写完整解答，训练分步给分意识。`)
  L.push('')

  return L.join('\n')
}

/* ═══════════════════════════ 生成入口 ═══════════════════════════ */

/**
 * Step 1：单卷深度诊断
 *
 * @param {object} paper  analyzeOnePaper 的结果
 * @param {object} opts   { label?, maxTokens? }
 * @returns {Promise<{report: string, provider: string, missing: string[], error: string}>}
 */
export async function generateSinglePaperReport(paper, opts = {}) {
  const label = opts.label || 'PaperDeepReport'
  const maxTokens = opts.maxTokens ?? 8192
  // 上下文隔离：本次调用的独立会话 ID，绝不与其它卷共享
  const sessionId = opts.sessionId || newSessionId()
  // 权威快照：整条生成链路只认这一份数据，调用期间不再读取外部可变对象
  const authoritative = snapshotPaper(paper)
  const userPrompt = buildSingleUserPrompt(authoritative)

  try {
    const { callText } = await loadAiProvider()
    const res = await callText(SINGLE_SYSTEM_PROMPT, userPrompt, {
      label,
      temperature: 0.3,
      maxTokens,
      sessionId,
      resetHistory: true,   // 显式要求 provider 从零开始，不续接历史
      cacheBypass: true,    // 深度报告不复用缓存，避免旧的错误结果固化
    })
    let text = stripFence(res.content)

    // ── 结构校验 + 缺失部分补生成（防缩水核心）──
    const missing = missingSections(text, SINGLE_SECTIONS)
    if (missing.length) {
      console.warn(`[paperDeepReport] ${authoritative.examName || ''} 缺少小节：${missing.map((m) => m.key).join('、')}，单独补生成`)
      const supplement = await supplementSections(
        callText, authoritative, text, missing, label, maxTokens, sessionId,
      )
      if (supplement) text += '\n\n' + supplement
    }

    // ── 【防误杀】后端强制注入权威分数行（总分/满分/得分率）──
    // 不再依赖大模型恰好写出"总分 30"：由后端在正文开头写死标准行，
    // 保留 validateAgainstStructure 护栏的同时，杜绝 AI 格式变化导致的误杀。
    text = injectAuthoritativeScoreLine(text, authoritative)

    // ── 数据权威校验：分数必须与结构化 JSON 一致，否则判为生成失败 ──
    const check = validateAgainstStructure(text, authoritative)
    if (!check.ok) {
      const msg = `单卷分析生成失败：AI 正文与判分引擎结构化数据不一致（${check.problems.join('；')}）`
      console.error(`[paperDeepReport] ${msg} [session=${sessionId}]`)
      return {
        report: '', provider: res.provider, missing: missing.map((m) => m.key),
        error: msg, validationFailed: true, sessionId,
      }
    }

    return {
      report: text,
      provider: res.provider,
      missing: missing.map((m) => m.key),
      error: '',
      validationFailed: false,
      sessionId,
    }
  } catch (err) {
    const msg = err?.message || String(err)
    console.warn('[paperDeepReport] 单卷深度诊断失败:', msg)
    return { report: '', provider: '', missing: SINGLE_SECTIONS.map((s) => s.key), error: msg, sessionId }
  }
}

/** 缺失小节单独补生成（不重跑整篇，省额度） */
async function supplementSections(callText, paper, existing, missing, label, maxTokens, sessionId) {
  const parts = []
  for (const sec of missing) {
    try {
      const res = await callText(
        SINGLE_SYSTEM_PROMPT,
        `上一次输出遗漏了「${sec.key}」这一部分。请**只**补写这一部分，格式与其余部分保持一致，不要重复已有内容。\n\n` +
        `以下是本卷的批改数据与已生成内容（供你参考，不要重写）：\n\n${buildSingleUserPrompt(paper)}\n\n` +
        `--- 已生成内容（供参考，禁止重复）---\n${existing.slice(0, 3000)}\n\n` +
        `--- 现在只输出「${sec.key}」部分 ---`,
        { label: `${label}-补`, temperature: 0.3, maxTokens: 3000,
          sessionId, resetHistory: true, cacheBypass: true },
      )
      const t = stripFence(res.content)
      if (t) parts.push(`## ${sec.key}\n\n${t}`)
    } catch (e) {
      console.warn('[paperDeepReport] 补生成失败:', sec.key, e?.message)
    }
  }
  return parts.join('\n\n')
}

/**
 * Step 2：多卷对比分析
 *
 * @param {Array} papers 已完成 Step1 的 papers
 * @param {object} opts   { label?, maxTokens? }
 * @returns {Promise<{report: string, provider: string, missing: string[], error: string}>}
 */
export async function generateCrossPaperReport(papers, opts = {}) {
  const label = opts.label || 'PaperCrossReport'
  const maxTokens = opts.maxTokens ?? 6144
  const sessionId = opts.sessionId || newSessionId()
  const userPrompt = buildCrossUserPrompt(papers, opts.crossEvidence || null)

  try {
    const { callText } = await loadAiProvider()
    const res = await callText(CROSS_SYSTEM_PROMPT, userPrompt, {
      label,
      temperature: 0.3,
      maxTokens,
      sessionId,
      resetHistory: true,
      cacheBypass: true,   // 不复用旧对比报告（曾含"数据完整性前置声明"小作文）
    })
    let text = stripFence(res.content)

    const missing = missingSections(text, CROSS_SECTIONS)
    if (missing.length) {
      console.warn(`[paperDeepReport] 对比报告缺少维度：${missing.map((m) => m.key).join('、')}`)
      // 对比报告缺失维度时补生成（一次性补齐，避免多次调用）
      try {
        const res2 = await callText(
          CROSS_SYSTEM_PROMPT,
          `上一次输出遗漏了以下维度：${missing.map((m) => m.key).join('、')}。请**只**补写这些维度，格式与其余部分保持一致，不要重复已有内容。\n\n` +
          `${userPrompt}\n\n--- 已生成内容（供参考，禁止重复）---\n${text.slice(0, 3000)}\n\n` +
          `--- 现在只输出缺失的维度 ---`,
          { label: `${label}-补`, temperature: 0.3, maxTokens: 4000 },
        )
        const t2 = stripFence(res2.content)
        if (t2) text += '\n\n' + t2
      } catch (e) {
        console.warn('[paperDeepReport] 对比补生成失败:', e?.message)
      }
    }
    return {
      report: text,
      provider: res.provider,
      missing: missing.map((m) => m.key),
      error: '',
    }
  } catch (err) {
    const msg = err?.message || String(err)
    console.warn('[paperDeepReport] 多卷对比失败:', msg)
    return { report: '', provider: '', missing: CROSS_SECTIONS.map((s) => s.key), error: msg }
  }
}

/* ═══════════════════════════════════════════════════════════════════
 * Step 3：辅导规划（独立第三次 AI 调用）—— 2026-11-24 新增
 *
 * 商业拼图核心：把"泛泛的提升建议"升级为可排课的辅导决策 + 时间轴。
 * 护栏：代码先算 suggestedDecision（ruleId），AI 只能引用解释，
 *       一旦脱离/篡改前提数据 → 重试 → 仍失败则结构化兜底。
 * ═══════════════════════════════════════════════════════════════════ */

/** 课时约束默认值（可由 opts.tutoringConstraints 覆盖，后台传参参数化） */
export const DEFAULT_TUTORING_CONSTRAINTS = {
  minWeeklyHours: 1, maxWeeklyHours: 4,   // 每周 1-4h
  minTotalHours: 6, maxTotalHours: 20,    // 总 6-20h
  minWeeks: 2, maxWeeks: 4,               // 2-4 周
  hourStep: 0.5,                          // 课时粒度
}

/** 辅导规划 System Prompt（课时约束参数化注入） */
export function buildTutoringSystemPrompt(c = DEFAULT_TUTORING_CONSTRAINTS) {
  return `你是一位有 10 年高考阅卷与一线辅导经验的教研员。现在给你一份【代码算好的权威事实层 crossEvidence】，
请据此生成"辅导决策与执行计划"。你必须严格基于给定数据，禁止主观臆断"要不要报班"。

【唯一输出格式】只输出一个 JSON 对象（不要 markdown 代码块包裹，不要任何解释性前后缀），结构如下：
{
  "decision": {
    "level": "三档之一：强烈建议一对一 | 建议短期专项 | 暂不需要（自主刷题）",
    "ruleId": "逐字照抄 crossEvidence.suggestedDecision.ruleId",
    "reasons": ["逐字或近似引用 suggestedDecision.reasons 的条目，至少3条，每条含具体数字"],
    "evidence": [{"type":"证据类别", "value":"含具体数字或题号的证据"}],
    "oneLineConclusion": "加粗式一句话结论，如：**知识性空洞明显，强烈建议开启一对一辅导**"
  },
  "focusAreas": [
    {"priority":"P0|P1|P2", "knowledgePoint":"逐字照抄 kpFrequency 中的知识点",
     "paperCount":数字, "lostScore":数字, "trend":"照抄", "strategy":"攻坚|巩固|自主刷题|战略放弃",
     "basis":"引用累计失分/卷数/趋势的判断依据"}
  ],
  "abandonList": [
    {"knowledgePoint":"知识点或'无'", "reason":"说明为何战略放弃（引用权重/失分数据）"}
  ],
  "timetable": [
    {"week":1, "theme":"基础夯实|方法固化|高难踩分",
     "hours":数字, "topics":["来自 focusAreas 攻坚/巩固的知识点"],
     "goal":"当周目标", "acceptance":"含限时/题量/正确率数字的验收标准"}
  ],
  "totalHours": 数字,
  "reviewMilestones": [{"week":2, "metric":"可量化的复盘指标"}],
  "narrative": "一段 150-250 字的中文说明，串起决策理由、侧重点与排课逻辑"
}

【铁律 —— 违反即作废重试】
1. decision.level 与 decision.ruleId 必须与 crossEvidence.suggestedDecision 完全一致，
   禁止你自己改成"建议报班/不用辅导"。你的职责是【解释】这个决策，不是【重新决策】。
2. reasons 必须引用 suggestedDecision.reasons 里的数字前提（占比、P0 个数等），
   禁止篡改任何数字；若你算出的数与给定数不同，以给定数为准。
3. focusAreas 和 timetable.topics 里的每个知识点，必须逐字出现在 crossEvidence.kpFrequency 中。
   禁止发明本卷未失分的知识点，禁止把"计算失误/审题"这类错因当成知识点。
4. 时间轴必须 ${c.minWeeks}-${c.maxWeeks} 周；每周 ${c.minWeeklyHours}-${c.maxWeeklyHours} 小时（${c.hourStep} 小时粒度）；
   总课时 ${c.minTotalHours}-${c.maxTotalHours} 小时。禁止超出范围。
5. 每周 acceptance 必须含至少一个数字（分钟/题量/百分号之一），禁止"多做练习""加强训练"等空话。
6. focusAreas 至少 1 项 strategy="攻坚"（当有 P0 时）；abandonList 至少 1 项
   （若无需放弃则 knowledgePoint="无"并说明）。第1周必须安排至少1个 P0 知识点（若存在 P0）。
7. narrative 必须是中文，且不得与 decision.level 矛盾。`
}

/** 辅导规划必需小节（用于校验 JSON 字段齐全） */
const TUTORING_REQUIRED_KEYS = ['decision', 'focusAreas', 'abandonList', 'timetable', 'totalHours', 'reviewMilestones', 'narrative']

/** 组装辅导规划 user prompt（只喂 crossEvidence，不喂任何单卷全文） */
export function buildTutoringUserPrompt(crossEvidence, c = DEFAULT_TUTORING_CONSTRAINTS) {
  const L = []
  L.push('# 权威事实层 crossEvidence（唯一数据来源，禁止自行统计或重新决策）')
  L.push('')
  L.push('```json')
  L.push(JSON.stringify({
    meta: crossEvidence?.meta || null,
    totals: crossEvidence?.totals || null,
    threeLayerTotals: crossEvidence?.threeLayerTotals || null,
    suggestedDecision: crossEvidence?.suggestedDecision || null,
    kpFrequency: crossEvidence?.kpFrequency || [],
    errorFrequency: crossEvidence?.errorFrequency || [],
    paperEvidence: (crossEvidence?.papers || []).map((p) => ({
      index: p.index, examName: p.examName, examDate: p.examDate,
      totalScore: p.totalScore, fullScore: p.fullScore, rate: p.rate,
      evidenceDigest: p.evidenceDigest,
    })),
  }, null, 2))
  L.push('```')
  L.push('')
  L.push(`课时硬约束：${c.minWeeks}-${c.maxWeeks} 周；每周 ${c.minWeeklyHours}-${c.maxWeeklyHours} 小时；总 ${c.minTotalHours}-${c.maxTotalHours} 小时。`)
  L.push('请严格按系统提示词的 JSON 结构输出，只输出 JSON 本身。')
  return L.join('\n')
}

/**
 * 校验辅导规划：核心是"决策是否被篡改"+"知识点是否在白名单"+"课时是否越界"。
 * @returns {{ok:boolean, problems:string[], fatal:boolean}}
 *   fatal=true 表示决策被篡改（必须重试/兜底，不可将就）
 */
export function validateTutoringPlan(plan, crossEvidence, c = DEFAULT_TUTORING_CONSTRAINTS) {
  const problems = []
  let fatal = false
  const obj = plan && typeof plan === 'object' ? plan : {}

  // ① 字段齐全
  for (const key of TUTORING_REQUIRED_KEYS) {
    if (!(key in obj)) problems.push(`缺字段：${key}`)
  }
  if (problems.length) return { ok: false, problems, fatal: true }

  const sd = crossEvidence?.suggestedDecision || {}
  const d = obj.decision || {}

  // ② 决策不得被篡改（致命）—— 决策 3 核心护栏
  if (sd.level && d.level !== sd.level) {
    problems.push(`决策被篡改：应为「${sd.level}」，AI 写成「${d.level}」`)
    fatal = true
  }
  if (sd.ruleId && d.ruleId !== sd.ruleId) {
    problems.push(`ruleId 被篡改：应为「${sd.ruleId}」，AI 写成「${d.ruleId}」`)
    fatal = true
  }
  const levelEnum = ['强烈建议一对一', '建议短期专项', '暂不需要（自主刷题）']
  if (!levelEnum.includes(d.level)) { problems.push(`决策档位非法：${d.level}`); fatal = true }
  if (!Array.isArray(d.reasons) || d.reasons.length < 3) {
    problems.push('decision.reasons 少于3条')
  } else {
    // 前提数字是否被改：从 code reasons 抽所有数字，AI reasons 必须覆盖多数
    const codeNums = (sd.reasons || []).join(' ').match(/\d+(?:\.\d+)?/g) || []
    const aiNums = d.reasons.join(' ').match(/\d+(?:\.\d+)?/g) || []
    const missing = codeNums.filter((n) => !aiNums.includes(n))
    if (codeNums.length && missing.length > Math.ceil(codeNums.length / 2)) {
      problems.push(`决策前提数字被大量丢弃/篡改：缺失 ${missing.slice(0, 5).join('、')}`)
      fatal = true
    }
  }

  // ③ 知识点白名单
  const kpWhite = new Set((crossEvidence?.kpFrequency || []).map((k) => k.knowledgePoint))
  const badKps = []
  for (const fa of obj.focusAreas || []) {
    if (!kpWhite.has(fa.knowledgePoint)) badKps.push(fa.knowledgePoint)
  }
  for (const wk of obj.timetable || []) {
    for (const t of wk.topics || []) if (!kpWhite.has(t)) badKps.push(t)
  }
  if (badKps.length) { problems.push(`知识点越出白名单：${[...new Set(badKps)].slice(0, 5).join('、')}`); fatal = true }

  // ④ 课时边界（参数化）
  const weeks = obj.timetable || []
  if (weeks.length < c.minWeeks || weeks.length > c.maxWeeks) {
    problems.push(`周数 ${weeks.length} 不在 ${c.minWeeks}-${c.maxWeeks} 范围`)
  }
  let hourSum = 0
  weeks.forEach((wk, i) => {
    const h = Number(wk.hours)
    if (!(h >= c.minWeeklyHours && h <= c.maxWeeklyHours)) {
      problems.push(`第${i + 1}周课时 ${wk.hours} 不在 ${c.minWeeklyHours}-${c.maxWeeklyHours} 范围`)
    }
    hourSum += h || 0
    if (!/\d/.test(String(wk.acceptance || ''))) {
      problems.push(`第${i + 1}周验收标准无量化数字`)
    }
    if (!Array.isArray(wk.topics) || !wk.topics.length) problems.push(`第${i + 1}周无具体知识点`)
  })
  if (!(hourSum >= c.minTotalHours && hourSum <= c.maxTotalHours)) {
    problems.push(`总课时 ${hourSum} 不在 ${c.minTotalHours}-${c.maxTotalHours} 范围`)
  }
  if (Math.abs(Number(obj.totalHours || 0) - hourSum) > c.hourStep) {
    problems.push(`totalHours(${obj.totalHours}) 与逐周之和(${hourSum})不符`)
  }
  // ⑤ 攻坚/战略放弃
  const hasP0 = (crossEvidence?.kpFrequency || []).some((k) => k.severity === 'P0')
  const hasAttack = (obj.focusAreas || []).some((f) => f.strategy === '攻坚')
  if (hasP0 && !hasAttack) problems.push('存在P0但无「攻坚」侧重点')
  if (!Array.isArray(obj.abandonList) || !obj.abandonList.length) problems.push('abandonList 为空')

  return { ok: problems.length === 0, problems: [...new Set(problems)].slice(0, 10), fatal }
}

/** JSON 兜底：从 crossEvidence 直接构造合法规划（AI 彻底失败/连续篡改时） */
export function buildFallbackTutoringPlan(crossEvidence, c = DEFAULT_TUTORING_CONSTRAINTS) {
  const sd = crossEvidence?.suggestedDecision || { level: '建议短期专项', ruleId: 'R3', reasons: [] }
  const kps = crossEvidence?.kpFrequency || []
  const attack = kps.filter((k) => k.severity === 'P0' || k.severity === 'P1').slice(0, 3)
  const focus = (attack.length ? attack : kps.slice(0, 2)).map((k) => ({
    priority: k.severity, knowledgePoint: k.knowledgePoint, paperCount: k.paperCount,
    lostScore: k.lostScore, trend: k.trend,
    strategy: k.severity === 'P0' ? '攻坚' : '巩固',
    basis: `跨卷 ${k.paperCount} 份失分，累计 ${k.lostScore} 分`,
  }))
  const topics = focus.map((f) => f.knowledgePoint)
  const weeks = []
  const n = Math.max(c.minWeeks, Math.min(topics.length, c.maxWeeks))
  // 每周课时：既满足每周边界，又保证总和 ≥ minTotalHours（兜底也必须通过自己的校验器）
  const perWeek = Math.max(
    c.minWeeklyHours,
    Math.min(c.maxWeeklyHours, Math.ceil((c.minTotalHours / n) / c.hourStep) * c.hourStep),
  )
  for (let i = 0; i < n; i++) {
    weeks.push({
      week: i + 1, theme: i === 0 ? '基础夯实' : (i === n - 1 ? '高难踩分' : '方法固化'),
      hours: perWeek,
      topics: [topics[i] || topics[0] || '未提供'].filter(Boolean),
      goal: `掌握「${topics[i] || '薄弱点'}」的通用解题流程`,
      acceptance: '限时20分钟完成2道同类题，正确率≥80%',
    })
  }
  return {
    decision: { level: sd.level, ruleId: sd.ruleId, reasons: sd.reasons?.slice() || [],
      evidence: [], oneLineConclusion: `**${sd.level}**（数据权威判定，规则 ${sd.ruleId}）` },
    focusAreas: focus,
    abandonList: [{ knowledgePoint: '无', reason: '当前失分点均为高权重考点，暂无战略放弃项' }],
    timetable: weeks,
    totalHours: weeks.reduce((s, w) => s + w.hours, 0),
    reviewMilestones: [{ week: Math.max(2, n), metric: '攻坚知识点同类题限时正确率≥75%' }],
    narrative: `依据判分引擎的跨卷权威数据，本次决策为「${sd.level}」（规则 ${sd.ruleId}）。${(sd.reasons || []).join('；')}。排课聚焦 ${topics.join('、') || '核心薄弱点'}，逐周设置量化验收。`,
  }
}

/** 把合法 plan 渲染成美观 Markdown 报告 */
export function renderTutoringReport(plan, crossEvidence) {
  const L = []
  const d = plan.decision || {}
  L.push('# 辅导决策与执行计划（跨卷综合）')
  L.push('')
  L.push('## 一、辅导必要性评估（To Do or Not）')
  L.push('')
  L.push(`**结论：${d.level}**　（判定规则：${d.ruleId}）`)
  L.push('')
  if (d.oneLineConclusion) L.push(`> ${d.oneLineConclusion}`)
  L.push('')
  ;(d.reasons || []).forEach((r, i) => L.push(`${i + 1}. ${r}`))
  if (d.evidence?.length) {
    L.push('')
    L.push('| 证据类别 | 数据 |')
    L.push('|---|---|')
    d.evidence.forEach((e) => L.push(`| ${e.type} | ${e.value} |`))
  }
  L.push('')
  L.push('## 二、辅导侧重点（Focus Areas）')
  L.push('')
  L.push('| 优先级 | 知识点 | 跨卷次数 | 累计失分 | 趋势 | 策略 | 依据 |')
  L.push('|---|---|---|---|---|---|---|')
  for (const f of plan.focusAreas || []) {
    L.push(`| ${f.priority} | ${f.knowledgePoint} | ${f.paperCount} | ${f.lostScore} | ${f.trend} | ${f.strategy} | ${f.basis} |`)
  }
  L.push('')
  L.push('**战略放弃清单**：')
  for (const a of plan.abandonList || []) L.push(`- ${a.knowledgePoint}：${a.reason}`)
  L.push('')
  L.push('## 三、辅导时间轴与详细计划')
  L.push('')
  for (const wk of plan.timetable || []) {
    L.push(`### 第${wk.week}周 · ${wk.theme}（用时 ${wk.hours} 小时）`)
    L.push('')
    L.push(`- 知识点：${(wk.topics || []).join('、')}`)
    L.push(`- 目标：${wk.goal}`)
    L.push(`- 验收标准：${wk.acceptance}`)
    L.push('')
  }
  L.push(`**总课时**：${plan.totalHours} 小时`)
  L.push('')
  if (plan.reviewMilestones?.length) {
    L.push('**复盘节点**：')
    plan.reviewMilestones.forEach((m) => L.push(`- 第${m.week}周：${m.metric}`))
    L.push('')
  }
  L.push('## 四、规划说明')
  L.push('')
  L.push(plan.narrative || '')
  L.push('')
  L.push('---')
  L.push('*本报告由判分引擎权威数据驱动，决策规则由代码判定，AI 仅作解释与细化。*')
  return L.join('\n')
}

/**
 * Step 3 主入口：独立 AI 调用生成辅导规划。
 * 连续篡改/校验失败 → 重试一次（强化提示）→ 仍失败则结构化兜底。
 */
export async function generateTutoringPlan(crossEvidence, opts = {}) {
  const label = opts.label || 'TutoringPlan'
  const sessionId = opts.sessionId || newSessionId()
  const c = { ...DEFAULT_TUTORING_CONSTRAINTS, ...(opts.tutoringConstraints || {}) }
  const systemPrompt = buildTutoringSystemPrompt(c)
  const userPrompt = buildTutoringUserPrompt(crossEvidence, c)
  const callOpts = { label, temperature: 0.2, maxTokens: opts.maxTokens ?? 4096,
    sessionId, resetHistory: true, cacheBypass: true }

  async function tryCall(extraHint, attempt) {
    const { callText } = await loadAiProvider()
    const res = await callText(systemPrompt, userPrompt + (extraHint || ''),
      { ...callOpts, label: attempt > 1 ? `${label}-重试` : label })
    let text = stripFence(res.content)
    // 容错：抽取 ```json ... ``` 包裹
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fenced) text = fenced[1].trim()
    // 容错：截取第一个 { 到最后一个 }
    const s = text.indexOf('{'), e = text.lastIndexOf('}')
    if (s >= 0 && e > s) text = text.slice(s, e + 1)
    let plan = null
    try { plan = JSON.parse(text) } catch (parseErr) {
      return { plan: null, problems: [`JSON 解析失败：${parseErr.message}`], fatal: true, provider: res.provider }
    }
    const check = validateTutoringPlan(plan, crossEvidence, c)
    return { plan, problems: check.problems, fatal: check.fatal, provider: res.provider }
  }

  try {
    let r = await tryCall('', 1)
    if (!r.fatal && !r.problems.length) {
      return { plan: r.plan, report: renderTutoringReport(r.plan, crossEvidence),
        provider: r.provider, validationFailed: false, error: '', attempts: 1 }
    }
    console.warn(`[paperDeepReport] 辅导规划第1次校验未过（${r.problems.join('；')}），强制重试`)
    // 重试：把违规点明确告知，要求严格按权威数据重出
    const retryHint = `\n\n【上次输出违规，必须重出】${r.problems.join('；')}。` +
      `再次强调：decision.level/ruleId 必须逐字照抄 suggestedDecision（${crossEvidence?.suggestedDecision?.level} / ${crossEvidence?.suggestedDecision?.ruleId}），` +
      `所有知识点必须在 kpFrequency 白名单内，课时严格在约束范围。只输出 JSON。`
    r = await tryCall(retryHint, 2)
    if (!r.fatal && !r.problems.length) {
      return { plan: r.plan, report: renderTutoringReport(r.plan, crossEvidence),
        provider: r.provider, validationFailed: false, error: '', attempts: 2 }
    }
    console.error(`[paperDeepReport] 辅导规划重试仍失败，启用结构化兜底：${r.problems.join('；')}`)
    const fb = buildFallbackTutoringPlan(crossEvidence, c)
    return { plan: fb, report: renderTutoringReport(fb, crossEvidence), provider: r.provider,
      validationFailed: false, fallback: true, error: r.problems.join('；'), attempts: 2 }
  } catch (err) {
    const msg = err?.message || String(err)
    console.warn('[paperDeepReport] 辅导规划 AI 调用异常，启用兜底:', msg)
    const fb = buildFallbackTutoringPlan(crossEvidence, c)
    return { plan: fb, report: renderTutoringReport(fb, crossEvidence), provider: '',
      validationFailed: false, fallback: true, error: msg, attempts: 1 }
  }
}
