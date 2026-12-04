/**
 * 纠错语料静默埋点（前端封装）
 *
 * 铁律：
 *   1. fire-and-forget —— 绝不 await、绝不阻塞用户操作、绝不弹错；
 *   2. 只传内容与上下文，不传 user_id（后端从 Bearer token 反查）；
 *   3. 任何异常都被吞掉，埋点失败不能让文档/规划业务受损。
 */
export type CorrectionAction =
  | 'geometry_redraw'
  | 'formula_edit'
  | 'plan_reject'
  | 'plan_regenerate'
  | 'question_fix'

export interface CorrectionPayload {
  action_type: CorrectionAction
  before_content?: string
  after_content?: string
  reason?: string
  subject?: string
  grade_level?: string
  province?: string
  context_type?: 'handout_document' | 'study_plan' | 'question'
  context_id?: string
  metadata?: Record<string, unknown>
}

/** 静默写入一条纠错语料；返回 void，调用方不需要处理任何结果 */
export function recordCorrection(payload: CorrectionPayload): void {
  try {
    const token = localStorage.getItem('huaqi.auth.token') || ''
    void fetch('/api/user-corrections', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => { /* 静默：埋点永远不影响主流程 */ })
  } catch {
    /* 静默 */
  }
}
