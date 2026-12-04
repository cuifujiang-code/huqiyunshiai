from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

if "seg2 === 'detail'" in s:
    print('ALREADY')
    raise SystemExit(0)

anchor = """    if (seg0 === 'dashboard' && method === 'GET') {"""
add = """    if (seg0 === 'students' && seg1 && seg2 === 'detail' && method === 'GET') {
      // 家长端复用学生详情：后端必须以家长身份 + 绑定表反查，绝不信前端自报 studentId
      const analytics = await import('./server/teacher/studentAnalyticsStore.js')
      const detail = await analytics.getChildDetail(parentUserId, seg1)
      if (!detail) return res.status(404).json({ success: false, message: '该学生未绑定到你' })
      return res.status(200).json({ success: true, ...detail })
    }

""" + anchor

if anchor not in s:
    raise SystemExit('PATCH ANCHOR NOT FOUND')
s = s.replace(anchor, add, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
