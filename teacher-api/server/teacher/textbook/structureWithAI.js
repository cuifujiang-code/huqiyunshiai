/**
 * Step 2 · LLM 结构化提取（Pass B）+ 三级 JSON 兜底
 *
 * 复用现成能力：
 *   - aiProvider.callText  → 自带 DeepSeek→豆包降级 / 402 永久下线 / 缓存
 *   - jsonRepairEngine.repairJSON → 脏 JSON 修复（注意它可能返回 对象/字符串/数组）
 *
 * 成功输出：符合 TextbookDoc schema 的 JS 对象
 */

import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toAiOutline } from './parseManuscript.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 新位置: <ROOT>/teacher-api/server/teacher/textbook/ → 项目根需上溯 4 级
const ROOT = path.resolve(HERE, '../../../..') // E:/华祺云师AI

/** 动态导入项目现成模块（路径运行时解析，避免环境不匹配整条挂掉） */
async function loadProjectModules() {
  const ai = await import(pathToFileURL(path.join(ROOT, 'teacher-api/server/student/aiProvider.js')).href)
  const repair = await import(pathToFileURL(path.join(ROOT, 'teacher-api/server/batch/jsonRepairEngine.js')).href)
  return { callText: ai.callText, repairJSON: repair.repairJSON }
}

/** 给 AI 的系统提示词：严格契约 + 铁律 */
export const STRUCTURE_SYSTEM_PROMPT = `你是一位资深高中数学教辅书编辑。你的唯一任务：把用户提供的讲义手稿结构化为一本教辅书的 JSON。

【铁律 · 违反即失败】
1. 只输出一个合法 JSON 对象，不要任何解释、前言、markdown 代码块标记。
2. 公式一律用 LaTeX，行内用 $...$，独立公式用 $$...$$。禁止使用图片、Word 公式、Unicode 乱码符号替代公式。
3. 题干、答案、解析必须拆成独立字段，禁止把它们揉进一个字符串。
4. 缺答案的题：answer 填 "" 且 missingAnswer 设为 true。绝对不要自己编造答案。
5. 知识点讲解 blocks 用 markdown 富文本；例题用结构化 question 对象。
6. 所有 id 用简短稳定字符串（如 ch_01 / sec_01_01 / q_ex_001），不要随机数。
7. 【点睛评析 · 强制】每一道题（含正文例题与课后练习）的解析之后，必须生成 summary 字段：一段不超过 50 字的中文点评，精准点出本题的易错点或核心考点（如"取中点是找垂面高频入口"）。禁止留空、禁止复制解析原文、禁止写成"略"。缺 summary 视为这道题结构化失败。

【输出 JSON 结构】
{
  "meta": { "title": "书名", "grade": "高三", "subject": "数学", "level": "提高" },
  "preface": "前言 markdown（无则空字符串）",
  "chapters": [
    {
      "id": "ch_01", "title": "第一章 xxx", "summary": "本章概述（可选）",
      "sections": [
        {
          "id": "sec_01_01", "title": "第一节 xxx",
          "topics": [
            {
              "id": "tp_01_01_01", "title": "专题名",
              "children": [],
              "blocks": [
                { "id": "blk_1", "type": "knowledge", "markdown": "知识点讲解 markdown，含 $公式$" },
                { "id": "blk_2", "type": "example", "question": {
                    "id": "q_ex_001",
                    "stem": "题干 markdown",
                    "qtype": "single|multiple|blank|solution",
                    "options": [{"key":"A","text":"选项文本"}],
                    "answer": "标准答案",
                    "analysis": "解析 markdown",
                    "summary": "点睛评析：50字以内，点出易错点或核心考点",
                    "knowledgePoints": ["标准考点名"],
                    "tags": ["标签"],
                    "difficulty": 1-5,
                    "missingAnswer": false
                } },
                { "id": "blk_3", "type": "summary", "markdown": "方法总结 markdown" }
              ]
            }
          ]
        }
      ]
    }
  ],
  "exercises": [
    { "id": "q_ex_101", "stem": "题干", "qtype": "single", "options": [{"key":"A","text":"..."}],
      "answer": "", "analysis": "", "summary": "点睛评析：50字以内", "knowledgePoints": [], "tags": [], "difficulty": 3,
      "missingAnswer": true }
  ],
  "answerKey": []
}`

