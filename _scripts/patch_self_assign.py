from pathlib import Path
P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')
if 'self-assign' in s:
    print('ALREADY'); raise SystemExit(0)

anchor = """    if (seg0 === 'nodes' && seg1 && seg2 === 'submit-review' && method === 'POST') {"""
add = """    if (seg0 === 'nodes' && seg1 && seg2 === 'self-assign' && method === 'POST') {
      // 未绑定老师：微卷直接进入学生自己的作业列表（闭环回 C 端）
      const b = req.body || {}
      const owner = await (await import('./server/teacher/parentRemedyStore.js')).resolveNodeOwner(seg1, parentUserId)
      if (!owner) return res.status(403).json({ success: false, message: '节点不存在或无权访问' })
      const svc = await import('./server/teacher/studentSelfService.js')
      const a = await svc.createAssignment({
        student_id: owner.student_id,
        source: 'auto_remedy',
        title: `巩固微卷 · ${b.title || '规划节点'}`,
        questions: b.questions || [],
        related_node_id: seg1,
      })
      return res.status(200).json({ success: true, assignment: a })
    }

""" + anchor
s = s.replace(anchor, add, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
