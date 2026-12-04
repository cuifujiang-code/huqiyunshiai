from pathlib import Path
P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')
if 'student-detail' in s:
    print('ALREADY'); raise SystemExit(0)
anchor = "    if (path === 'questions/ai/batch-analysis' && method === 'POST') {"
add = """    if (path.startsWith('student-analytics/') && method === 'GET') {
      const uid = path.split('/')[1]
      const { getStudentDetail } = await import('../server/teacher/studentAnalyticsStore.js')
      const data = await getStudentDetail(query.teacherId || '', uid)
      if (!data) return res.status(404).json({ success: false, message: '该学生未绑定到你' })
      return res.status(200).json({ success: true, ...data })
    }

""" + anchor
s = s.replace(anchor, add, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