function buildUserPrompt(outline, meta) {
  return `请结构化以下讲义手稿。书名参考：${meta.title}；年级：${meta.grade}；学科：${meta.subject}。

【铁律 · 正文零丢失】以下规则优先级最高，违反即失败：
- 你只能重整结构，绝对不能删减、概括、压缩任何原文段落。原文每一个段落都必须在输出 JSON 里出现（作为 knowledge markdown 或 example 的题干/解析）。目录标题本身不要作为正文重复输出，但标题下的正文必须完整保留。
- 【例题识别 · 强制扫描】逐段扫描，凡是以下任意标记开头的段落，必须识别为例题（type=example）：
  「例1 / 例 1 / 例题1 / 例：/ 例一 / 【例1】/ 【2024·新高考Ⅰ卷真题】/ （2023·全国甲卷）」，以及内含「(1)证明 /(2)求 / （1）求证 / (3)求」小问标记的段落。
- 【长段落判定】任何正文段落长度 > 50 字，且包含「证明 / 求证 / 求 / 如图 / 求二面角 / 取值范围 / 外接球 / 体积 / 法向量」等字眼，一律判为「题目（example）」，绝不能判成大纲/目录/知识点摘要。
- 一道题的多个小问（(1)(2)(3)）必须合并进同一道 example 的 stem 或 analysis，不得拆散或丢弃。
- 原稿中形如 $...$ 或 $$...$$ 的 LaTeX 公式必须逐字原样保留，禁止删除、改写、用文字替代。公式缺失视为严重错误。
- 「如图」后面若跟图片标记，图片必须作为该题配图保留（写入 question 的 figures 数组）。

要求：
- 尊重原文的章/节/专题标题层级，不要凭空增删章节。每道「例N」归属到它所在的节/专题。
- 标题为「课后练习/练习/习题/巩固练习」的章节，其下题目（练1/练2/1./(1)等）才放入顶层 exercises 数组；正文中穿插的例题仍留在对应章节 blocks，不要移走。
- 识别「答案/解析/解答」开头的文字，归入对应题目的 analysis 字段。
- 【点睛评析 · 逐题必写】每道题的 summary 字段必须独立生成，≤50 字，只写易错点或核心考点（例："取中点是找垂面高频入口；二面角先定棱再找垂面"）。原稿若没有现成评析，你要基于解析现场归纳；原稿有「数海评析/点评/评析」则原样归入 summary。绝不允许 summary 为空、复制 analysis 或写"略"。
- 缺答案的题（如标注「答案待补充」）answer 填空字符串、missingAnswer=true，禁止编造。

===== 讲义原文开始 =====
${outline}
===== 讲义原文结束 =====

现在只输出 JSON：`
}

function extractJsonBlock(raw) {
  const s = String(raw || '').trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fence ? fence[1] : s
  const a = body.indexOf('{')
  const b = body.lastIndexOf('}')
  if (a < 0 || b <= a) return body
  return body.slice(a, b + 1)
}

/**
 * 三级解析兜底（应对 repairJSON 的三形态陷阱）：
 *   Level 1: 原生 JSON.parse
 *   Level 2: repairJSON → 归一化（对象 / JSON 字符串 / 对象数组取含 chapters 的那项）
 *   Level 3: 逐顶层键正则抽取，拼最小可用对象
 */
export function parseAiJson(raw, repairJSON) {
  const cut = extractJsonBlock(raw)
  const looksValid = (o) => o && typeof o === 'object' && !Array.isArray(o) && ('chapters' in o || 'meta' in o)

  // Level 1
  try {
    const o = JSON.parse(cut)
    if (looksValid(o)) return { data: o, level: 'native' }
  } catch {}

  // Level 2
  if (typeof repairJSON === 'function') {
    try {
      let r = repairJSON(cut)
      if (typeof r === 'string') {
        try { r = JSON.parse(r) } catch {}
      }
      if (Array.isArray(r)) {
        r = r.find((x) => looksValid(x)) || (r.length === 1 ? r[0] : null)
      }
      if (looksValid(r)) return { data: r, level: 'repair' }
    } catch (e) {
      console.warn('[parseAiJson] repairJSON 失败:', e?.message)
    }
  }

  // Level 3: 正则兜底——抽取 chapters 数组里能救回来的对象
  try {
    const pick = (key) => {
      const m = cut.match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'))
      return m ? m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') : ''
    }
    const chapters = []
    const chRe = /"title"\s*:\s*"([^"]+)"/g
    let m
    while ((m = chRe.exec(cut)) && chapters.length < 20) {
      chapters.push({ id: `ch_${chapters.length + 1}`, title: m[1], sections: [] })
    }
    if (chapters.length) {
      return {
        data: { meta: { title: pick('title') || '未命名讲义' }, chapters, exercises: [], preface: '' },
        level: 'regex-fallback',
      }
    }
  } catch {}

  throw new Error('AI 输出无法解析为 TextbookDoc JSON（三级兜底均失败）')
}

