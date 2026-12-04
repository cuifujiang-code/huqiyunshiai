#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""线上 server.js 插入 handout-documents 系列接口（保留服务器独有路由）"""
from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

if 'handout-documents' in s:
    print('ALREADY_PATCHED')
    raise SystemExit(0)

anchor = "// ─── 教辅排版工作台：Tiptap HTML → 高保真 A4 PDF ───"
assert anchor in s, 'anchor not found'

block = """// ─── 教辅排版工作台：文档持久化（Bearer 身份 + 本人隔离）───
app.all(/^\\/api\\/teacher\\/handout-documents(\\/.*)?$/, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.userId || req.authUser?.id
    if (!userId) {
      return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    }
    const store = await import('./server/teacher/handoutDocumentStore.js')
    const parts = String(req.path || '').replace(/^\\/api\\/teacher\\/handout-documents\\/?/, '').split('/').filter(Boolean)
    const id = parts[0]
    const sub = parts[1] || ''
    const method = req.method

    if (!id && method === 'GET') {
      const rows = await store.listDocuments(userId)
      return res.status(200).json({ success: true, documents: rows })
    }
    if (!id && method === 'POST') {
      const doc = await store.createDocument(userId, req.body || {})
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && !sub && method === 'GET') {
      const doc = await store.getDocument(userId, id)
      if (!doc) return res.status(404).json({ success: false, message: '文档不存在或无权访问' })
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && !sub && (method === 'PATCH' || method === 'PUT')) {
      const doc = await store.patchDocument(userId, id, req.body || {})
      if (!doc) return res.status(404).json({ success: false, message: '文档不存在或无权访问' })
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && sub === 'publish' && method === 'POST') {
      const doc = await store.publishDocument(userId, id)
      if (!doc) return res.status(404).json({ success: false, message: '文档不存在或无权访问' })
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && sub === 'versions' && method === 'GET') {
      const versions = await store.listVersions(userId, id)
      return res.status(200).json({ success: true, versions })
    }
    if (id && !sub && method === 'DELETE') {
      const ok = await store.deleteDocument(userId, id)
      return res.status(200).json({ success: ok })
    }
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[handout-documents]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

""" + anchor

s = s.replace(anchor, block, 1)
P.write_text(s, encoding='utf-8')
print('PATCHED')
