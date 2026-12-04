from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

old = """      const b = req.body || {}
      const q = await (await import('./server/teacher/teacherTaskStore.js')).createTask({
        teacher_id: b.teacher_id, student_id: b.student_id, parent_user_id: parentUserId,"""

new = """      const b = req.body || {}
      // 学生/老师归属一律从节点反查，不信任前端
      // （身份中间件会把 req.body.student_id 覆盖成当前登录用户，前端传什么都无效）
      const owner = await (await import('./server/teacher/parentRemedyStore.js')).resolveNodeOwner(seg1, parentUserId)
      if (!owner) return res.status(403).json({ success: false, message: '节点不存在或无权访问' })
      const q = await (await import('./server/teacher/teacherTaskStore.js')).createTask({
        teacher_id: owner.teacher_id, student_id: owner.student_id, parent_user_id: parentUserId,"""

if old in s:
    s = s.replace(old, new, 1)
    P.write_text(s, encoding='utf-8')
    print('FIXED')
else:
    print('NOT_FOUND')
