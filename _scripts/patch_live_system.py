"""把「政策 RAG 校验」与「异步通知中枢」注入线上 server.js（幂等）。

⚠️ 通知路由必须注册在 teacher catch-all 之前，否则 /api/notifications 会被吃掉。
"""
from pathlib import Path

P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')

REG_START = '// ─── 异步通知中枢（全站铃铛，必须在 catch-all 之前）───'
REG_END = 'registerNotificationRoutes(app)\n}\n\n'
if REG_START in s:
    i = s.index(REG_START)
    j = s.index(REG_END, i) + len(REG_END)
    s = s[:i] + s[j:]

anchor = '// ─── 教师资源库 / 错题→针对性作业（终极形态缝合，必须在 catch-all 之前）───'
if anchor not in s:
    raise SystemExit('PATCH ANCHOR NOT FOUND: teacher resource registration')

reg_block = """// ─── 异步通知中枢（全站铃铛，必须在 catch-all 之前）───
const notifyMod = await import('./server/teacher/notificationRoutes.js')
if (typeof notifyMod?.registerNotificationRoutes === 'function') {
  notifyMod.registerNotificationRoutes(app)
}

"""
s = s.replace(anchor, reg_block + anchor, 1)

# 1) 家长提交微卷审核 → 老师待办红点
old = """      return res.status(200).json({ success: true, task: q })
    }

    if (seg0 === 'nodes' && seg1 && seg2 === 'simulate-risk' && method === 'POST') {"""
new = """      try {
        const nn = await import('./server/teacher/notificationStore.js')
        await nn.createNotification({
          userId: owner.teacher_id, type: 'remedy_request',
          title: '家长提交补救微卷审核申请',
          content: `${b.node_title || '规划节点'}：家长申请生成补救微卷，请到待办中心审核。`,
          link: '/teacher/tasks', actorId: parentUserId,
          refType: 'remedy_request', refId: q.id,
        })
      } catch (e) { console.warn('[notify] 家长申请通知失败', e?.message || e) }
      return res.status(200).json({ success: true, task: q })
    }

    if (seg0 === 'nodes' && seg1 && seg2 === 'simulate-risk' && method === 'POST') {"""
if '家长提交补救微卷审核申请' not in s:
    if old not in s:
        raise SystemExit('PATCH ANCHOR NOT FOUND: submit-review')
    s = s.replace(old, new, 1)

# 2) 老师审核通过并推送作业 → 学生红点
old2 = "      return res.status(200).json({ success: true, task: t, assignment })"
new2 = """      if (assignment) {
        try {
          const nn = await import('./server/teacher/notificationStore.js')
          const stuId = await nn.resolveStudentUserId(t.student_id)
          if (stuId) {
            await nn.createNotification({
              userId: stuId, type: 'assignment_pushed',
              title: '老师布置了新作业',
              content: `${assignment.title || '补救微卷'} 已推送，请到「我的作业」在线作答。`,
              link: '/student/assignments', actorId: teacherId,
              refType: 'assignment', refId: assignment.id,
            })
          }
        } catch (e) { console.warn('[notify] 作业推送通知失败', e?.message || e) }
      }
      return res.status(200).json({ success: true, task: t, assignment })"""
if '已推送，请到「我的作业」在线作答' not in s:
    if old2 not in s:
        raise SystemExit('PATCH ANCHOR NOT FOUND: approve task')
    s = s.replace(old2, new2, 1)

# 3) 生成规划时把当前用户 id 交给政策校验日志
s = s.replace('const draft = await generatePlan(profile)',
              'const draft = await generatePlan(profile, { userId: teacherId })')

# 4) 把政策校验结果写入 constraints（供前端/验收查看）
old4 = "          weekly_hours: profile.subjective_state?.study_hours_week || 10,"
new4 = """          weekly_hours: profile.subjective_state?.study_hours_week || 10,
          policy_check: {
            action: draft.policy_action || 'none',
            violations: draft.policy_violations || [],
            sources: draft.policy_sources || [],
          },"""
if 'policy_check:' not in s:
    if old4 not in s:
        raise SystemExit('PATCH ANCHOR NOT FOUND: constraints')
    s = s.replace(old4, new4, 1)

P.write_text(s, encoding='utf-8')
print('PATCHED')
