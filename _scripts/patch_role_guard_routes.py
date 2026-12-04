from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

if "e?.code === 'ROLE_VIOLATION'" in s:
    print('ALREADY')
    raise SystemExit(0)

old = """  } catch (e) {
    console.error('[student-self]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})"""
new = """  } catch (e) {
    console.error('[student-self]', e?.message || e)
    if (e?.code === 'ROLE_VIOLATION') {
      return res.status(400).json({ success: false, code: 'ROLE_VIOLATION', message: e?.message || '角色校验失败' })
    }
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})"""

if old not in s:
    raise SystemExit('PATCH ANCHOR NOT FOUND')
s = s.replace(old, new, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
