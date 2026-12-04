/**
 * 教辅书智能重组层 — Step 3-4 of 五步智能转化管道
 *
 * 在语义分析（Step 2）之后、排版校准（Step 5）之前执行：
 * 1. 将手写思路 block 匹配到对应的印刷题目（例题/练习）
 * 2. 按教学逻辑重排区块顺序
 *
 * 前置条件：blocks 已经过语义分析，有 type、source、role 标注
 */
import { callDoubaoAI, isDoubaoConfigured } from '../doubaoClient.js'
import { callDeepSeekAI, extractJson } from '../deepseekClient.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'
import { cleanOverEscapedLatex } from './bookDocxClean.js'

const MAX_CHAPTER_TOKENS = 24000
const AI_TIMEOUT = 180000

function newId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

function truncateContent(text, maxLen = 3000) {
  const s = String(text || '')
  return s.length > maxLen ? s.slice(0, maxLen) + '\n…（截断）' : s
}

function flattenChapter(chapter) {
  const blocks = []
  chapter.sections?.forEach((sec, si) => {
    sec.blocks?.forEach((b, bi) => {
      blocks.push({
        ref: `${si}.${bi}`,
        sectionTitle: sec.title || '',
        type: b.type || 'knowledge',
        source: b.source || (b.type === 'handwriting' ? 'handwritten' : 'printed'),
        role: b.role || null,
        title: b.title || '',
        content: truncateContent(b.content, 3000),
      })
    })
  })
  return blocks
}

function parseRestructureJson(raw) {
  try {
    return JSON.parse(extractJson(raw))
  } catch {
    return JSON.parse(repairJSON(raw))
  }
}

async function callRestructureAi(systemPrompt, userPrompt) {
  if (isDoubaoConfigured()) {
    return callDoubaoAI(systemPrompt, userPrompt, {
      label: 'Doubao-Book-Restructure',
      timeoutMs: AI_TIMEOUT,
    })
  }
  return callDeepSeekAI(systemPrompt, userPrompt)
}

const RESTRUCTURE_SYSTEM = `你是 K12 教辅书智能重组专家。你收到的是已经过语义分析的章节内容，每个 block 已标注 type（knowledge/example/exercise/summary/handwriting）和 source（printed/handwritten）。

你的核心任务只有两个：

## 1. 手写思路匹配
- 找到所有 type="handwriting" 或 source="handwritten" 的 block
- 根据内容关联性，将每个手写 block 匹配到它对应的印刷题目（example 或 exercise）
- 匹配依据：手写内容讨论的题目/知识点与哪个印刷题目的题干最相关
- 匹配后，手写 block 紧跟在对应题目 block 之后
- 如果无法确定对应哪道题，放在该 section 末尾

## 2. 教学结构重排
每个 section 内的 blocks 按以下教学顺序排列：
  knowledge（知识点讲解）→ example（例题）→ handwriting（对应手写思路）→ exercise（练习）→ handwriting（对应手写思路）→ summary（总结反思）

规则：
- 手写思路必须紧跟其对应的题目
- 如果原始结构已经合理，保持不变
- 可以在 section 间移动 block（如某个手写思路实际属于上一节的题目）

## 3. 保留原则
- 绝对不丢失任何原始内容，所有文字必须完整保留
- 不编造新内容，不修改 content 文字
- 数学公式保持 LaTeX 格式（$...$ 和 $$...$$）
- 不合并内容（除非完全重复）

## 4. 输出格式
只输出合法 JSON，不要 markdown 代码块：
{
  "sections": [
    {
      "title": "小节标题",
      "blocks": [
        {
          "ref": "0.0",
          "type": "knowledge|example|exercise|handwriting|summary",
          "title": "区块标题",
          "content": "正文内容（保持原文不变，保留 LaTeX）"
        }
      ]
    }
  ]
}

ref 字段对应输入中的 ref，用于追踪来源。如果 block 移动到了其他 section，ref 仍保持原值。
type 为 "handwriting" 的 block，content 必须以【手写思路】开头。
不要修改 content 的实质内容，只做位置重排。
JSON 字符串内反斜杠写成双反斜杠（如 \\\\frac）。`

