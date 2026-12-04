from pathlib import Path
P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')
if "'plan' && method === 'GET'" in s:
    print('ALREADY'); raise SystemExit(0)
anchor = """    if (seg0 === 'assignments' && !seg1 && method === 'GET') {"""
add = """    if (seg0 === 'plan' && method === 'GET') {
      const data = await svc.getMyPlan(userId)
      return res.status(200).json({ success: true, ...data })
    }
""" + anchor
s = s.replace(anchor, add, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
