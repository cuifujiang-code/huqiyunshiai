/**
 * 教辅书语义分析层 — Step 2 of 五步智能转化管道
 *
 * 在 OCR 结构化 → 水印清理 之后、智能重组之前执行：
 * 1. 对每个 block 做轻量级语义分类（确认 type + source）
 * 2. 标注教学角色（知识引入/例题示范/练习巩固/方法总结/手写补充）
 * 3. 检测并标记需要关注的异常（如缺少答案、内容碎片、类型混淆）
 *
 * 设计原则：轻量、快速、不改变内容 — 只做标注
 */
import { callDoubaoAI, isDoubaoConfigured } from '../doubaoClient.js'
import { callDeepSeekAI, extractJson } from '../deepseekClient.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'

const CHUNK_SIZE = 10 // 每批分析 10 个 block（轻量级，可以更大）
const AI_TIMEOUT = 120000
const CONTENT_TRUNCATE = 2000 // 语义分析只需摘要，不需要全文

function newId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

function truncateContent(text, maxLen = CONTENT_TRUNCATE) {
  const s = String(text || '')
  return s.length > maxLen ? s.slice(0, maxLen) + '\n…（截断）' : s
}

/** 扁平化章节为 block 列表（带位置引用） */
function flattenBlocks(chapters = []) {
  const items = []
  chapters.forEach((ch, ci) => {
    ch.sections?.forEach((sec, si) => {
      sec.blocks?.forEach((b, bi) => {
        items.push({
          ref: `${ci}.${si}.${bi}`,
          chapterIndex: ci,
          sectionIndex: si,
          blockIndex: bi,
          chapterTitle: ch.title || '',
          sectionTitle: sec.title || '',
          type: b.type || 'knowledge',
          source: b.source || '',
          title: b.title || '',
          content: truncateContent(b.content),
        })
      })
    })
  })
  return items
}

function parseSemanticJson(raw) {
  try {
    return JSON.parse(extractJson(raw))
  } catch {
    return JSON.parse(repairJSON(raw))
  }
}

async function callSemanticAi(systemPrompt, userPrompt) {
  if (isDoubaoConfigured()) {
    return callDoubaoAI(systemPrompt, userPrompt, {
      label: 'Doubao-Book-Semantic',
      timeoutMs: AI_TIMEOUT,
    })
  }
  return callDeepSeekAI(systemPrompt, userPrompt)
}

const SEMANTIC_SYSTEM = `你是 K12 教辅书内容语义分析专家。你收到的是一批 OCR 识别后的内容块（blocks），每个块已有初步的类型标注。

你的任务是对每个 block 做轻量级语义复核和角色标注，**不改变 content 内容本身**。

## 分析维度

### 1. 类型复核 (type)
确认或修正每个 block 的类型：
- knowledge: 知识点讲解、概念定义、定理公式说明
- example: 有完整题干和解答的例题（通常有"例""解"等字样）
- exercise: 练习题（通常有"练习""习题"等字样，可能只有题干无解答）
- summary: 章节总结、方法归纳、知识脉络梳理
- handwriting: 手写批注、解题思路、老师补充说明

### 2. 来源复核 (source)
- printed: 印刷内容（排版规整、正式表述）
- handwritten: 手写内容（口语化、解题过程、批注）
- 如果原始 source 已标注，且判断合理，保持不变

### 3. 教学角色 (role)
为每个 block 标注在教学流程中的角色：
- intro: 知识引入/情境创设
- explain: 概念讲解/原理说明
- demonstrate: 例题示范/解题演示
- practice: 练习巩固
- annotate: 手写批注/思路补充
- reflect: 反思维度/方法总结
- transition: 过渡衔接内容

### 4. 异常标记 (flags)
- missing_answer: 例题/练习缺少答案
- fragment: 内容碎片（过短或不完整，如只有几个字）
- type_conflict: 原始类型与内容明显不符
- duplicate: 疑似与前文重复

## 输出格式
只输出合法 JSON，不要 markdown 代码块：
{
  "blocks": [
    {
      "ref": "0.0.0",
      "type": "knowledge",
      "source": "printed",
      "role": "explain",
      "flags": []
    }
  ]
}

注意：只输出分类结果，不要输出 content。ref 必须与输入对应。
JSON 字符串内反斜杠写成双反斜杠。`

function buildSemanticPrompt(blocks) {
  return `待分析的 blocks（已有初步标注，请复核并补充角色信息）：
${JSON.stringify(blocks).slice(0, 30000)}

请按系统指令分析每个 block 的语义角色。输出 JSON。`
}

