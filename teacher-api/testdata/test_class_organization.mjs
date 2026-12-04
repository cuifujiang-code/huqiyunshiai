// To B 班级组织 HTTP 集成测试（CLASS_TEST_MODE + TEXTBOOK_TEST_MODE 内存后端）
process.env.CLASS_TEST_MODE = '1'
process.env.TEXTBOOK_TEST_MODE = '1'
process.env.DB_BACKEND = 'local'

import express from 'express'
import { registerStudentRoutes } from '../../server/studentRoute.js'
import { handleTeacherApi } from '../api/teacherApiHandler.js'
import * as classStore from '../server/teacher/classStore.js'
import * as assignStore from '../server/teacher/textbook/textbookAssignmentStore.js'
import * as docStore from '../server/teacher/textbook/textbookDocStore.js'
import { getTeacherApiPathSegments } from '../server/urlUtil.js'

const app = express()
app.use(express.json({ limit: '10mb' }))
registerStudentRoutes(app)
app.all(/^\/api\/teacher\/(textbook|classes)(\/.*)?$/, async (req, res) => {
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
    const T = 'teacher_cls_001'
    classStore.__testReset()
    assignStore.__testReset()
    docStore.__testReset?.()

    console.log('=== 1. 教师建班 ===')
    const c1 = await req('POST', '/api/teacher/classes/create', { teacherId: T, name: '高三(1)班', grade: '高三' })
    check('建班成功', c1.status === 200 && c1.data.success, JSON.stringify(c1.data))
    const cls = c1.data.class
    check('生成 6 位邀请码', /^[A-Z2-9]{6}$/.test(cls.join_code || ''), cls.join_code)
    check('生成 32 位链接 token', (cls.link_token || '').length === 32)
    const c1dup = await req('POST', '/api/teacher/classes/create', { teacherId: T, name: '高三(1)班' })
    check('同名班级被拒', c1dup.status === 409)
    const list = await req('GET', `/api/teacher/classes/list?teacherId=${T}`)
    check('班级列表含新建班', list.data.classes?.length === 1)

    console.log('=== 2. 两种入班模式 ===')
    const codeJoin = await req('POST', '/api/student/classes/join-code', { code: cls.join_code, studentId: 'stu_code' })
    check('邀请码入班返回 pending', codeJoin.status === 200 && codeJoin.data.status === 'pending', JSON.stringify(codeJoin.data))
    const preview = await req('GET', `/api/student/classes/by-code?code=${cls.join_code}`)
    check('邀请码预览班级名', preview.data.class?.name === '高三(1)班')
    const linkJoin = await req('POST', '/api/student/classes/join-link', { token: cls.link_token, studentId: 'stu_link' })
    check('链接入班直接 active', linkJoin.status === 200 && linkJoin.data.status === 'active', JSON.stringify(linkJoin.data))

    console.log('=== 3. 老师审批待入班学生 ===')
    const membersBefore = await req('GET', `/api/teacher/classes/members?classId=${cls.id}&teacherId=${T}`)
    check('成员列表含 pending + active', membersBefore.data.members?.length === 2)
    const pending = membersBefore.data.members.find(m => m.status === 'pending')
    check('存在待审批成员', !!pending)
    const approve = await req('POST', '/api/teacher/classes/approve', { classId: cls.id, studentId: pending.student_id, teacherId: T })
    check('审批成功', approve.status === 200 && approve.data.success)
    const myClasses = await req('GET', '/api/student/classes/my?studentId=stu_code')
    check('审批后学生我的班级 active', myClasses.data.items?.[0]?.status === 'active')

    console.log('=== 4. 注入书稿 + 定向发布物化 ===')
    // 通过 docStore 直接注入 success 书稿
    await docStore.upsertDoc('task_cls_001', {
      title: '导数专题', subject: '数学', grade: '高三', status: 'success',
      doc: { schemaVersion: '1.0', meta: {}, chapters: [], exercises: [] },
    }, { teacherId: T })
    const pub = await req('POST', '/api/teacher/textbook/publish', {
      taskId: 'task_cls_001', teacherId: T, classId: cls.id,
    })
    check('定向发布成功', pub.status === 200 && pub.data.success, JSON.stringify(pub.data))
    check('物化 2 名学生的领取行', pub.data.classCreated === 2, `classCreated=${pub.data.classCreated}`)
    check('返回 classId', pub.data.classId === cls.id)

    console.log('=== 5. 学生登录后见讲义（零改动复用 list）===')
    const listStuCode = await req('GET', '/api/student/textbook/list?studentId=stu_code')
    check('stu_code 见到讲义', listStuCode.data.items?.length === 1)
    check('讲义带 class_id', listStuCode.data.items?.[0]?.class_id === cls.id)
    const listStuLink = await req('GET', '/api/student/textbook/list?studentId=stu_link')
    check('stu_link 见到讲义', listStuLink.data.items?.length === 1)

    console.log('=== 6. 提交作答 + 完成率回写 ===')
    const submit = await req('POST', '/api/student/textbook/submit', {
      studentId: 'stu_code', taskId: 'task_cls_001', assignmentTitle: '导数专题', subject: '数学',
      answers: [
        { questionId: 'q1', qtype: 'single', answer: 'A', stem: '题1', studentAnswer: 'B' },
        { questionId: 'q2', qtype: 'blank', answer: '2', stem: '题2', studentAnswer: '2' },
      ],
    })
    check('提交成功 1 对 1 错', submit.status === 200 && submit.data.correct === 1 && submit.data.wrong === 1)
    check('错题归集 1 条', submit.data.mistakesSaved === 1)
    const afterSubmit = await req('GET', '/api/student/textbook/list?studentId=stu_code')
    check('submitted_at 已回写', !!afterSubmit.data.items?.[0]?.submitted_at)
    check('correct_count 已回写', afterSubmit.data.items?.[0]?.correct_count === 1)

    console.log('=== 7. 幂等 ===')
    const pub2 = await req('POST', '/api/teacher/textbook/publish', { taskId: 'task_cls_001', teacherId: T, classId: cls.id })
    check('重复发布不重复物化', pub2.data.classCreated === 0, `classCreated=${pub2.data.classCreated}`)
    const joinDup = await req('POST', '/api/student/classes/join-link', { token: cls.link_token, studentId: 'stu_link' })
    check('重复入班 alreadyJoined', joinDup.data.alreadyJoined === true)

    console.log('=== 8. 新学生入班补插历史讲义 ===')
    const newJoin = await req('POST', '/api/student/classes/join-link', { token: cls.link_token, studentId: 'stu_new' })
    check('新学生入班补插 1 份讲义', newJoin.data.backfilled === 1, JSON.stringify(newJoin.data))
    const listNew = await req('GET', '/api/student/textbook/list?studentId=stu_new')
    check('新学生见到历史讲义', listNew.data.items?.length === 1)

    console.log('=== 9. 移出班级 ===')
    const remove = await req('POST', '/api/teacher/classes/remove', { classId: cls.id, studentId: 'stu_code', teacherId: T })
    check('移出成功', remove.status === 200)
    const myAfter = await req('GET', '/api/student/classes/my?studentId=stu_code')
    check('移出后不在我的班级', myAfter.data.items?.length === 0)
    const listAfter = await req('GET', '/api/student/textbook/list?studentId=stu_code')
    check('移出后历史讲义仍保留', listAfter.data.items?.length === 1)

  } catch (e) {
    console.error('测试异常:', e)
    fail++
  } finally {
    console.log(`\n结果: ${pass}/${pass + fail} 通过`)
    server.close()
    process.exit(fail > 0 ? 1 : 0)
  }
})
