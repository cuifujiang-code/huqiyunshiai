// 教辅书分发闭环 HTTP 集成测试（TEXTBOOK_TEST_MODE=1 内存后端，不依赖真实 PG/AI）
process.env.TEXTBOOK_TEST_MODE = '1'
process.env.DB_BACKEND = 'local'

import express from 'express'
import { registerStudentRoutes } from '../../server/studentRoute.js'
import { handleTeacherApi } from '../api/teacherApiHandler.js'
import * as taskStore from '../server/teacher/textbook/textbookTaskStore.js'
import * as docStore from '../server/teacher/textbook/textbookDocStore.js'
import * as assignStore from '../server/teacher/textbook/textbookAssignmentStore.js'
import { getTeacherApiPathSegments } from '../server/urlUtil.js'

const app = express()
app.use(express.json({ limit: '10mb' }))
registerStudentRoutes(app)
app.all(/^\/api\/teacher\/textbook(\/.*)?$/, async (req, res) => {
  const seg = getTeacherApiPathSegments(req)
  await handleTeacherApi(req, res, seg)
})

const server = app.listen(0, async () => {
  const port = server.address().port
  const B = `http://127.0.0.1:${port}`
  let pass = 0, fail = 0
  const check = (name, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ✓ ${name}`) }
    else { fail++; console.log(`  ✗ ${name} ${extra}`) }
  }
  const req = async (method, path, body) => {
    const r = await fetch(B + path, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let data = null
    try { data = await r.json() } catch { /* 忽略 */ }
    return { status: r.status, data }
  }

  try {
    console.log('=== 准备：注入一份已生成的书稿 ===')
    const TASK = 'tb_assign_test_001'
    const TEACHER = 'teacher_001'
    const STUDENT = 'student_001'
    const bookDoc = {
      schemaVersion: '1.0',
      meta: { title: '导数专题讲义', subject: '数学', grade: '高三', teacherId: TEACHER },
      chapters: [],
      exercises: [
        { id: 'q1', stem: '求 f(x)=x^2 的导数', qtype: 'single', options: [{ key: 'A', text: '2x' }, { key: 'B', text: 'x' }], answer: 'A', analysis: '幂函数求导', knowledgePoints: ['导数'], missingAnswer: false },
        { id: 'q2', stem: '单调区间', qtype: 'blank', answer: 'x>0', analysis: '', missingAnswer: false },
      ],
      answerKey: [],
    }
    // 同时写内存 task store（供 status）与 doc store
    taskStore.set?.(TASK, { taskId: TASK, status: 'success' })
    docStore.__testSeed(TASK, { task_id: TASK, teacher_id: TEACHER, status: 'success', title: '导数专题讲义', subject: '数学', grade: '高三', doc: bookDoc, markdown: '# 导数专题' })

    console.log('\n[1] 教师发布（应返回 shareCode）')
    const pub = await req('POST', '/api/teacher/textbook/publish', { taskId: TASK, teacherId: TEACHER, className: '高三(1)班' })
    check('发布 HTTP 200', pub.status === 200, JSON.stringify(pub.data))
    check('返回 shareCode', /^[A-Z2-9]{8}$/.test(pub.data?.shareCode || ''), pub.data?.shareCode)
    const code = pub.data.shareCode

    console.log('\n[2] 学生领取（凭分享码）')
    const claim = await req('POST', '/api/student/textbook/claim', { studentId: STUDENT, shareCode: code })
    check('领取 HTTP 200', claim.status === 200, JSON.stringify(claim.data))
    check('返回 taskId', claim.data?.taskId === TASK)

    console.log('\n[3] 重复领取（幂等）')
    const claim2 = await req('POST', '/api/student/textbook/claim', { studentId: STUDENT, shareCode: code })
    check('重复领取仍成功', claim2.status === 200 && claim2.data?.alreadyClaimed === true)

    console.log('\n[4] 我的讲义列表')
    const list = await req('GET', `/api/student/textbook/list?studentId=${STUDENT}`)
    check('列表 HTTP 200', list.status === 200)
    check('拿到 1 份讲义', list.data?.items?.length === 1, JSON.stringify(list.data))
    check('讲义标题正确', list.data?.items?.[0]?.title === '导数专题讲义')

    console.log('\n[5] 讲义详情（校验领取关系）')
    const detail = await req('GET', `/api/student/textbook/detail?studentId=${STUDENT}&taskId=${TASK}`)
    check('详情 HTTP 200', detail.status === 200)
    check('题目数=2', detail.data?.doc?.exercises?.length === 2)
    const unclaimed = await req('GET', `/api/student/textbook/detail?studentId=other_student&taskId=${TASK}`)
    check('未领取学生 404', unclaimed.status === 404)

    console.log('\n[6] 提交作答（1 对 1 错 → 错题归集）')
    const submit = await req('POST', '/api/student/textbook/submit', {
      studentId: STUDENT, taskId: TASK, assignmentTitle: '导数专题讲义', subject: '数学',
      answers: [
        { ...bookDoc.exercises[0], studentAnswer: 'A' },
        { ...bookDoc.exercises[1], studentAnswer: 'x<0' },
      ],
    })
    check('提交 HTTP 200', submit.status === 200, JSON.stringify(submit.data))
    check('判题统计 1 对 1 错', submit.data?.correct === 1 && submit.data?.wrong === 1, JSON.stringify({ c: submit.data?.correct, w: submit.data?.wrong }))
    check('错题归集 1 条', submit.data?.mistakesSaved === 1)
    check('结果含每题判定', submit.data?.results?.length === 2)

    console.log('\n[7] 待核对门槛（有缺失答案时禁止发布）')
    docStore.__testSeed(TASK, { task_id: TASK, teacher_id: TEACHER, status: 'success', title: '导数专题讲义', doc: { ...bookDoc, exercises: [{ ...bookDoc.exercises[0], missingAnswer: true }] } })
    // 清掉模板行让发布重新走校验（校验在 publish 前，与模板无关）
    const pubBlocked = await req('POST', '/api/teacher/textbook/publish', { taskId: TASK, teacherId: TEACHER })
    check('待核对时发布被拒 409', pubBlocked.status === 409, JSON.stringify(pubBlocked.data))

    console.log(`\n=== 结果: ${pass}/${pass + fail} 通过 ===`)
    server.close()
    if (fail > 0) process.exit(1)
  } catch (e) {
    console.error('测试异常:', e)
    server.close()
    process.exit(1)
  }
})
