/**
 * 组卷导出引擎 V2：真正消费下载弹窗的每一项设置
 *
 * - answerPosition：卷尾 / 题后 / 不显示
 * - 解析内容：解析 / 知识点 / 视频二维码（二维码由内部 qrCode 内核生成）
 * - 纸张：A4 / A3；字号：五号 / 小四
 * - 输出：Word（原生 OMML 公式）或 PDF（KaTeX 矢量公式）
 *
 * 生成过程复用试卷工具箱的 Markdown → 渲染管线，避免两套排版各说各话。
 */
import JSZip from 'jszip'
import { generateStructuredPaperPdf } from './structuredPdf.js'
import { buildStructuredDocx } from './imageToWord.js'
import { generateQrDataUrl, videoLinkForQuestion } from './qrCode.js'

const TYPE_LABELS = {
  选择题: '单项选择题',
  单选题: '单项选择题',
  多选题: '多项选择题',
  填空题: '填空题',
  解答题: '解答题',
  计算题: '解答题',
  证明题: '解答题',
}

function line(value) {
  return String(value == null ? '' : value).replace(/\r/g, '').trim()
}

/** 题干/解析里的原始 <img> 抽取成独立图形资源，避免 Pandoc 把它当纯文本或丢掉 */
const QUESTION_IMG_RE = /<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi
function extractQuestionFigures(text, figures, seqRef) {
  return String(text || '').replace(QUESTION_IMG_RE, (tag, src) => {
    const id = `qfig_${seqRef.n += 1}`
    const wm = /\bwidth=["'](\d+)["']/i.exec(tag)
    const hm = /\bheight=["'](\d+)["']/i.exec(tag)
    figures.push({
      id,
      dataUrl: src,
      caption: '题图',
      source: 'question',
      ...(wm ? { width: Number(wm[1]) } : {}),
      ...(hm ? { height: Number(hm[1]) } : {}),
    })
    // 占位符独占段落，Word 注入时才能整段替换为 wp:inline 图片
    return `\n\n[[FIG:${id}]]\n\n`
  })
}

function safeHalfPoints(fontSize) {
  return String(fontSize) === '五号' ? 21 : 24 // 五号 10.5pt / 小四 12pt
}

/** 按 section 展平所有题目，保留全局编号 */
function flattenQuestions(sections) {
  const out = []
  for (const sec of sections || []) {
    for (const q of sec?.questions || []) {
      out.push({ section: sec, question: q })
    }
  }
  return out
}

/**
 * 部分题库题把 A/B/C/D 选项也塞进了题干正文，导出会与 options 数组重复。
 * 只剥离位于题干后半段的连续选项串，避免误删「设 A、B、C、D 四点」这类叙述。
 */
function stripInlineOptions(stem) {
  const s = String(stem || '')
  const m = s.match(/\n?\s*A\s*[.．、][\s\S]{0,600}?B\s*[.．、][\s\S]{0,600}?C\s*[.．、][\s\S]{0,600}?D\s*[.．、]/)
  if (!m || typeof m.index !== 'number') return s
  if (m.index < s.length * 0.35) return s
  return s.slice(0, m.index).trim()
}

function sectionHeading(sec, index) {
  const raw = line(sec?.title)
  if (raw) return raw
  const label = TYPE_LABELS[sec?.question_type] || line(sec?.question_type) || '题目'
  return `${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][index - 1] || index}、${label}`
}

/** 试卷页眉：2026年11月30日 数学作业（按北京时间） */
function examHeaderText(subject) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(new Date())
  const pick = (t) => parts.find((p) => p.type === t)?.value || ''
  const date = `${pick('year')}年${pick('month')}月${pick('day')}日`
  return `${date} ${line(subject) || '数学'}作业`
}

/** 生成一份带答案/解析/二维码占位的 Markdown + 图形资源 */
export async function buildExamExportContent(payload = {}, { wordMode = false } = {}) {
  const dl = payload.download || {}
  const answerPos = ['卷尾', '题后', '不显示'].includes(dl.answerPosition) ? dl.answerPosition : '卷尾'
  const includeAnalysis = dl.includeAnalysis !== false
  const includeKnowledge = dl.includeKnowledgePoint === true
  const includeQr = dl.includeVideoQr === true
  const meta = payload.meta || {}
  const sections = Array.isArray(payload.sections) ? payload.sections : []
  const flat = flattenQuestions(sections)

  const md = []
  const figures = []
  md.push(`# ${line(payload.title) || '试卷'}`)
  const infoBits = []
  if (meta.subject) infoBits.push(line(meta.subject))
  if (meta.grade) infoBits.push(line(meta.grade))
  if (meta.duration) infoBits.push(`考试时间 ${meta.duration} 分钟`)
  if (meta.totalScore) infoBits.push(`满分 ${meta.totalScore} 分`)
  if (infoBits.length) md.push(infoBits.join('  ·  '))
  if (wordMode) {
    // Word：交给 8803 服务替换为「四列均分填空表 + 密封线」的 OOXML 卷头
    md.push('[[EXAM_HEADER]]')
  } else {
    md.push('学校：____________　姓名：____________　班级：____________　考号：____________')
  }
  md.push('')

  const answerLines = []
  let qrCount = 0
  const seqRef = { n: 0 }

  for (const [si, sec] of sections.entries()) {
    md.push(`## ${sectionHeading(sec, si + 1)}`)
    for (const q of sec?.questions || []) {
      const number = q.number ?? (flat.indexOf(flat.find((x) => x.question === q)) + 1)
      const options = Array.isArray(q.options) ? q.options : []
      const stemText = extractQuestionFigures(
        options.length ? stripInlineOptions(line(q.content)) : line(q.content),
        figures,
        seqRef,
      )
      md.push(`${number}. ${stemText || '（题干缺失）'}`)
      const optionText = (oi) => `${String.fromCharCode(65 + oi)}. ${line(options[oi]).replace(/^[A-Ha-h]\s*[.．、]\s*/, '')}`
      if (wordMode) {
        // Word：用两列表格锁定 A/B、C/D 的对齐关系（Pandoc → 原生 Word 表格）
        if (options.length) {
          md.push('', '| | |', '|---|---|')
          for (let oi = 0; oi < options.length; oi += 2) {
            md.push(`| ${optionText(oi)} | ${oi + 1 < options.length ? optionText(oi + 1) : ''} |`)
          }
          md.push('')
        }
      } else {
        // PDF：连续选项行由 markdownCleaner 转成 Grid，自动 2/4 列横排
        for (let oi = 0; oi < options.length; oi++) md.push(optionText(oi))
      }

      if (answerPos === '不显示') continue
      const figureTokens = []
      // 行首 (1) (2) 会被 Pandoc 当成有序列表，导致解析段落丢失 Analysis 样式；
      // 统一改用中文全角括号（也更符合中文试卷排版）。
      const normalizeDetail = (t) => String(t || '').replace(/^\((\d+)\)/gm, '（$1）')
      const answerBody = line(q.answer)
        ? extractQuestionFigures(normalizeDetail(line(q.answer)), figures, seqRef)
        : ''
      const analysisBody = includeAnalysis && line(q.analysis)
        ? extractQuestionFigures(normalizeDetail(line(q.analysis)), figures, seqRef)
        : ''
      const knowledgeBody = includeKnowledge && line(q.knowledge_point)
        ? line(q.knowledge_point)
        : ''

      // 对标学科网：【答案】加粗独占一行；【解析】加粗独占一行，正文另起一段并套
      // Analysis 样式（浅灰底纹 + 左缩进），让老师一眼区分原题与解析。
      const detailBlocks = []
      if (answerBody) detailBlocks.push(`**【答案】** ${answerBody}`)
      if (analysisBody) {
        detailBlocks.push('', '**【解析】**', '', '::: {custom-style="Analysis"}', '', analysisBody, '', ':::')
      }
      if (knowledgeBody) detailBlocks.push('', `**【知识点】** ${knowledgeBody}`)

      if (includeQr && (q.id || q.content_md5 || line(q.content))) {
        const url = line(q.videoUrl) || videoLinkForQuestion(q.id || q.content_md5 || `${number}:${line(q.content).slice(0, 40)}`)
        const figId = `qr_${si + 1}_${number}`
        const dataUrl = await generateQrDataUrl(url, { pixels: 300 })
        figures.push({ id: figId, dataUrl, caption: `第 ${number} 题解析视频`, width: 1, height: 1, source: 'qr' })
        // ★ 占位符必须独占一段：Word 注入时会替换整个段落，同段的答案文字会被吞掉
        figureTokens.push(`[[FIG:${figId}]]`, '', '（扫码观看本题视频解析）')
        qrCount++
      }

      if (answerPos === '题后') {
        if (detailBlocks.length) md.push('', ...detailBlocks)
        if (figureTokens.length) md.push('', ...figureTokens, '')
      } else if (answerPos === '卷尾') {
        if (detailBlocks.length) {
          // 题号与【答案】同行，避免“5.”独占一行留下大片空白
          answerLines.push('', `**${number}.** ${detailBlocks[0]}`, ...detailBlocks.slice(1))
        }
        if (figureTokens.length) answerLines.push('', ...figureTokens, '')
      }
    }
    md.push('')
  }

  if (answerPos === '卷尾' && answerLines.length) {
    md.push('## 参考答案与解析')
    md.push(...answerLines)
  }

  return {
    markdown: md.join('\n'),
    figures,
    answerPosition: answerPos,
    qrCount,
    questionCount: flat.length,
  }
}

/** Word：按字号设置改写 w:sz / w:szCs（只改字号，不动 OMML 结构）；同时返回真实公式数 */
async function applyFontSize(buffer, fontSize) {
  const halfPoints = safeHalfPoints(fontSize)
  if (!buffer) return { buffer, formulaCount: 0 }
  const zip = await JSZip.loadAsync(buffer)
  let formulaCount = 0
  for (const name of ['word/document.xml', 'word/styles.xml']) {
    const file = zip.file(name)
    if (!file) continue
    let xml = await file.async('string')
    if (name === 'word/document.xml') formulaCount = (xml.match(/<m:oMath\b/g) || []).length
    xml = xml.replace(/(<w:sz(?:Cs)?\s+w:val=")\d+("\s*\/>)/g, `$1${halfPoints}$2`)
    zip.file(name, xml)
  }
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), formulaCount }
}

