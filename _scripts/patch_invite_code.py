from pathlib import Path
P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')
if 'invite-code' in s:
    print('ALREADY'); raise SystemExit(0)

anchor = """    if (seg0 === 'count' && method === 'GET') {"""
add = """    if (seg0 === 'invite-code' && method === 'GET') {
      let code = null
      try {
        const { createRequire } = await import('node:module')
        const req2 = createRequire(import.meta.url)
        const pg2 = req2('pg')
        const pool2 = new pg2.Pool({
          host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
          database: process.env.PG_DATABASE || 'teacherapi', user: process.env.PG_USER || 'teacherapi',
          password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 2,
        })
        const r = await pool2.query(`SELECT invite_code FROM profiles WHERE id = $1`, [teacherId])
        code = r.rows[0]?.invite_code || null
        if (!code) {
          const gen = 'TCH' + Math.random().toString(36).slice(2, 5).toUpperCase()
          await pool2.query(`UPDATE profiles SET invite_code = $2 WHERE id = $1`, [teacherId, gen])
          code = gen
        }
        await pool2.end()
      } catch (e) {
        console.warn('[invite-code]', e?.message || e)
      }
      return res.status(200).json({ success: true, inviteCode: code })
    }

""" + anchor
s = s.replace(anchor, add, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
