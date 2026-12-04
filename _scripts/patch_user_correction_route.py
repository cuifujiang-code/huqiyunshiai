#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""线上 server.js 注入「纠错语料飞轮」路由 + 规划驳回重推路由。

禁止整文件覆盖服务器 server.js（服务器版有独有路由）。
用法：scp 到服务器后 python3 patch_user_correction_route.py
"""
from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')
changed = False

# ─── 1) 纠错语料写入接口 ───
if '/api/user-corrections' not in s:
    anchor = "// ─── 教辅排版工作台：文档持久化（Bearer 身份 + 本人隔离）───"
    assert anchor in s, 'anchor-1 not found: handout documents route'
    block = anchor + r'''

// ─── 纠错语料飞轮：静默埋点接收（用户身份从 token 反查）───
app.all(/^\/api\/user-corrections(\/.*)?$/, async (req, res) => {
  if (req.method === 'GET') {
    try {
      const store = await import('./server/teacher/userCorrectionStore.js')
      return res.status(200).json({ success: true, stats: await store.stats() })
    } catch (e) {
      return res.status(500).json({ success: false, message: e?.message || '统计失败' })
    }
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  }
  try {
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    const store = await import('./server/teacher/userCorrectionStore.js')
    const saved = await store.createCorrection(userId, req.body || {})
    // 埋点接口永远返回成功，前端不需要感知失败
    return res.status(200).json({ success: true, saved: !!saved })
  } catch (e) {
    console.warn('[user-corrections]', e?.message || e)
    return res.status(200).json({ success: true, saved: false })
  }
})'''
    s = s.replace(anchor, block, 1)
    changed = True

# ─── 2) 规划「驳回并重新生成」接口 ───
if "seg0 === 'regenerate'" not in s:
    anchor2 = """    // 规划详情
    if (seg0 === 'plans' && seg1 && method === 'GET') {"""
    assert anchor2 in s, 'anchor-2 not found: study-plan details route'
    block2 = r'''    // 家长驳回 + 按意见重新推演（同时写入纠错语料飞轮）
    if (seg0 === 'regenerate' && seg1 && method === 'POST') {
      const old = await store.getPlanWithNodes(teacherId, seg1)
      if (!old) return res.status(404).json({ success: false, message: '规划不存在或无权访问' })
      const reason = String(req.body?.reason || '').trim()
      const profile = await store.getProfile(teacherId, old.plan.student_id)
      if (!profile) return res.status(404).json({ success: false, message: '学生档案不存在或无权访问' })

      const { generatePlan } = await import('./server/teacher/studyPlanGenerator.js')
      const draft = await generatePlan(profile, { userId: teacherId, correctionReason: reason })
      const saved = await store.createPlanWithNodes(teacherId, {
        student_id: profile.id,
        plan_type: req.body?.plan_type || old.plan.plan_type || 'score',
        title: draft.title,
        target: draft.target,
        constraints: {
          budget_monthly: profile.family_context?.budget_monthly || 0,
          anxiety_level: profile.subjective_state?.anxiety_level || 3,
          weekly_hours: profile.subjective_state?.study_hours_week || 10,
          policy_check: {
            action: draft.policy_action || 'none',
            violations: draft.policy_violations || [],
            sources: draft.policy_sources || [],
          },
          corrected_from: seg1,
          correction_reason: reason,
        },
        roadmap_summary: draft.roadmap_summary,
        strategy_note: draft.strategy_note,
        generated_by: draft.generated_by || 'ai',
        ai_model: 'doubao',
        nodes: draft.nodes,
      })

      // 静默埋点：驳回意见 + 前后两版规划，是私有模型最稀缺的监督信号
      try {
        const cs = await import('./server/teacher/userCorrectionStore.js')
        const brief = (p, nodes) => JSON.stringify({
          title: p?.title || '',
          roadmap_summary: p?.roadmap_summary || '',
          nodes: (nodes || []).map((n) => ({ title: n.title, description: n.description })),
        }).slice(0, 20000)
        const before = brief(old.plan, old.nodes)
        const after = brief(saved.plan, saved.nodes)
        const common = {
          subject: String(old.plan.title || '').includes('数学') ? '数学' : '数学',
          grade_level: profile.grade || '高中',
          province: profile.region || '浙江',
          context_type: 'study_plan',
          context_id: seg1,
        }
        await cs.createCorrections(teacherId, [
          { ...common, action_type: 'plan_reject', before_content: before, after_content: '',
            reason, metadata: { new_plan_id: saved.plan.id } },
          { ...common, action_type: 'plan_regenerate', before_content: before, after_content: after,
            reason, metadata: { new_plan_id: saved.plan.id, policy_action: draft.policy_action } },
        ])
      } catch (e) {
        console.warn('[study-plan] 纠错语料静默埋点失败', e?.message || e)
      }

      return res.status(200).json({ success: true, ...saved,
        generated_by: draft.generated_by, policy_action: draft.policy_action })
    }

''' + anchor2
    s = s.replace(anchor2, block2, 1)
    changed = True

if not changed:
    print('ALREADY_PATCHED')
else:
    P.write_text(s, encoding='utf-8')
    print('PATCHED')