function buildRestructurePrompt(chapter, meta) {
  const blocks = flattenChapter(chapter)
  return `元信息：${JSON.stringify({ title: meta.title, subject: meta.subject, grade: meta.grade, level: meta.level })}

章节标题：${chapter.title || '未命名章节'}

待重组的 blocks（已过语义分析，含 type/source/role 标注）：
${JSON.stringify(blocks).slice(0, MAX_CHAPTER_TOKENS)}

请按系统指令进行手写思路匹配和教学顺序重排。注意：
- type="handwriting" 或 source="handwritten" 的 block 是手写内容，需要匹配到对应题目
- 不要修改 content 内容，只做位置重排
- 输出 JSON。`
}

function applyRestructuredChapter(originalChapter, restructured) {
  if (!restructured?.sections || !Array.isArray(restructured.sections)) {
    return originalChapter
  }

  // 建立 ref → original block 的映射，用于查找原始语义信息
  const originalBlockMap = new Map()
  ;(originalChapter.sections || []).forEach((sec, si) => {
    ;(sec.blocks || []).forEach((b, bi) => {
      originalBlockMap.set(`${si}.${bi}`, b)
    })
  })

  return {
    ...originalChapter,
    sections: restructured.sections.map((newSec, si) => {
      const origSec = originalChapter.sections?.[si] || {}
      return {
        id: origSec.id || newId('sec'),
        title: newSec.title || origSec.title || `第${si + 1}节`,
        blocks: (newSec.blocks || []).map((b, bi) => {
          const content = cleanOverEscapedLatex(b.content || '')
          // 从 ref 查找原始 block，保留语义信息
          const origBlock = originalBlockMap.get(b.ref) || {}
          const type = b.type || origBlock.type || 'knowledge'
          const source = origBlock.source || (type === 'handwriting' ? 'handwritten' : 'printed')
          const isHandwriting = type === 'handwriting' || source === 'handwritten'

          return {
            id: newId('blk'),
            type,
            source,
            role: origBlock.role || null,
            flags: origBlock.flags || [],
            title: b.title || `内容 ${bi + 1}`,
            content,
            style: {
              fontSize: origBlock.style?.fontSize ?? 14,
              color: isHandwriting ? '#1a56db' : '#111827',
              fontFamily: isHandwriting ? 'KaiTi, STKaiti, sans-serif' : 'Microsoft YaHei',
            },
            missingAnswer: origBlock.missingAnswer ?? (type === 'example' || type === 'exercise'),
            sourceRefs: b.ref || '',
          }
        }),
      }
    }),
  }
}

/**
 * 智能重组 — 逐章处理，全局语义分析
 * @param {Object} params
 * @param {Array} params.chapters - 章节数组
 * @param {string} params.subject - 学科
 * @param {string} params.title - 书名
 * @param {string} params.grade - 年级
 * @param {string} params.level - 级别
 * @returns {Promise<Array>} 重组后的章节数组
 */
export async function intelligentRestructureWithAi({
  chapters = [],
  subject,
  title,
  grade,
  level,
} = {}) {
  if (!chapters.length) return chapters

  const meta = { subject, title, grade, level }
  const result = []

  for (const chapter of chapters) {
    const blockCount = chapter.sections?.reduce((n, s) => n + (s.blocks?.length || 0), 0) || 0
    if (blockCount === 0) {
      result.push(chapter)
      continue
    }

    try {
      const userPrompt = buildRestructurePrompt(chapter, meta)
      const raw = await callRestructureAi(RESTRUCTURE_SYSTEM, userPrompt)
      const parsed = parseRestructureJson(raw)
      const restructured = applyRestructuredChapter(chapter, parsed)
      result.push(restructured)
    } catch (err) {
      console.warn(
        `[bookRestructure] 章节"${chapter.title}"重组失败，保留原始结构`,
        err instanceof Error ? err.message : err,
      )
      result.push(chapter)
    }
  }

  return result
}

/**
 * 统计重组结果中的手写内容数量
 */
export function countHandwritingBlocks(chapters = []) {
  let count = 0
  chapters.forEach((ch) => {
    ch.sections?.forEach((sec) => {
      sec.blocks?.forEach((b) => {
        if (b.type === 'handwriting' || (b.content || '').includes('【手写思路】')) {
          count++
        }
      })
    })
  })
  return count
}
