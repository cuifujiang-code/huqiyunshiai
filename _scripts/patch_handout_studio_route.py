#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""线上 server.js 插入教辅工作台 PDF 路由（保留服务器独有路由）"""
from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

if 'handout-studio' in s:
    print('ALREADY_PATCHED')
    raise SystemExit(0)

anchor = "app.all(/^\\/api\\/paper-tools(\\/.*)?$/, paperToolsHandler)"
assert anchor in s, 'anchor not found'

block = anchor + """

// ─── 教辅排版工作台：Tiptap HTML → 高保真 A4 PDF ───
app.all('/api/teacher/handout-studio/pdf', async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  }
  try {
    const { generateHandoutPdf } = await import('./server/paperTools/handoutStudioPdf.js')
    const body = req.body || {}
    if (!body.html || String(body.html).trim().length < 20) {
      return res.status(400).json({ success: false, message: '正文为空，无法导出' })
    }
    const buf = await generateHandoutPdf({
      html: body.html,
      title: body.title,
      template: body.template === 'exam' ? 'exam' : 'handout',
    })
    const name = encodeURIComponent(`${body.title || '讲义'}.pdf`)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="handout.pdf"; filename*=UTF-8''${name}`)
    res.setHeader('Content-Length', String(buf.length))
    return res.status(200).send(buf)
  } catch (e) {
    console.error('[handout-studio] 导出失败', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '导出失败' })
  }
})"""

s = s.replace(anchor, block, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
