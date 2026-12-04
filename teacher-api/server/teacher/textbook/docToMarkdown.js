/**
 * TextbookDoc JSON → Markdown 序列化（供 8803 report-docx 转 Word）
 *
 * 核心：公式原样透传 $...$ / $$...$$，Pandoc --from markdown+tex_math_dollars
 * 会把它们转成 Word 原生 OMML（可双击编辑），这正是第一版的硬要求。
 */

function qtypeLabel(t) {
  return { single: '单选题', multiple: '多选题', blank: '填空题', solution: '解答题' }[t] || '题目'
}

function renderQuestion(q, withAnswer = true) {
  const out = []
  out.push(`**【${qtypeLabel(q.qtype)}】${String(q.stem || '').trim()}**`)
  if (Array.isArray(q.options) && q.options.length) {
    for (const o of q.options) out.push(`- ${o.key}. ${o.text || ''}`)
  }
  if (q.knowledgePoints?.length) out.push(`> 考点：${q.knowledgePoints.join('、')}`)
  if (withAnswer) {
    if (q.answer) out.push(`**答案：** ${q.answer}`)
    else out.push(`> 答案：待补充`)
    if (q.analysis) out.push(`**解析：**\n\n${q.analysis}`)
    if (q.summary) out.push(`> **点睛评析**：${String(q.summary).trim()}`)
  }
  out.push('')
  return out.join('\n')
}

function renderBlock(b) {
  if (b.type === 'knowledge' || b.type === 'summary') {
    const title = b.title ? `#### ${b.title}\n\n` : ''
    return `${title}${b.markdown || ''}\n\n`
  }
  if (b.type === 'example') {
    const q = b.question || {}
    return `#### 例题\n\n${renderQuestion(q, true)}\n`
  }
  // 【兜底】未知 type（outline/toc/例题/中文标注等）一律导出原文，绝不静默丢弃正文
  const raw = b.markdown ?? b.content ?? b.stem ?? (typeof b.text === 'string' ? b.text : '')
  if (raw) return `${String(raw)}\n\n`
  if (b.question) return `#### 例题\n\n${renderQuestion(b.question, true)}\n`
  return ''
}

function renderTopic(topic, depth = 0) {
  const out = []
  const h = '#'.repeat(Math.min(6, 4 + depth))
  if (topic.title) out.push(`${h} ${topic.title}\n`)
  for (const b of topic.blocks || []) out.push(renderBlock(b))
  for (const child of topic.children || []) out.push(renderTopic(child, depth + 1))
  return out.join('\n')
}

/** 正文 Markdown（讲解 + 例题，不含课后练习） */
export function docToBodyMarkdown(doc) {
  const out = []
  if (doc.preface) out.push(`## 前言\n\n${doc.preface}\n`)
  for (const ch of doc.chapters || []) {
    out.push(`# ${ch.title}\n`)
    if (ch.summary) out.push(`> ${ch.summary}\n`)
    for (const sec of ch.sections || []) {
      out.push(`## ${sec.title}\n`)
      for (const tp of sec.topics || []) out.push(renderTopic(tp))
    }
  }
  return out.join('\n\n').replace(/\n{4,}/g, '\n\n\n')
}

/** 练习册 Markdown（与正文分离，默认不含答案） */
export function docToExerciseMarkdown(doc, { withAnswers = false } = {}) {
  const list = doc.exercises || []
  if (!list.length) return ''
  const out = ['# 课后练习\n']
  list.forEach((q, i) => out.push(`**${i + 1}.** ${renderQuestion(q, withAnswers)}`))
  return out.join('\n\n')
}

/** 8803 需要的 layout：封面 + 目录 */
export function docToLayout(doc) {
  const m = doc.meta || {}
  const toc = (doc.chapters || []).map((c) => ({
    title: c.title,
    sub: (c.sections || []).map((s) => s.title).join(' · '),
  }))
  return {
    cover: {
      title: m.title || '教辅讲义',
      subtitle: m.cover?.subtitle || `${m.grade || ''} ${m.subject || ''}`,
      meta: [
        ['年级', m.grade || '—'],
        ['学科', m.subject || '数学'],
        ['层次', m.level || '基础'],
      ],
      footer: m.cover?.teacherName ? `编写：${m.cover.teacherName}` : '华祺云师AI · 教辅书自动生成',
    },
    toc,
    header: { left: m.title || '教辅讲义', right: m.grade || '' },
    footer: '',
  }
}

/** 完整导出 Markdown = 正文 + 练习册（可选答案） */
export function docToFullMarkdown(doc, { withExerciseAnswers = false } = {}) {
  const parts = [docToBodyMarkdown(doc)]
  const ex = docToExerciseMarkdown(doc, { withAnswers: withExerciseAnswers })
  if (ex) parts.push(ex)
  return parts.join('\n\n---\n\n')
}