/** 将分析结果应用回章节结构 */
function applySemanticResults(chapters, analyzedBlocks) {
  const map = new Map(analyzedBlocks.map((b) => [b.ref, b]))
  return chapters.map((ch, ci) => ({
    ...ch,
    sections: (ch.sections || []).map((sec, si) => ({
      ...sec,
      blocks: (sec.blocks || []).map((b, bi) => {
        const ref = `${ci}.${si}.${bi}`
        const hit = map.get(ref)
        if (!hit) return b

        // 应用语义分析结果：更新 type 和 source，添加 role 和 flags
        const updatedType = hit.type || b.type
        const updatedSource = hit.source || b.source || (updatedType === 'handwriting' ? 'handwritten' : 'printed')
        const isHandwriting = updatedType === 'handwriting' || updatedSource === 'handwritten'

        return {
          ...b,
          type: updatedType,
          source: updatedSource,
          role: hit.role || null,
          flags: Array.isArray(hit.flags) ? hit.flags : [],
          // 更新手写样式
          style: {
            ...(b.style || {}),
            color: isHandwriting ? '#1a56db' : (b.style?.color || '#111827'),
            fontFamily: isHandwriting ? 'KaiTi, STKaiti, sans-serif' : (b.style?.fontFamily || 'Microsoft YaHei'),
          },
        }
      }),
    })),
  }))
}

/**
 * 语义分析 — 全书分块处理，只做标注不改变内容
 * @param {Object} params
 * @param {Array} params.chapters - 章节数组
 * @param {string} params.subject - 学科
 * @param {string} params.title - 书名
 * @param {string} params.grade - 年级
 * @param {string} params.level - 级别
 * @returns {Promise<{chapters: Array, stats: Object}>} 标注后的章节数组 + 统计信息
 */
export async function semanticAnalyzeBook({ chapters = [], subject, title, grade, level } = {}) {
  if (!chapters.length) return { chapters, stats: { total: 0, analyzed: 0 } }

  const all = flattenBlocks(chapters)
  if (!all.length) return { chapters, stats: { total: 0, analyzed: 0 } }

  const analyzed = []

  for (let i = 0; i < all.length; i += CHUNK_SIZE) {
    const chunk = all.slice(i, i + CHUNK_SIZE)
    try {
      const raw = await callSemanticAi(SEMANTIC_SYSTEM, buildSemanticPrompt(chunk))
      const parsed = parseSemanticJson(raw)
      if (Array.isArray(parsed.blocks)) {
        analyzed.push(...parsed.blocks)
      }
    } catch (err) {
      console.warn(
        `[bookSemantic] 第 ${i}-${i + chunk.length - 1} 批语义分析失败，保留原始标注`,
        err instanceof Error ? err.message : err,
      )
      // 失败时用原始标注兜底
      chunk.forEach((b) => {
        analyzed.push({
          ref: b.ref,
          type: b.type,
          source: b.source || (b.type === 'handwriting' ? 'handwritten' : 'printed'),
          role: null,
          flags: [],
        })
      })
    }
  }

  const result = applySemanticResults(chapters, analyzed)

  // 统计
  const stats = {
    total: all.length,
    analyzed: analyzed.length,
    byType: {},
    bySource: { printed: 0, handwritten: 0 },
    byRole: {},
    flagged: { missing_answer: 0, fragment: 0, type_conflict: 0, duplicate: 0 },
  }

  result.forEach((ch) => {
    ch.sections?.forEach((sec) => {
      sec.blocks?.forEach((b) => {
        stats.byType[b.type] = (stats.byType[b.type] || 0) + 1
        if (b.source) stats.bySource[b.source] = (stats.bySource[b.source] || 0) + 1
        if (b.role) stats.byRole[b.role] = (stats.byRole[b.role] || 0) + 1
        if (Array.isArray(b.flags)) {
          b.flags.forEach((f) => {
            if (stats.flagged[f] !== undefined) stats.flagged[f]++
          })
        }
      })
    })
  })

  console.log('[bookSemantic] 语义分析完成', stats)
  return { chapters: result, stats }
}

/**
 * 统计语义分析结果摘要（供管道报告使用）
 */
export function getSemanticSummary(stats) {
  if (!stats) return ''
  const parts = [
    `共 ${stats.total} 个 block`,
    `手写 ${stats.bySource.handwritten || 0} / 印刷 ${stats.bySource.printed || 0}`,
  ]
  if (stats.flagged.missing_answer > 0) parts.push(`${stats.flagged.missing_answer} 个缺答案`)
  if (stats.flagged.fragment > 0) parts.push(`${stats.flagged.fragment} 个碎片`)
  return parts.join('，')
}
