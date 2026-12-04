/**
 * 辅导书 OCR — 豆包视觉识别 + 结构化章节
 */
import { callDoubaoAI, isDoubaoConfigured } from '../doubaoClient.js'
import { extractJson } from '../deepseekClient.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'
import { ocrPageImagesWithDoubao } from './handoutDoubaoOcr.js'
import { formatBookLayoutWithAi } from './bookFormatAi.js'

function requireDoubaoOcr() {
  if (!isDoubaoConfigured()) {
    throw new Error(
      '豆包 OCR 未就绪：请在 .env.local 配置 DOUBAO_API_KEY 与 DOUBAO_VISION_MODEL（ep- 推理接入点 ID）',
    )
  }
}

function normalizeBookShape(data, meta = {}) {
  if (data && typeof data === 'object') {
    const obj = { ...data }
    if (!Array.isArray(obj.chapters) && Array.isArray(obj.modules)) {
      obj.chapters = null
    }
    return obj
  }
  throw new Error('辅导书结构化结果格式无效')
}

function fallbackBookFromOcr(ocrText, meta = {}) {
  return {
    version: '1.0',
    source: 'doubao-vision',
    title: meta.title || 'OCR 导入辅导书',
    grade: meta.grade || '',
    level: meta.level || '基础',
    rawText: ocrText,
  }
}

function parseStructureJson(raw, meta = {}) {
  try {
    return normalizeBookShape(JSON.parse(extractJson(raw)), meta)
  } catch (firstErr) {
    try {
      const repaired = repairJSON(raw)
      return normalizeBookShape(repaired, meta)
    } catch (repairErr) {
      console.warn('[bookOcr] JSON 结构化失败，使用 OCR 原文兜底', {
        first: firstErr instanceof Error ? firstErr.message : firstErr,
        repair: repairErr instanceof Error ? repairErr.message : repairErr,
      })
      return fallbackBookFromOcr(meta._ocrText || '', meta)
    }
  }
}

/**
 * 三段式结构兜底校验：AI 偶发漏掉约束时，由代码强制归位。
 * - 非例题的「总结/小结/方法归纳」若被误标为 example → 改判 summary
 * - 保留题干的 example 若缺三段 → 补齐空段标题，提示老师补写
 */
function enforceExampleStructure(data) {
  const SUMMARY_WORDS = /我的总结|小结|归纳|方法总结|解题心得|易错点归纳|规律总结/
  const SEG = ['【思路分析】', '【详细解答】', '【易错总结】']
  if (!data?.chapters?.length) return data
  for (const ch of data.chapters) {
    for (const sec of ch.sections || []) {
      for (const b of sec.blocks || []) {
        const text = String(b.content || '')
        if (b.type === 'example' && SUMMARY_WORDS.test(text) && text.length < 200 && !SEG.every((s) => text.includes(s))) {
          b.type = 'summary'   // 纯总结文字不得冒充例题
          continue
        }
        if (b.type === 'example') {
          let next = text
          for (const seg of SEG) if (!next.includes(seg)) next = next ? `${next}\n${seg}（待补充）` : `${seg}（待补充）`
          b.content = next
        }
      }
    }
  }
  return data
}

/** 将 OCR 文本结构化为辅导书 JSON */
export async function structureBookOcrToJson(ocrText, meta = {}) {
  requireDoubaoOcr()
  const prompt = `你是 K12 教辅辅导书整理专家。将以下豆包视觉 OCR 结果整理为辅导书 JSON。

元信息：${JSON.stringify({ title: meta.title, subject: meta.subject, grade: meta.grade, level: meta.level })}

OCR 原文（含 [手写]/[印刷] 来源标签、[题目]/[解答]/[板书] 区域标签与 LaTeX）：
${ocrText.slice(0, 14000)}

只输出 JSON（不要 markdown）：
{
  "version": "1.0",
  "source": "doubao-vision",
  "title": "辅导书书名",
  "grade": "年级",
  "level": "基础|提高|竞赛",
  "foreword": "前言（若 OCR 中有则提取，否则空字符串）",
  "epilogue": "后记（若 OCR 中有则提取，否则空字符串）",
  "chapters": [
    {
      "title": "第X章 章节名",
      "sections": [
        {
          "title": "第X节 小节名",
          "blocks": [
            {
              "type": "knowledge|example|exercise|summary|handwriting",
              "source": "printed|handwritten",
              "title": "块标题",
              "content": "正文（保留 LaTeX 与区域标签）",
              "answer": "答案或空字符串",
              "hasAnswer": true
            }
          ]
        }
      ]
    }
  ]
}

规则：
- 按 OCR 中的章节/标题自然分段；若无明确章节则按「题目N」每题一节
- [板书]/知识点讲解 → type=knowledge
- [题目] 例题 → type=example；练习题 → type=exercise
- 章节总结、作者手写的「我的总结/小结/归纳/方法总结」 → type=summary（**绝不能当作例题**）
- **例题三段式强约束（非常重要）**：
  - 每个 type=example 的 block，content 必须且只能包含以下三段，顺序固定：
    【思路分析】...\n【详细解答】...\n【易错总结】...
  - 若 OCR 中该题只有题干+答案、没有完整解析，也要按三段补全（思路分析写切入角度，详细解答写完整步骤，易错总结写该题特有陷阱）
  - **禁止**把「总结/小结/方法归纳/解题心得」类文字塞进 example 的 content；这类内容必须单独作为 type=summary 的 block
  - 判断准绳：一段文字若脱离具体题目仍然成立（如"立体几何翻折要注意不变量"），它是 summary，不是 example
- **来源判断规则**（非常重要）：
  - OCR 文本中标注了 [手写] 的内容 → source="handwritten"，type="handwriting"
  - OCR 文本中标注了 [印刷] 的内容 → source="printed"，type 保持原有分类（knowledge/example/exercise/summary）
  - 如果 OCR 文本未明确标注来源，根据内容特征判断：笔迹口语化、解题过程 → handwritten；排版规整、题干知识点 → printed
- handwritten 的 block，content 开头添加【手写思路】标签
- 无答案则 hasAnswer=false
- content 必须用 $...$ 包裹行内公式，$$...$$ 包裹独立公式
- 原样保留 OCR 中的 [FIGURE:页码:x,y,w,h|题:题干开头] 图形标记（含「|题:」归属），不要删除或改写；图形必须留在其所属题目对应的 block 内
- 保留 content 中已有的 <img> 图形标签
- [题目]、[解答] 标签单独成行；解答步骤之间换行
- JSON 字符串内的反斜杠必须写成双反斜杠（如 \\\\frac），确保输出合法 JSON`

  const raw = await callDoubaoAI('只输出合法 JSON，不要 markdown 包裹', prompt, {
    label: 'Doubao-Book-Structure',
    timeoutMs: 120000,
  })
  return enforceExampleStructure(parseStructureJson(raw, { ...meta, _ocrText: ocrText }))
}

/** 完整 OCR 流程：图片 → 豆包识别 → 结构化 → AI 排版校准 */
export async function processBookOcrImages(pageImages, meta = {}) {
  if (!pageImages?.length) throw new Error('请提供 pageImages')
  const { ocrText, provider } = await ocrPageImagesWithDoubao(pageImages, { profile: 'book' })
  let bookJson = await structureBookOcrToJson(ocrText, meta)
  bookJson = { ...bookJson, ocrText }

  // 导入 bookImport 做初步转换后由 format 处理 — 在 ocrService 中调用 format
  return { ocrText, bookJson, provider, needsFormat: true }
}
