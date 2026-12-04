/**
 * 无损解析引擎 · Node 封装
 *
 * 底层：Python lossless_engine.py（OOXML 直读 + MathType MTEF→LaTeX + 版面图片对齐）
 * 输出：完整 Tiptap JSON（文字 + $LaTeX$ 公式 + 例题结构 + 配图），零正文丢失。
 *
 * 设计铁律：
 *   - 不再经过 mammoth（丢表格/公式）与 AI 结构化（5 处吞正文）。
 *   - 公式失败绝不静默丢弃，显式标记【公式待补】并计入 stats。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 生产：/var/teacher-api/server/teacher/textbook/ → 引擎放同级 lossless_rebuild/
const ENGINE_DIR = process.env.LOSSLESS_ENGINE_DIR
  || path.resolve(HERE, '../../../lossless_rebuild')
const ENGINE_PY = path.join(ENGINE_DIR, 'lossless_engine.py')
const PY = process.env.CV_PYTHON || process.env.LOSSLESS_PYTHON || 'python3'

/**
 * @param {Buffer} buffer DOCX 二进制
 * @param {{fileName?:string, saveAssetsDir?:string}} opts
 * @returns {{tiptap, stats, assets, assetDir}}
 */
/** 引擎内部节点名 → 前端 Tiptap Block 模型节点名（严格对齐，不含自定义中间态）。 */
function normalizeTiptap(doc) {
  const walk = (node) => {
    if (!node || typeof node !== 'object') return node
    if (node.type === 'inlineMath') node.type = 'mathInline'
    if (Array.isArray(node.content)) node.content.forEach(walk)
    return node
  }
  return walk(doc)
}

export function parseLossless(buffer, opts = {}) {
  // 临时 docx 放系统 tmp（任何运行用户都可写），避免引擎目录属主限制
  const tmp = path.join(os.tmpdir(), `_lossless_${Date.now()}_${Math.random().toString(36).slice(2)}.docx`)
  fs.writeFileSync(tmp, buffer)
  try {
    const input = JSON.stringify({ command: 'parse', docx_path: tmp, include_images: true })
    const r = spawnSync(PY, [ENGINE_PY], {
      input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 180000,
      cwd: ENGINE_DIR,
    })
    if (r.error) throw r.error
    if (r.status !== 0) throw new Error(`引擎异常退出(${r.status}): ${(r.stderr || '').slice(-800)}`)
    const out = JSON.parse(r.stdout)
    if (!out.ok) throw new Error(out.error || '无损解析失败')

    // 图片落盘（若指定目录）
    let assetDir = ''
    if (opts.saveAssetsDir) {
      fs.mkdirSync(opts.saveAssetsDir, { recursive: true })
      for (const [name, b64] of Object.entries(out.assets || {})) {
        fs.writeFileSync(path.join(opts.saveAssetsDir, name), Buffer.from(b64, 'base64'))
      }
      assetDir = opts.saveAssetsDir
    }
    const tiptap = normalizeTiptap(out.tiptap)
    return {
      tiptap,
      tiptapJson: JSON.stringify(tiptap),
      stats: out.stats,
      assets: out.assets || {},
      assetDir,
    }
  } finally {
    try { fs.unlinkSync(tmp) } catch {}
  }
}

/**
 * Tiptap doc → 兼容 TextbookDoc（让现有 Markdown/Word 导出链路可用）。
 * 公式以 $...$ 透传，图片以 markdown 引用，例题落为 example block。
 */
