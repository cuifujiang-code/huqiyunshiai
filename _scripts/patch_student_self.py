from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

if 'student-self' in s:
    print('ALREADY')
    raise SystemExit(0)

anchor = "// ─── 老师待办中心 ───"
block = """// ─── 学生端自助（C 端独立：建档 / 家长邀请码 / 绑定老师 / 我的作业）───
app.all(/^\\/api\\/student-self(\\/.*)?$/, async (req, res) => {
  try {
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\\/api\\/student-self\\/?([^?]*)/)
    const parts = (mm && mm[1] ? mm[1] : '').split('/').filter(Boolean)
    const seg0 = parts[0] || ''
    const seg1 = parts[1] || ''
    const seg2 = parts[2] || ''
    const method = req.method

    const svc = await import('./server/teacher/studentSelfService.js')

    if (seg0 === 'profile' && !seg1 && method === 'GET') {
      const data = await svc.getProfileOverview(userId)
      return res.status(200).json({ success: true, ...data })
    }
    if (seg0 === 'profile' && !seg1 && (method === 'PATCH' || method === 'PUT')) {
      const p = await svc.updateOwnProfile(userId, req.body || {})
      return res.status(200).json({ success: true, profile: p })
    }
    if (seg0 === 'bind-teacher' && method === 'POST') {
      try {
        const r = await svc.bindTeacher(userId, (req.body || {}).code)
        return res.status(200).json({ success: true, ...r })
      } catch (e) {
        return res.status(400).json({ success: false, message: e?.message || '绑定失败' })
      }
    }
    if (seg0 === 'assignments' && !seg1 && method === 'GET') {
      const rows = await svc.listAssignments(userId, { status: req.query?.status })
      return res.status(200).json({ success: true, assignments: rows })
    }
    if (seg0 === 'assignments' && seg1 && !seg2 && method === 'GET') {
      const a = await svc.getAssignment(userId, seg1)
      if (!a) return res.status(404).json({ success: false, message: '作业不存在' })
      return res.status(200).json({ success: true, assignment: a })
    }
    if (seg0 === 'assignments' && seg1 && seg2 === 'submit' && method === 'POST') {
      const a = await svc.saveAnswers(userId, seg1, (req.body || {}).answers)
      if (!a) return res.status(404).json({ success: false, message: '作业不存在' })
      return res.status(200).json({ success: true, assignment: a })
    }
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[student-self]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

""" + anchor

s = s.replace(anchor, block, 1)

# 老师通过 → 真写 student_assignments
old_handle = """    if (seg1 === 'handle' && method === 'POST') {
      const t = await store.handleTask(teacherId, seg0, (req.body || {}).action)
      if (!t) return res.status(404).json({ success: false, message: '待办不存在' })
      return res.status(200).json({ success: true, task: t })
    }"""
new_handle = """    if (seg1 === 'handle' && method === 'POST') {
      const action = (req.body || {}).action
      const t = await store.handleTask(teacherId, seg0, action)
      if (!t) return res.status(404).json({ success: false, message: '待办不存在' })

      // 通过时把微卷真推到学生端「我的作业」
      let assignment = null
      if (action === 'approve') {
        try {
          const svc = await import('./server/teacher/studentSelfService.js')
          const detail = t.detail || {}
          assignment = await svc.createAssignment({
            student_id: t.student_id,
            source: 'teacher_remedy',
            title: `补救微卷 · ${String(t.title).replace('家长申请补救审核：', '')}`,
            subject: '数学',
            questions: detail.questions || [],
            related_node_id: t.related_plan_node_id,
            from_teacher_id: teacherId,
          })
        } catch (e) {
          console.error('[tasks] 推送作业失败', e?.message || e)
        }
      }
      return res.status(200).json({ success: true, task: t, assignment })
    }"""
if old_handle in s:
    s = s.replace(old_handle, new_handle, 1)

P.write_text(s, encoding='utf-8')
print('PATCHED')