/**
 * 导出二进制文件
 * @returns {Promise<{buffer:Buffer,mime:string,filename:string,formulaCount:number,qrCount:number,answerPosition:string}>}
 */
export async function exportExamDocumentV2(payload = {}) {
  const dl = payload.download || {}
  const title = line(payload.title) || '试卷'
  const safeTitle = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
  const format = String(dl.format || '').toLowerCase() === 'pdf' ? 'pdf' : 'docx'
  // Word 需要每个选项独立成段；PDF 需要连续选项行才能走 Grid 横排
  const content = await buildExamExportContent(payload, { wordMode: format === 'docx' })

  if (format === 'pdf') {
    const buffer = await generateStructuredPaperPdf({
      markdown: content.markdown,
      figures: content.figures,
      title,
      paperSize: dl.paperSize || 'A4',
      fontSize: dl.fontSize || '小四',
      pageNumbers: true,
      sealLine: true,
    })
    return {
      buffer,
      mime: 'application/pdf',
      filename: `${safeTitle}.pdf`,
      formulaCount: 0,
      qrCount: content.qrCount,
      answerPosition: content.answerPosition,
    }
  }

  const built = await buildStructuredDocx(
    { markdown: content.markdown, figures: content.figures, title },
    {
      title,
      subject: line(payload.meta?.subject),
      // 强制走高考试卷母版（Pandoc --reference-doc）：A4/宋体/标题样式
      referenceDoc: 'exam',
      layout: {
        header: { left: examHeaderText(payload.meta?.subject), right: '' },
        footer: '',
      },
    },
  )
  const { buffer, formulaCount } = await applyFontSize(built.buffer, dl.fontSize || '小四')
  return {
    buffer,
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    filename: `${safeTitle}.docx`,
    formulaCount: formulaCount || Number(built.math?.output ?? built.math?.input ?? 0),
    qrCount: content.qrCount,
    answerPosition: content.answerPosition,
  }
}
