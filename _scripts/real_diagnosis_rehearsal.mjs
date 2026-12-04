/**
 * 真实 OCR 诊断 → 飞轮终极彩排
 *
 * 用测试学生账号提交真实答题卡 PNG，走 /api/student/paper-analysis 完整链路：
 * OCR（豆包/阿里）→ 判分 → 知识点归因 → 错题本 → 异步 syncDiagnosisToPlan → 家长端红灯。
 */
import fs from 'node:fs'

const TOKEN = fs.readFileSync('_temp/student_token.txt', 'utf8').trim()
const seed = JSON.parse(fs.readFileSync('_temp/verify_online_payload.json', 'utf8'))
const img = fs.readFileSync('_temp/answer_sheet_rehearsal.png').toString('base64')

const payload = {
  subject: '数学',
  grade: '高三',
  papers: [{
    examName: `2021 全国I卷（真实诊断彩排·复跑 ${Date.now().toString().slice(-6)}）`,
    examDate: '2026-12-01',
    subject: '数学',
    grade: '高三',
    // 沿用此前真实验收 Payload 的试卷文本（含【答案】权威答案锚点）
    examText: seed.papers[0].examText,
    answerSheetImages: [{
      base64: img,
      name: 'answer_sheet_rehearsal.png',
      mimeType: 'image/png',
    }],
  }],
}

const started = Date.now()
const ctl = new AbortController()
const timer = setTimeout(() => ctl.abort(), 300000)
try {
  const res = await fetch('https://huqiyunshiai.online/api/student/paper-analysis', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify(payload),
    signal: ctl.signal,
  })
  clearTimeout(timer)
  const text = await res.text()
  let j
  try { j = JSON.parse(text) } catch { j = { raw: text.slice(0, 2000) } }
  const papers = j?.result?.papers || []
  const rows = papers[0]?.rows || []
  const summary = {
    http: res.status,
    success: j?.success,
    message: j?.message,
    examName: papers[0]?.examName,
    rowCount: rows.length,
    ocrText: String(papers[0]?.answerSheetRawText || papers[0]?.ocrText || '').slice(0, 300),
    wrong: rows.filter((r) => r.correct === false).map((r) => ({ no: r.no, kp: r.knowledgePoint, got: r.score, full: r.fullScore })),
    deepReportLen: String(papers[0]?.deepReport || '').length,
    mistakesSaved: papers[0]?.mistakesSaved,
    elapsedMs: Date.now() - started,
  }
  fs.writeFileSync('_reports/real_diagnosis_rehearsal_result.json', JSON.stringify({ summary, full: j }, null, 2))
  console.log(JSON.stringify(summary, null, 2))
} catch (e) {
  clearTimeout(timer)
  console.error('FAILED', e?.name || '', e?.message || e)
  process.exitCode = 1
}
