/**
 * 教辅书工坊路由自测（mock 版）
 * 不依赖真实 AI / PG：monkey-patch docStore + pipeline，验证 5 个 HTTP 分支正确响应。
 * 运行：node teacher-api/testdata/test_textbook_routes.mjs
 */
// 必须在 import 业务模块前开启测试模式（ESM import 提升，故用动态 import）
process.env.TEXTBOOK_TEST_MODE = '1'
const { handleTeacherApi } = await import('../api/teacherApiHandler.js')
const docStore = await import('../server/teacher/textbook/textbookDocStore.js')

let passed = 0
let failed = 0
function check(name, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${name}`); passed++ }
  else { console.error(`  ✗ ${name} ${detail}`); failed++ }
}

// ── Mock 响应对象 ──
function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this },
    json(obj) { this.body = obj; return this },
    send(buf) { this.body = buf; return this },
    setHeader(k, v) { this.headers[k] = v; return this },
  }
}

// ── Mock docStore：用内存 Map 模拟数据库 ──
const store = new Map()
const mockDoc = {
  meta: { title: '导数专题', subject: '数学', grade: '高三' },
  chapters: [{
    id: 'ch_01', title: '第一章 导数', sections: [{
      id: 'sec_01', title: '导数概念', topics: [{
        id: 'tp_01', title: '导数定义', children: [], blocks: [{
          id: 'blk_1', type: 'example', question: {
            id: 'q_ex_001', stem: '求 $f(x)=x^2$ 的导数', qtype: 'solution',
            answer: '', missingAnswer: true, options: [],
          },
        }],
      }],
    }],
  }],
  exercises: [{
    id: 'q_ex_101', stem: '求 $f(x)=x^3$ 的导数', qtype: 'solution',
    answer: '', missingAnswer: true, options: [],
  }],
  answerKey: [],
}
const MOCK_TASK_ID = 'tb_mock_001'
const mockRow = {
  task_id: MOCK_TASK_ID, teacher_id: 't_mock', title: '导数专题',
  status: 'success', stage: 'done', progress: 100, message: '完成',
  doc: mockDoc, markdown: '# 导数专题\n\n## 第一章',
  docx_path: '/tmp/nonexist.docx', // download 会走文件缺失分支，用另一用例测
}
docStore.__testSeed(MOCK_TASK_ID, JSON.parse(JSON.stringify(mockRow)))

async function call(pathSegments, { method = 'GET', body = {}, query = {} } = {}) {
  const res = mockRes()
  await handleTeacherApi({ method, body, query, url: '/api/teacher/' + pathSegments.join('/') }, res, pathSegments)
  return res
}

async function main() {
  console.log('\n=== 教辅书工坊路由自测 ===\n')

  // 1. status（内存无任务 → 从 mock DB 恢复）
  console.log('[1] GET textbook/status')
  let r = await call(['textbook', 'status'], { query: { taskId: MOCK_TASK_ID } })
  check('status 返回 200', r.statusCode === 200, `got ${r.statusCode}`)
  check('status=success', r.body?.status === 'success')
  check('带 doc', Boolean(r.body?.doc))
  check('带 markdown', Boolean(r.body?.markdown))

  // 2. status 缺 taskId
  console.log('[2] GET textbook/status 缺参')
  r = await call(['textbook', 'status'], {})
  check('返回 400', r.statusCode === 400)

  // 3. doc
  console.log('[3] GET textbook/doc')
  r = await call(['textbook', 'doc'], { query: { taskId: MOCK_TASK_ID } })
  check('doc 返回 200', r.statusCode === 200)
  check('doc.meta.title 正确', r.body?.doc?.meta?.title === '导数专题')

  // 4. answer（写回答案）
  console.log('[4] POST textbook/answer')
  r = await call(['textbook', 'answer'], { method: 'POST', body: { taskId: MOCK_TASK_ID, questionId: 'q_ex_101', answer: "f'(x)=3x^2", analysis: '幂函数求导' } })
  check('answer 返回 200', r.statusCode === 200, `got ${r.statusCode} ${JSON.stringify(r.body)}`)
  const stored = await docStore.getDocByTaskId(MOCK_TASK_ID)
  check('答案已写回 exercise', stored.doc.exercises[0].answer === "f'(x)=3x^2")
  check('missingAnswer 已清', stored.doc.exercises[0].missingAnswer === false)

  // 5. answer 不存在题
  console.log('[5] POST textbook/answer 无效题号')
  r = await call(['textbook', 'answer'], { method: 'POST', body: { taskId: MOCK_TASK_ID, questionId: 'no_such', answer: 'x' } })
  check('返回 400', r.statusCode === 400)

  // 6. generate（md，mock pipeline 会被真实调用但无 AI；这里只验证参数校验分支）
  console.log('[6] POST textbook/generate 缺内容')
  r = await call(['textbook', 'generate'], { method: 'POST', body: { teacherId: 't', content: '', fileName: 'test.md' } })
  check('空内容返回 400', r.statusCode === 400)

  // 7. download（docx 不存在 → 404）
  console.log('[7] GET textbook/download 文件失效')
  r = await call(['textbook', 'download'], { query: { taskId: MOCK_TASK_ID } })
  check('文件缺失返回 404', r.statusCode === 404, `got ${r.statusCode}`)

  // 8. derive-answer 找不到题
  console.log('[8] POST textbook/derive-answer 无效题号')
  r = await call(['textbook', 'derive-answer'], { method: 'POST', body: { taskId: MOCK_TASK_ID, questionId: 'no_such' } })
  check('返回 404', r.statusCode === 404)

  console.log(`\n=== 结果: ${passed} 通过 / ${failed} 失败 ===\n`)
  process.exit(failed > 0 ? 1 : 0)
}
main().catch((e) => { console.error('测试异常:', e); process.exit(1) })
