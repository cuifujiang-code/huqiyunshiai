import fs from 'node:fs'
import path from 'node:path'
import { exportExamDocumentV2 } from '../teacher-api/server/paperTools/examExportEngine.js'

const ROOT = process.cwd()
const q = JSON.parse(fs.readFileSync(path.join(ROOT, '_temp', 'qa_export_question.json'), 'utf8'))
const out = path.join(ROOT, '_reports', 'qa_basket_docx_e2e', 'local_test.docx')

const result = await exportExamDocumentV2({
  title: 'QA导出引擎本地测试',
  meta: { subject: '数学', grade: q.grade },
  sections: [{
    question_type: q.question_type,
    questions: [{ ...q, number: 1, score: 5 }],
  }],
  download: { format: 'Word', answerPosition: '卷尾', includeAnalysis: true, includeVideoQr: false, paperSize: 'A4', fontSize: '小四' },
})

fs.writeFileSync(out, result.buffer)
console.log(JSON.stringify({ bytes: result.buffer.length, formulaCount: result.formulaCount, qrCount: result.qrCount, out }))