export function tiptapToTextbookDoc(tiptap, meta = {}) {
  const chapters = []
  let chapter = null
  let topic = null
  // Markdown 导出用本地真实路径（pandoc 能嵌入）；Tiptap 保留 URL 供前端预览
  const assetDir = meta.assetDir || ''
  const imgMdPath = (name) => (assetDir ? path.join(assetDir, name) : `/api/textbook-assets/${name}`)

  const flushTopic = () => {
    if (!topic) return
    if (!chapter) {
      chapter = { id: 'ch_01', title: '正文', sections: [{ id: 'sec_01_01', title: '正文', topics: [] }] }
      chapters.push(chapter)
    }
    if (!chapter.sections.length) chapter.sections.push({ id: `sec_${String(chapters.length).padStart(2,'0')}_01`, title: '正文', topics: [] })
    chapter.sections[chapter.sections.length - 1].topics.push(topic)
    topic = null
  }

  const inlineToMd = (content = []) => content.map((n) => {
    if (n.type === 'text') return n.text
    if (n.type === 'inlineMath' || n.type === 'mathInline') {
      // MTEF 返回的 latex 不带 $，必须包裹成 $...$ 才能让 pandoc 转原生 OMML
      let tex = String(n.attrs.latex || '').trim().replace(/^\$+|\$+$/g, '')
      if (!tex) return ''
      return `$${tex}$`
    }
    return ''
  }).join('')

  for (const node of tiptap.content || []) {
    if (node.type === 'heading') {
      const level = Number(node.attrs?.level) || 2
      if (level >= 3) {
        // 小节标题：挂到当前章的 section，不新建章、不吞正文
        if (!chapter) {
          chapter = { id: 'ch_01', title: '正文', sections: [] }
          chapters.push(chapter)
        }
        if (!chapter.sections.length) chapter.sections.push({ id: `sec_${String(chapters.length).padStart(2, '0')}_01`, title: '正文', topics: [] })
        flushTopic()
        chapter.sections.push({
          id: `sec_${String(chapters.length).padStart(2, '0')}_${String(chapter.sections.length + 1).padStart(2, '0')}`,
          title: inlineToMd(node.content) || '未命名小节', topics: [],
        })
        continue
      }
      flushTopic()
      chapter = {
        id: `ch_${String(chapters.length + 1).padStart(2, '0')}`,
        title: inlineToMd(node.content) || '未命名章节',
        sections: [],
      }
      chapters.push(chapter)
      continue
    }
    if (node.type === 'exampleContainer') {
      if (!topic) topic = { id: `tp_${chapters.length + 1}_${String((chapter?.sections?.[0]?.topics?.length || 0) + 1).padStart(2,'0')}`, title: '', children: [], blocks: [] }
      const q = node.content?.find((c) => c.type === 'paragraph')
      const imgs = node.content?.filter((c) => c.type === 'image') || []
      const subqs = node.content?.filter((c) => c.type === 'paragraph' && c.attrs?.subQuestion) || []
      let stem = inlineToMd(q?.content)
      stem += subqs.map((s) => `\n\n${inlineToMd(s.content)}`).join('')
      stem += imgs.map((im) => `\n\n![配图](${imgMdPath(path.basename(im.attrs.src))})`).join('')
      topic.blocks.push({
        id: `blk_${topic.blocks.length + 1}`,
        type: 'example',
        question: {
          id: `q_ex_${topic.blocks.length + 1}`,
          stem, qtype: 'solution', options: [], answer: '', analysis: '',
          knowledgePoints: [], tags: [], difficulty: 3, missingAnswer: true,
          label: node.attrs?.label || '',
        },
      })
      continue
    }
    if (node.type === 'image') {
      if (!topic) topic = { id: `tp_img_${Date.now()}`, title: '', children: [], blocks: [] }
      topic.blocks.push({ id: `blk_img_${topic.blocks.length + 1}`, type: 'knowledge', markdown: `![配图](${imgMdPath(path.basename(node.attrs.src))})` })
      continue
    }
    if (node.type === 'paragraph') {
      if (!topic) topic = { id: `tp_p_${Date.now()}`, title: '', children: [], blocks: [] }
      topic.blocks.push({ id: `blk_${topic.blocks.length + 1}`, type: 'knowledge', markdown: inlineToMd(node.content) })
    }
  }
  flushTopic()

  return {
    schemaVersion: '1.0',
    meta: {
      title: meta.title || '教辅讲义', grade: meta.grade || '', subject: meta.subject || '数学',
      level: '提高', teacherId: meta.teacherId || '',
      source: { fileName: meta.fileName || '', importedAt: new Date().toISOString() },
      cover: { subtitle: `${meta.grade || ''} · 专题讲义` }, layoutTemplate: 'knowledge-example',
    },
    preface: '', chapters, exercises: [], answerKey: [],
    tiptap, // 完整无损结构随 doc 一并落库，前端/导出可直接取用
    build: { stages: ['lossless-parse'], completedAt: new Date().toISOString() },
  }
}