/** 结构化主函数。options.noAi=true 时走纯规则兜底（便于离线自测） */
export async function structureWithAI(parsed, options = {}) {
  const outlineResult = toAiOutline(parsed)
  const outline = outlineResult.text
  const truncated = outlineResult.truncated
  const { callText, repairJSON } = await loadProjectModules()

  let raw = ''
  let provider = ''
  const maxAttempts = options.maxAttempts || 2
  let lastErr = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await callText(
        STRUCTURE_SYSTEM_PROMPT,
        buildUserPrompt(outline, { ...parsed.meta, truncated }),
        {
          temperature: 0.3,
          maxTokens: 12000,
          cacheBypass: true,
          sessionId: `textbook-${Date.now()}-${attempt}`,
          label: 'textbook-structure',
        },
      )
      raw = res.content || ''
      provider = res.provider || ''
      if (process.env.DEBUG) console.log('[structure] 原始响应(前800字符):\n', raw.slice(0, 800))
      const { data, level } = parseAiJson(raw, repairJSON)
      if (!data.chapters?.length) throw new Error('JSON 中 chapters 为空')
      return {
        doc: normalizeDoc(data, parsed.meta),
        debug: { provider, parseLevel: level, attempts: attempt, rawLength: raw.length, truncated },
      }
    } catch (e) {
      lastErr = e
      console.warn(`[structure] 第 ${attempt} 次失败: ${e.message}`)
    }
  }
  throw new Error(`AI 结构化失败（${maxAttempts} 次）: ${lastErr?.message || '未知错误'}`)
}

/** 补齐字段默认值，保证导出层拿到稳定结构 */
function normalizeDoc(data, meta) {
  const doc = {
    schemaVersion: '1.0',
    meta: {
      title: data.meta?.title || meta.title,
      grade: data.meta?.grade || meta.grade,
      subject: data.meta?.subject || meta.subject,
      level: data.meta?.level || '基础',
      teacherId: data.meta?.teacherId || '',
      source: { fileName: meta.fileName || '', importedAt: new Date().toISOString() },
      cover: data.meta?.cover || { subtitle: `${meta.grade} · 专题讲义` },
      layoutTemplate: 'knowledge-example',
    },
    preface: typeof data.preface === 'string' ? data.preface : '',
    chapters: (data.chapters || []).map((c, i) => ({
      id: c.id || `ch_${i + 1}`,
      title: c.title || `第${i + 1}章`,
      summary: c.summary || '',
      sections: (c.sections || []).map((s, j) => ({
        id: s.id || `sec_${i + 1}_${j + 1}`,
        title: s.title || `第${j + 1}节`,
        topics: (() => {
          // 【修复】AI 输出 topics:[] 但节内仍有 blocks 时，兜底建 topic 保住正文
          const arr = Array.isArray(s.topics) ? s.topics : null
          if ((!arr || arr.length === 0) && (s.blocks || []).length) {
            return [{ id: `tp_${i + 1}_${j + 1}_1`, title: '', children: [], blocks: s.blocks }]
          }
          return arr || []
        })().map((t, k) => ({
          id: t.id || `tp_${i + 1}_${j + 1}_${k + 1}`,
          title: t.title || '知识点讲解',
          children: t.children || [],
          blocks: t.blocks || [],
        })),
      })),
    })),
    exercises: data.exercises || [],
    answerKey: data.answerKey || [],
    build: { stages: ['parse', 'extract'], completedAt: new Date().toISOString() },
  }
  return doc
}
