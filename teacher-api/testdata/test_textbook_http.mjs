/**
 * 教辅书工坊 HTTP 层集成测试
 * 启动最小 Express（复刻 server.js 的 catch-all 注册），发真实 HTTP 请求，
 * 验证路径解析 / body 解析 / 状态码 / 响应体全链路。
 * 运行：TEXTBOOK_TEST_MODE=1 node teacher-api/testdata/test_textbook_http.mjs
 */
process.env.TEXTBOOK_TEST_MODE = '1'

import express from 'express'
import { handleTeacherApi } from '../api/teacherApiHandler.js'
import * as docStore from '../server/teacher/textbook/textbookDocStore.js'
import { getTeacherApiPathSegments } from '../server/urlUtil.js'

const app = express()
app.use(express.json({ limit: '50mb' }))
app.all(/^\/api\/teacher\/textbook(\/.*)?$/, async (req, res) => {
  const seg = getTeacherApiPathSegments(req)
  await handleTeacherApi(req, res, seg)
})

// 预置书稿
const MOCK_ID = 'tb_http_001'
docStore.__testSeed(MOCK_ID, {
  task_id: MOCK_ID, teacher_id: 't_http', title: '函数专题',
  status: 'success', stage: 'done', progress: 100, message: '完成',
  doc: {
    meta: { title: '函数专题', subject: '数学', grade: '高一' },
    chapters: [], exercises: [{
      id: 'q1', stem: '求 $f(x)=x^2$ 的导数', qtype: 'solution',
      answer: '', missingAnswer: true, options: [],
    }],
  },
  markdown: '# 函数专题',
})

const server = app.listen(0, async () => {
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  let passed = 0, failed = 0
  const check = (name, cond, d = '') => {
    if (cond) { console.log(`  ✓ ${name}`); passed++ }
    else { console.error(`  ✗ ${name} ${d}`); failed++ }
  }
  const req = async (path, opts = {}) => {
    const r = await fetch(base + path, opts)
    let body = null
    try { body = await r.json() } catch { body = await r.text() }
    return { status: r.status, body }
  }

  try {
    console.log('\n=== HTTP 层集成测试 ===\n')

    console.log('[1] GET /api/teacher/textbook/status?taskId=...')
    let r = await req(`/api/teacher/textbook/status?taskId=${MOCK_ID}`)
    check('200', r.status === 200, `got ${r.status}`)
    check('status=success', r.body.status === 'success')
    check('result.title', r.body.result?.title === '函数专题')

    console.log('[2] GET /api/teacher/textbook/doc')
    r = await req(`/api/teacher/textbook/doc?taskId=${MOCK_ID}`)
    check('200', r.status === 200)
    check('doc 结构正确', r.body.doc?.exercises?.[0]?.id === 'q1')

    console.log('[3] POST /api/teacher/textbook/answer')
    r = await req('/api/teacher/textbook/answer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: MOCK_ID, questionId: 'q1', answer: "2x" }),
    })
    check('200', r.status === 200, `got ${r.status} ${JSON.stringify(r.body)}`)
    const row = await docStore.getDocByTaskId(MOCK_ID)
    check('答案写入 DB', row.doc.exercises[0].answer === '2x')
    check('missingAnswer 清除', row.doc.exercises[0].missingAnswer === false)

    console.log('[4] POST /api/teacher/textbook/generate 空内容')
    r = await req('/api/teacher/textbook/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teacherId: 't', fileName: 'a.md', content: '' }),
    })
    check('400', r.status === 400, `got ${r.status}`)

    console.log('[5] GET /api/teacher/textbook/download（无 docx_path）')
    r = await req(`/api/teacher/textbook/download?taskId=${MOCK_ID}`)
    check('409 或 404', r.status === 409 || r.status === 404, `got ${r.status}`)

    console.log(`\n=== 结果: ${passed} 通过 / ${failed} 失败 ===\n`)
    server.close()
    process.exit(failed > 0 ? 1 : 0)
  } catch (e) {
    console.error('测试异常:', e)
    server.close()
    process.exit(1)
  }
})
