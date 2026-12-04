"""把教师资源库路由注入线上 server.js。

⚠️ 必须注册在 teacher catch-all (app.use -> teacherCatchAll) 之前，
否则 /api/teacher/* 会被 catch-all 提前吃掉返回「未知路由」。
"""
from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

BLOCK_START = '// ─── 教师资源库 / 错题→针对性作业（终极形态缝合）───'
BLOCK_END = 'teacherResourceMod.registerTeacherResourceRoutes(app)\n}\n\n'

# 幂等：如果已注册过，先移除旧位置，重新插到正确位置
if BLOCK_START in s:
    i = s.index(BLOCK_START)
    j = s.index(BLOCK_END, i) + len(BLOCK_END)
    s = s[:i] + s[j:]

anchor = '// book 独立路由（必须放在 catch-all middleware 之前）'
if anchor not in s:
    raise SystemExit('PATCH ANCHOR NOT FOUND')

block = """// ─── 教师资源库 / 错题→针对性作业（终极形态缝合，必须在 catch-all 之前）───
const teacherResourceMod = await import('./server/teacher/teacherResourceRoutes.js')
if (typeof teacherResourceMod?.registerTeacherResourceRoutes === 'function') {
  teacherResourceMod.registerTeacherResourceRoutes(app)
}

"""
s = s.replace(anchor, block + anchor, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
