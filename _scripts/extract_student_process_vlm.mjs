// extract_student_process_vlm.mjs — real01-04 逐题答题区裁块 → VLM 抽学生手写过程；并生成标准答案
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const REPO = process.env.REPO_ROOT || path.resolve(process.cwd())
const OUT = path.join(REPO, '_eval', 'diagnosis_eval_input')
const CROPS = path.join(OUT, 'vlm_answer_crops')
const ANSWERS = path.join(OUT, 'vlm_answer_texts')
mkdirSync(CROPS, { recursive: true })
mkdirSync(ANSWERS, { recursive: true })
const VLM_DIR = path.join(REPO, '_eval', 'round3_acceptance', 'rebuild_v3_20261205', 'vlm')
const REAL = path.join(REPO, '_eval', 'round3_fixtures', 'real')
const { callDoubaoVisionAI, callDoubaoAI } = await import(pathToFileURL(path.join(REPO, 'teacher-api', 'server', 'doubaoClient.js')).href)
const reqApi = createRequire(pathToFileURL(path.join(REPO, 'teacher-api', 'package.json')))
const sharp = reqApi('sharp')

const PAGES = ['real01', 'real02', 'real03', 'real04']
const PAPER_ID = '2027届三校联考数学（real01-04）'
const OCR_SYSTEM = '你是严谨的数学试卷手写识别器。只输出识别到的学生手写过程文本，不要解释。'
const OCR_PROMPT = `识别这张题块图片中【学生的黑色/蓝色手写解题过程】：
1) 只输出学生手写内容（公式用 $...$），忽略印刷题干、题目编号、红笔批改/勾画、空白；
2) 若该题没有手写作答，输出空字符串（不要编造）；
3) 看不清的用 [?] 标记；只输出内容本身。`
const SOLVE_SYSTEM = '你是严谨的高中数学教师。只输出 JSON。'
const SOLVE_PROMPT = (items) => `为下面每道题给出【标准答案】（含关键步骤，公式用 $...$），返回 JSON：{ "no": "答案文本" }，按题号。只输出 JSON。
${items.map((it) => `## 第${it.no}题\n${it.stem}`).join('\n\n')}`

const records = []
for (const pid of PAGES) {
  const vlmPath = path.join(VLM_DIR, `${pid}_vlm.json`)
  if (!existsSync(vlmPath)) { console.error('missing', vlmPath); continue }
  const data = JSON.parse(readFileSync(vlmPath, 'utf8'))
  const qs = (data.questions || []).filter((q) => q.bbox && q.bbox.length >= 4).sort((a, b) => Number(a.no) - Number(b.no))
  const img = await sharp(path.join(REAL, `${pid}.jpg`)).rotate().toBuffer({ resolveWithObject: true })
  const W = img.info.width, H = img.info.height
  const raw = await sharp(path.join(REAL, `${pid}.jpg`)).rotate().png().toBuffer()
  const meta = await sharp(raw).metadata()
  const pageStems = []
  for (let i = 0; i < qs.length; i++) {
    const q = qs[i]
    const topN = Math.max(0, Number(q.bbox[1]) - 8)
    const bottomN = qs[i + 1] ? Math.max(topN + 30, Number(qs[i + 1].bbox[1]) - 8) : 995
    const leftN = Math.max(0, Math.min(Number(q.bbox[0]), 60) - 10)
    const rightN = Math.min(1000, Math.max(Number(q.bbox[2]), 900) + 20)
    const left = Math.round(leftN / 1000 * meta.width)
    const top = Math.round(topN / 1000 * meta.height)
    const width = Math.max(20, Math.round((rightN - leftN) / 1000 * meta.width))
    const height = Math.max(20, Math.round((bottomN - topN) / 1000 * meta.height))
    const cropPath = path.join(CROPS, `${pid}_q${String(q.no).padStart(2, '0')}.png`)
    await sharp(raw).extract({ left, top, width: Math.min(width, meta.width - left), height: Math.min(height, meta.height - top) }).png().toFile(cropPath)
    const b64 = readFileSync(cropPath).toString('base64')
    let text = ''
    try {
      text = String(await callDoubaoVisionAI(OCR_SYSTEM, OCR_PROMPT, b64, 'image/png', { maxTokens: 1500, temperature: 0.01 }) || '').trim()
    } catch (e) {
      console.error(pid, q.no, 'OCR FAIL', String(e?.message || e).slice(0, 160))
    }
    writeFileSync(path.join(ANSWERS, `${pid}_q${String(q.no).padStart(2, '0')}.md`), text, 'utf8')
    pageStems.push({ no: Number(q.no), stem: String(q.text_md || '').trim(), process: text })
  }
  // 标准答案：整页一次调用；失败/缺题则逐题回退
  let answers = {}
  try {
    const rawAns = await callDoubaoAI(SOLVE_SYSTEM, SOLVE_PROMPT(pageStems), { maxTokens: 4096, temperature: 0.01 })
    const s = String(rawAns || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    const i = s.indexOf('{'), j = s.lastIndexOf('}')
    let text = i >= 0 && j > i ? s.slice(i, j + 1) : s
    // 修复裸反斜杠（LaTeX）
    let out = '', k = 0
    while (k < text.length) {
      const ch = text[k]
      if (ch === '\\') {
        const nxt = text[k + 1] || ''
        if ('"\\/bfnrtu'.includes(nxt)) { out += '\\' + nxt; k += 2; continue }
        out += '\\\\'; k += 1; continue
      }
      out += ch; k += 1
    }
    answers = JSON.parse(out)
  } catch (e) {
    console.error(pid, 'SOLVE FAIL', String(e?.message || e).slice(0, 200))
  }
  for (const it of pageStems) {
    if (answers && String(answers[String(it.no)] || answers[it.no] || '').trim()) continue
    try {
      const ans = await callDoubaoAI(SOLVE_SYSTEM,
        `请给出下面这道题的标准答案（含关键步骤，公式用 $...$，只输出答案文本）：\n${it.stem}`,
        { maxTokens: 1024, temperature: 0.01 })
      if (!answers || typeof answers !== 'object') answers = {}
      answers[String(it.no)] = String(ans || '').trim()
    } catch (e) {
      console.error(pid, it.no, 'SOLVE ONE FAIL', String(e?.message || e).slice(0, 160))
    }
  }
  writeFileSync(path.join(OUT, `_answers_${pid}.json`), JSON.stringify(answers, null, 1), 'utf8')
  for (const it of pageStems) {
    records.push({
      paper_id: PAPER_ID, no: it.no, stem: it.stem,
      standard_answer: String(answers[String(it.no)] || answers[it.no] || '').trim(),
      student_process: it.process, process_source: 'vlm_ocr',
    })
  }
  console.log(pid, 'questions', pageStems.length)
}
records.sort((a, b) => Number(a.no) - Number(b.no))
writeFileSync(path.join(OUT, 'real01_04_student_process.json'), JSON.stringify(records, null, 1), 'utf8')
console.log('records', records.length, 'with_process', records.filter((r) => r.student_process).length,
  'with_answer', records.filter((r) => r.standard_answer).length)
process.exit(0)
