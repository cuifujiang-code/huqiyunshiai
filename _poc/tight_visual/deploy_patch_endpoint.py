#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生产补丁 2：工作台「插入动态 3D 演示」接口 + 产物签名 URL（幂等）。"""
from pathlib import Path

API = Path('/var/teacher-api')
SERVER = API / 'server.js'


def sub_once(s, old, new, label):
    if old not in s:
        if new in s:
            print(f'[skip] {label}: 已打过补丁')
            return s
        raise SystemExit(f'PATCH_FAIL[{label}]: anchor not found')
    return s.replace(old, new, 1)


s = SERVER.read_text(encoding='utf-8')

# 1) crypto import
s = sub_once(s,
    "import dotenv from 'dotenv'\n",
    "import dotenv from 'dotenv'\nimport crypto from 'node:crypto'\n",
    'crypto-import')

# 2) artifact 签名 URL 放行（仅供 <img>/<iframe> 免 Bearer 加载，7 天有效）
anchor_name = "        const name = decodeURIComponent(seg.slice('artifacts/'.length))\n"
signed_block = anchor_name + """        // 短期签名 URL：编辑器卡片里的 <img>/<iframe> 无法带 Bearer，凭 HMAC 放行
        const signed = (() => {
          const exp = Number(req.query?.exp || 0)
          const sig = String(req.query?.sig || '')
          if (!exp || exp < Date.now() || !sig) return false
          const secret = process.env.AGENT_ARTIFACT_SECRET || process.env.RESOURCE_ADMIN_TOKEN || 'huaqi-agent'
          const expect = crypto.createHmac('sha256', secret).update(`${name}|${exp}`).digest('hex')
          return sig.length === expect.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))
        })()
"""
s = sub_once(s, anchor_name, signed_block, 'signed-url-verify')
s = sub_once(s,
    "        if (!name.startsWith(reg.artifactOwnerSlug(userId) + '_')) {",
    "        if (!signed && !name.startsWith(reg.artifactOwnerSlug(userId) + '_')) {",
    'signed-url-guard')

# 3) 工作台专用接口（放在 teacher handout-documents 路由之前）
endpoint_anchor = "app.all(/^\\/api\\/teacher\\/handout-documents(\\/.*)?$/, async (req, res) => {\n"
endpoint = """// ── 教辅工作台：插入动态 3D 演示（由 Agent Tool 真实生成，非伪造） ──
app.post('/api/teacher/handout/dynamic-3d', async (req, res) => {
  try {
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    const stem = String(req.body?.stem || '').trim().slice(0, 1200)
    if (!stem) return res.status(400).json({ success: false, message: '请先输入题目文字' })
    const reg = await import('./server/agent/toolRegistry.js')
    const { classifyGeometryMode } = await import('./server/agent/geometryMode.js')
    const mode = classifyGeometryMode({ stem, analysis: String(req.body?.analysis || '') })
    const ctx = {
      userId,
      traceId: `handout3d_${Date.now()}`,
      artifactDir: process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent',
    }
    const defaultGeometry = {
      vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
      hinge: ['A', 'C'], moving_points: ['D'],
      faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
    }
    const r = await reg.invokeTool('Tool_MakeDynamicGGB', {
      subject: '数学', grade_level: '高中',
      title: String(req.body?.title || '动态几何演示'),
      stem,
      geometry_constraints: req.body?.geometry_constraints || defaultGeometry,
      dynamic_params: req.body?.dynamic_params || { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
      keyframes: req.body?.keyframes || [0, 45, 90],
    }, ctx)
    if (!r.success) {
      return res.status(500).json({ success: false, message: r.error?.message || '动态模型生成失败' })
    }
    const exp = Date.now() + 7 * 24 * 3600 * 1000
    const secret = process.env.AGENT_ARTIFACT_SECRET || process.env.RESOURCE_ADMIN_TOKEN || 'huaqi-agent'
    const sign = (a) => a ? `/api/agent/artifacts/${encodeURIComponent(a.name)}?exp=${exp}&sig=${crypto.createHmac('sha256', secret).update(`${a.name}|${exp}`).digest('hex')}` : null
    const a = r.data.artifacts || {}
    return res.status(200).json({
      success: true,
      mode: mode.mode,
      generatedBy: 'Tool_MakeDynamicGGB',
      keyframes: r.data.keyframes,
      animation: r.data.animation,
      frames: (a.frames || []).map((f) => ({ angle: f.angle, name: f.name, url: sign(f) })),
      ggb: { name: a.ggb?.name, url: sign(a.ggb) },
      preview: { name: a.preview?.name, url: sign(a.preview) },
      handout: { name: a.handout?.name, url: sign(a.handout) },
    })
  } catch (e) {
    console.error('[handout-dynamic-3d]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '动态演示生成失败' })
  }
})

"""
s = sub_once(s, endpoint_anchor, endpoint + endpoint_anchor, 'dynamic-3d-endpoint')

SERVER.write_text(s, encoding='utf-8')
print('[done] 生产接口 + 签名 URL 补丁完成')
