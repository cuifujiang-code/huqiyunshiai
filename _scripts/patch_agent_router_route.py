#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""注入 Agent Router 路由（含 SSE 流式事件 + 安全产物下载）+ 废弃老 /api/planning/generate。

禁止整文件覆盖服务器 server.js（服务器版有独有路由）。
用法：python3 patch_agent_router_route.py [目标 server.js]
默认目标：/var/teacher-api/server.js
"""
import sys
from pathlib import Path

target = Path(sys.argv[1] if len(sys.argv) > 1 else '/var/teacher-api/server.js')
s = target.read_text(encoding='utf-8')
changed = False

AGENT_ROUTE = r'''// ─── Agent Router（智能体路由中枢）：自然语言 → Tool 链 → 真实产物 ───
// POST /api/agent/run · POST /api/agent/run-stream(SSE) · GET /api/agent/tools · GET /api/agent/artifacts/:name
app.all(/^\/api\/agent(\/.*)?$/, async (req, res) => {
  try {
    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\/api\/agent\/([^?]*)/)
    const seg = (mm && mm[1] ? mm[1] : '').replace(/\/$/, '')
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    // ── 安全产物下载：文件名带登录用户前缀，禁止路径穿越，禁止越权下载 ──
    if (seg.startsWith('artifacts/') && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        const name = decodeURIComponent(seg.slice('artifacts/'.length))
        if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || !/^[\w-]+\.(pdf|png|jsonl|zip)$/i.test(name)) {
          return res.status(400).json({ success: false, message: '非法产物文件名' })
        }
        const reg = await import('./server/agent/toolRegistry.js')
        if (!name.startsWith(reg.artifactOwnerSlug(userId) + '_')) {
          return res.status(403).json({ success: false, message: '无权下载该产物' })
        }
        const fsMod = await import('node:fs/promises')
        const pathMod = await import('node:path')
        const dir = pathMod.resolve(process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent')
        const file = pathMod.resolve(dir, name)
        if (!file.startsWith(dir + pathMod.sep)) return res.status(400).json({ success: false, message: '非法路径' })
        const stat = await fsMod.stat(file)
        if (!stat.isFile()) return res.status(404).json({ success: false, message: '产物不存在' })
        if (stat.size > 30 * 1024 * 1024) return res.status(413).json({ success: false, message: '产物过大' })
        const ext = name.split('.').pop().toLowerCase()
        const mime = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'zip' ? 'application/zip' : 'application/jsonl'
        res.setHeader('Content-Type', mime)
        res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/"/g, '')}"`)
        res.setHeader('Content-Length', String(stat.size))
        res.setHeader('Cache-Control', 'private, no-store')
        if (req.method === 'HEAD') return res.end()
        return res.status(200).send(await fsMod.readFile(file))
      } catch (e) {
        if (e?.code === 'ENOENT') return res.status(404).json({ success: false, message: '产物不存在或已被归档' })
        throw e
      }
    }

    if (seg === 'tools' && req.method === 'GET') {
      const reg = await import('./server/agent/toolRegistry.js')
      const all = reg.listTools()
      return res.status(200).json({
        success: true,
        count: all.length,
        tools: all.map((t) => ({ name: t.name, description: t.description, required_role: t.required_role })),
      })
    }
    if (seg !== 'run' && seg !== 'run-stream') {
      return res.status(404).json({ success: false, message: 'Agent 接口不存在', path: seg })
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: '仅支持 POST' })

    const instruction = String(req.body?.instruction || req.body?.message || req.body?.query || '').trim()
    if (!instruction) return res.status(400).json({ success: false, message: '缺少指令 instruction' })
    if (instruction.length > 2000) return res.status(400).json({ success: false, message: '指令过长（上限 2000 字）' })

    const router = await import('./server/agent/AgentRouter.js')
    const context = {
      userId,
      token: String(req.headers.authorization || ''),
      artifactDir: process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent',
    }

    // ── SSE 流式：逐条推送「思考链路」与工具步骤，前端不需要等全链跑完 ──
    if (seg === 'run-stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write(': connected\n\n')
      let closed = false
      req.on('close', () => { closed = true })
      const send = (event) => {
        if (closed || res.writableEnded) return
        try { res.write(`data: ${JSON.stringify(event)}\n\n`) } catch { /* 客户端已断开 */ }
      }
      try {
        const result = await router.route(instruction, { ...context, onEvent: send })
        send({ type: 'done', trace_id: result.trace_id, elapsed_ms: result.elapsed_ms, mode: result.mode })
      } catch (e) {
        send({ type: 'error', message: 'Agent 执行失败：' + (e?.message || '未知错误') })
      }
      return res.end()
    }

    const result = await router.route(instruction, context)
    return res.status(200).json({ success: true, ...result })
  } catch (e) {
    console.error('[agent-router]', e?.message || e)
    if (res.headersSent) return res.end()
    return res.status(500).json({ success: false, message: 'Agent 执行失败：' + (e?.message || '未知错误') })
  }
})

'''

DEP_ROUTE = r'''// ─── 老接口已废弃：AI 规划统一走 /api/study-plan/generate ───
// 必须放在 /api/planning/* catch-all 之前，否则会被吞成 404。
app.all(/^\/api\/planning\/generate$/, (req, res) => {
  return res.status(410).json({
    success: false,
    deprecated: true,
    message: '/api/planning/generate 已废弃。请改用 POST /api/study-plan/generate（含政策 RAG 硬约束与纠错语料闭环）。',
    replacement: '/api/study-plan/generate',
  })
})

'''

OLD_DEP = r'''// ─── 老规划接口已废弃：AI 规划统一走 /api/study-plan/generate ───
app.all(/^\/api\/planning\/generate$/, (req, res) => {
  return res.status(410).json({
    success: false,
    deprecated: true,
    message: '/api/planning/generate 已废弃。请改用 POST /api/study-plan/generate（含政策 RAG 硬约束与纠错语料闭环）。',
    replacement: '/api/study-plan/generate',
  })
})

'''

OLD_AGENT_MARK = '// POST /api/agent/run · GET /api/agent/tools —— Agent Router 统一入口\n'

planning_anchor = """if (educationPlanningHandler) {
  app.all(/^\\/api\\/(planning|parent)(\\/.*)?$/, educationPlanningHandler)
}"""

# 0) 修复早期补丁把废弃路由放在 catch-all 之后的问题；替换旧版 Agent 路由块
if OLD_DEP in s:
    s = s.replace(OLD_DEP, '', 1)
    changed = True
s = s.replace('// 老 /api/planning/generate 已在上方返回 410；此处不再处理它\n', '')
if DEP_ROUTE in s:
    s = s.replace(DEP_ROUTE, '', 1)
    changed = True
if OLD_AGENT_MARK in s:
    start = s.index(OLD_AGENT_MARK)
    # 旧块以 "})\n\n" 紧接 "404 兜底" 锚点结束，直接按锚点切段更可靠
    tail_marker = '// ─── 404 兜底 ───'
    tail = s.index(tail_marker, start)
    s = s[:start] + s[tail:]
    changed = True

# 1) Agent Router 路由（放在 404 兜底之前）
if AGENT_ROUTE not in s:
    anchor = "// ─── 404 兜底 ───"
    assert anchor in s, 'anchor not found: 404 fallback'
    s = s.replace(anchor, AGENT_ROUTE + anchor, 1)
    changed = True

# 2) 废弃路由必须早于 planning catch-all
if DEP_ROUTE not in s:
    assert planning_anchor in s, 'anchor not found: planning catch-all'
    s = s.replace(planning_anchor, DEP_ROUTE + planning_anchor, 1)
    changed = True

if not changed:
    print('ALREADY_PATCHED')
else:
    target.write_text(s, encoding='utf-8')
    print('PATCHED', str(target))
