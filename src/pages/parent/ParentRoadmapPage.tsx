/**
 * 家长端 · 动态学涯作战地图
 *
 * 流程：建档 → AI 生成阶段规划（存 study_plans / plan_nodes）→ 时间轴可视化
 * 设计：顶部目标概览 + 横向阶段甘特 + 逐节点详情卡（达标率/辅导方式/状态灯）
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { daysBetween, fmtDate } from '../../lib/dateSafe'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import StudentProfileView from '../../components/student/StudentProfileView'
import type { StudentDetailData } from '../../components/student/StudentProfileView'
import NotificationBell from '../../components/layout/NotificationBell'

/** 题目内容里的 $...$ 渲染成公式（弹窗里不能直接显示 LaTeX 源码） */
function renderStem(html: string): string {
  const esc = (v: string) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const stripped = String(html || '').replace(/<img[^>]*>/gi, '［图］').replace(/<(?!\/?span)[^>]+>/g, ' ')
  return stripped
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, l) => {
      try { return katex.renderToString(l.trim(), { throwOnError: false, displayMode: true, strict: 'ignore' }) } catch { return esc(l) }
    })
    .replace(/\$([^$\n]+?)\$/g, (_m, l) => {
      try { return katex.renderToString(l.trim(), { throwOnError: false, strict: 'ignore' }) } catch { return esc(l) }
    })
}

interface Profile {
  id: string
  name: string
  grade: string
  academic_baseline?: any
  family_context?: any
  subjective_state?: any
  target_colleges?: any[]
}

interface PlanNode {
  id: string
  node_type: string
  title: string
  description: string
  period_start: string
  period_end: string
  granularity: string
  metric?: { name?: string; target?: number; current?: number; unit?: string } | null
  delivery_mode?: string | null
  status: string
  risk_level: string
  sort_order: number
}

interface Plan {
  id: string
  title: string
  target: any
  roadmap_summary?: string
  strategy_note?: string
  status: string
  generated_by?: string
}

const DELIVERY_LABEL: Record<string, string> = {
  self_study: '自学',
  group_class: '班课',
  one_on_one: '一对一',
  ai_tutor: 'AI 陪练',
}

const STATUS_META: Record<string, { text: string; cls: string; dot: string }> = {
  pending: { text: '待启动', cls: 'bg-slate-100 text-slate-600', dot: 'bg-slate-300' },
  active: { text: '进行中', cls: 'bg-blue-50 text-blue-700', dot: 'bg-blue-500' },
  at_risk: { text: '需关注', cls: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  achieved: { text: '已达标', cls: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  failed: { text: '未达标', cls: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
}

/** 诊断飞轮写入的是 risk_level=red；前端必须以它为准显示红灯，不能被 status 降级成琥珀 */
const RED_META = { text: '红灯预警', cls: 'bg-red-100 text-red-700', dot: 'bg-red-500' }



export default function ParentRoadmapPage() {
  const [step, setStep] = useState<'form' | 'plan'>('form')
  const [dash, setDash] = useState<any>(null)          // 家长视角数据
  const [bindCode, setBindCode] = useState('')
  const [binding, setBinding] = useState(false)
  const [bindErr, setBindErr] = useState('')
  const [remedyOpen, setRemedyOpen] = useState(false)
  const [remedy, setRemedy] = useState<any>(null)
  const [remedyLoading, setRemedyLoading] = useState(false)
  const [remedyNodeId, setRemedyNodeId] = useState('')
  const [sent, setSent] = useState(false)
  const hasTeacher = Boolean(dash?.students?.[0]?.hasTeacher)
  const [activeIdx, setActiveIdx] = useState(0)
  const [form, setForm] = useState({
    name: '小明',
    province: '浙江',
    grade: '高一',
    subject: '数学',
    score: 46,
    target: '浙江大学 · 计算机',
    targetScore: 680,
    budget: 1500,
    anxiety: 4,
    weak: '函数单调性、立体几何',
    subjects: ['物理', '化学'] as string[],
    motivation: 3,
    studyHours: 10,
    parentAvailability: '周末',
  })
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [nodes, setNodes] = useState<PlanNode[]>([])
  // 驳回重推：家长写明意见 → 后端静默写入纠错语料 → AI 按意见重新推演
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [regenerating, setRegenerating] = useState(false)
  const [profile, setProfile] = useState<Profile | null>(null)
  // 「学情详情」Tab：与老师端复用同一个 StudentProfileView
  const [tab, setTab] = useState<'roadmap' | 'detail'>('roadmap')
  const [detail, setDetail] = useState<StudentDetailData | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailErr, setDetailErr] = useState('')

  const api = useCallback(async (path: string, opts: RequestInit = {}) => {
    const token = localStorage.getItem('huaqi.auth.token') || ''
    const res = await fetch(`/api/study-plan${path}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers || {}),
      },
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || j?.success === false) throw new Error(j?.message || `请求失败（${res.status}）`)
    return j
  }, [])

  // 家长视角：拉取绑定的孩子与其规划（未绑定不返回任何学生数据）
  const loadDashboard = useCallback(async () => {
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/parent/dashboard', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const j = await res.json()
      if (j?.success) setDash(j)
    } catch { /* ignore */ }
  }, [])

  useEffect(() => { void loadDashboard() }, [loadDashboard])

  // 有绑定就渲染孩子的规划
  useEffect(() => {
    if (!dash?.bound) return
    const cur = dash.students?.[activeIdx] || dash.students?.[0]
    if (!cur) return
    setProfile(cur.profile)
    if (!cur.plan) { setStep('form'); setPlan(null); setNodes([]); return }
    setPlan(cur.plan)
    setNodes(cur.nodes || [])
    setStep('plan')
  }, [dash, activeIdx])

  // 家长端详情：后端以家长身份 + 绑定表反查，前端只传自己的 profile id
  useEffect(() => {
    if (tab !== 'detail' || !dash?.bound) return
    const cur = dash.students?.[activeIdx] || dash.students?.[0]
    const sid = cur?.profile?.id
    if (!sid) return
    let alive = true
    setDetailLoading(true)
    setDetailErr('')
    setDetail(null)
    const token = localStorage.getItem('huaqi.auth.token') || ''
    fetch(`/api/parent/students/${sid}/detail`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async (res) => {
        const j = await res.json().catch(() => ({}))
        if (!res.ok || !j?.success) throw new Error(j?.message || '加载学情详情失败')
        if (alive) setDetail(j)
      })
      .catch((e: any) => { if (alive) setDetailErr(e?.message || '加载学情详情失败') })
      .finally(() => { if (alive) setDetailLoading(false) })
    return () => { alive = false }
  }, [tab, dash, activeIdx])

  const openRemedy = async (nodeId: string) => {
    setRemedyOpen(true)
    setRemedyNodeId(nodeId)
    setSent(false)
    setRemedy(null)
    setRemedyLoading(true)
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch(`/api/parent/nodes/${nodeId}/remedy`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const j = await res.json()
      setRemedy(j?.success ? j : { error: j?.message || '生成失败' })
    } catch (e: any) {
      setRemedy({ error: e?.message || '生成失败' })
    } finally {
      setRemedyLoading(false)
    }
  }

  const sendToTeacher = async () => {
    if (!remedyNodeId) return
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch(`/api/parent/nodes/${remedyNodeId}/submit-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          node_title: remedy?.node?.title || '',
          topics: remedy?.topics || [],
          advice: remedy?.advice || '',
          questionCount: remedy?.questionCount || 0,
        }),
      })
      const j = await res.json()
      if (!res.ok || !j?.success) throw new Error(j?.message || '提交失败')
      setSent(true)
    } catch (e: any) {
      setRemedy((prev: any) => ({ ...prev, error: e?.message || '提交失败' }))
    }
  }

  /** 无老师：直接把这套微卷写进学生自己的作业 */
  const selfAssign = async () => {
    if (!remedyNodeId) return
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch(`/api/parent/nodes/${remedyNodeId}/self-assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          title: remedy?.node?.title || '',
          questions: remedy?.questions || [],
        }),
      })
      const j = await res.json()
      if (!res.ok || !j?.success) throw new Error(j?.message || '生成失败')
      setSent(true)
    } catch (e: any) {
      setRemedy((prev: any) => ({ ...prev, error: e?.message || '生成失败' }))
    }
  }

  const doBind = async () => {
    setBinding(true)
    setBindErr('')
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/parent/bindings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ bindCode: bindCode.trim() }),
      })
      const j = await res.json()
      if (!res.ok || !j?.success) throw new Error(j?.message || '绑定失败')
      setBindCode('')
      await loadDashboard()
    } catch (e: any) {
      setBindErr(e?.message || '绑定失败')
    } finally {
      setBinding(false)
    }
  }

  const generate = async () => {
    setLoading(true)
    setErr('')
    try {
      const profilePayload = {
        name: form.name,
        grade: form.grade,
        province: form.province,
        region: form.province,
        subject: form.subject,
        subject_plan: { first_choice: form.subjects, second_choice: [], confirmed: form.subjects.length === 3 },
        target_colleges: [{
          university: form.target.split('·')[0].trim(),
          major: form.target.split('·')[1]?.trim() || '',
          score_target: form.targetScore,
          tier: 'reach',
        }],
        family_context: { budget_monthly: form.budget, parent_availability: form.parentAvailability },
        subjective_state: { anxiety_level: form.anxiety, motivation: form.motivation, study_hours_week: form.studyHours },
        academic_baseline: {
          total_score: form.score,
          by_subject: { [form.subject]: form.score },
          weak_topics: form.weak.split(/[、,，]/).map((s) => s.trim()).filter(Boolean),
        },
      }
      const created = await api('/generate', {
        method: 'POST',
        body: JSON.stringify({ profile: profilePayload }),
      })
      setPlan(created.plan)
      setNodes(created.nodes || [])
      setProfile({ id: created.plan.student_id, name: form.name, grade: form.grade })
      setStep('plan')
    } catch (e: any) {
      setErr(e?.message || '生成失败')
    } finally {
      setLoading(false)
    }
  }

  /** 驳回当前规划并按家长意见重新推演（纠错语料由后端静默落库） */
  const regenerate = async () => {
    if (!plan?.id) return
    const reason = rejectReason.trim()
    if (!reason) { setErr('请写下希望调整的地方，我们再重新推演'); return }
    setRegenerating(true)
    setErr('')
    try {
      const created = await api(`/regenerate/${plan.id}`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setPlan(created.plan)
      setNodes(created.nodes || [])
      setRejectOpen(false)
      setRejectReason('')
      void loadDashboard()
    } catch (e: any) {
      setErr(e?.message || '重新推演失败，请稍后再试')
    } finally {
      setRegenerating(false)
    }
  }

  const stats = useMemo(() => {
    if (!nodes.length) return { totalDays: 0, done: 0, risk: 0, avgRate: 0 }
    const start = nodes.reduce((m, n) => (n.period_start < m ? n.period_start : m), nodes[0].period_start)
    const end = nodes.reduce((m, n) => (n.period_end > m ? n.period_end : m), nodes[0].period_end)
    const rates = nodes
      .map((n) => {
        const c = Number(n.metric?.current ?? 0)
        const t = Number(n.metric?.target ?? 1) || 1
        return Math.min(1, c / t)
      })
      .filter((v) => Number.isFinite(v))
    return {
      totalDays: daysBetween(start, end),
      done: nodes.filter((n) => n.status === 'achieved').length,
      risk: nodes.filter((n) => n.risk_level === 'red' || n.status === 'at_risk').length,
      avgRate: rates.length ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 100) : 0,
    }
  }, [nodes])

  const gantt = useMemo(() => {
    if (!nodes.length) return []
    const start = nodes.reduce((m, n) => (n.period_start < m ? n.period_start : m), nodes[0].period_start)
    const end = nodes.reduce((m, n) => (n.period_end > m ? n.period_end : m), nodes[0].period_end)
    const span = Math.max(1, daysBetween(start, end))
    return nodes.map((n) => ({
      ...n,
      left: (daysBetween(start, n.period_start) / span) * 100,
      width: Math.max(4, (daysBetween(n.period_start, n.period_end) / span) * 100),
    }))
  }, [nodes])

  return (
    <div className="min-h-screen bg-[#f6f8fb]">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1180px] items-center gap-3 px-6 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">祺</div>
          <div>
            <h1 className="text-[15px] font-semibold text-slate-800">学涯作战地图</h1>
            <p className="text-[11px] text-slate-500">华祺云师AI · 为每一步提分负责</p>
          </div>
          <div className="ml-auto"><NotificationBell /></div>
          {dash?.bound && (dash.students?.length || 0) > 1 && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-500">当前孩子</span>
              <select
                value={activeIdx}
                onChange={(e) => setActiveIdx(Number(e.target.value))}
                className="rounded-md border border-slate-200 px-2.5 py-1.5 text-[13px] text-slate-700 outline-none focus:border-blue-400"
              >
                {dash.students.map((st: any, i: number) => (
                  <option key={st.profile?.id || i} value={i}>
                    {st.profile?.name}（{st.profile?.grade}）
                  </option>
                ))}
              </select>
            </div>
          )}

          {step === 'plan' && (
            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={() => { setRejectReason(''); setRejectOpen(true) }}
                className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-sm text-blue-700 hover:bg-blue-100"
              >
                这条规划不合适？说明原因重推
              </button>
              <button
                onClick={() => { setStep('form'); setPlan(null); setNodes([]) }}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
              >
                重新建档
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1180px] px-6 py-6">
        {/* 双视图切换：宏观路线图 / 学情详情（与老师端同款） */}
        {dash?.bound && (
          <div className="mb-5 inline-flex rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
            <button
              onClick={() => setTab('roadmap')}
              className={`rounded-md px-5 py-2 text-[13px] font-medium transition ${tab === 'roadmap' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
            >
              学涯路线图
            </button>
            <button
              onClick={() => setTab('detail')}
              className={`rounded-md px-5 py-2 text-[13px] font-medium transition ${tab === 'detail' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
            >
              学情详情
            </button>
          </div>
        )}

        {dash?.bound && tab === 'detail' && (
          detailLoading ? (
            <div className="flex h-64 items-center justify-center rounded-xl border border-slate-200 bg-white">
              <span className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
            </div>
          ) : detailErr || !detail ? (
            <div className="rounded-xl border border-red-100 bg-red-50 px-5 py-4 text-[13px] text-red-700">
              {detailErr || '暂无学情数据'}
            </div>
          ) : (
            <StudentProfileView data={detail} showStudentHeader />
          )
        )}

        {/* 未绑定：引导输入绑定码（老师建档后提供） */}
        {dash && !dash.bound && (
          <div className="mx-auto max-w-[520px]">
            <div className="rounded-xl border border-slate-200 bg-white p-7 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-2xl">👨‍👩‍👧</div>
              <h2 className="mt-4 text-[17px] font-semibold text-slate-800">绑定你的孩子</h2>
              <p className="mt-1.5 text-[12px] leading-5 text-slate-500">
                向老师索取 6 位绑定码（老师建档后自动生成）<br />绑定成功后即可查看孩子的学涯路线图
              </p>

              <div className="mt-5 flex gap-2">
                <input
                  value={bindCode}
                  onChange={(e) => setBindCode(e.target.value.toUpperCase().slice(0, 8))}
                  placeholder="输入 6 位绑定码，如 6B57DB"
                  className="flex-1 rounded-md border border-slate-200 px-3 py-2.5 text-center font-mono text-[15px] tracking-widest outline-none focus:border-blue-400"
                />
                <button
                  onClick={doBind}
                  disabled={binding || !bindCode.trim()}
                  className="shrink-0 rounded-md bg-blue-600 px-5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {binding ? '绑定中…' : '绑定'}
                </button>
              </div>

              {bindErr && <p className="mt-3 rounded bg-red-50 px-3 py-2 text-[12px] text-red-700">{bindErr}</p>}

              <div className="mt-6 rounded-lg bg-slate-50 p-3 text-left text-[11px] leading-5 text-slate-500">
                <div className="mb-1 font-medium text-slate-600">绑定后你可以看到</div>
                <div>· 孩子当前的提分目标与剩余时间</div>
                <div>· 每周任务与达标情况（红灯自动提醒）</div>
                <div>· 建议的辅导形式与推荐讲义</div>
              </div>
            </div>
          </div>
        )}

        {tab === 'roadmap' && step === 'form' && dash?.bound !== false && (
          <div className="grid gap-6 lg:grid-cols-[1fr_420px]">
            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="text-[15px] font-semibold text-slate-800">第一步：建立学生档案</h2>
              <p className="mt-1 text-[12px] text-slate-500">
                档案越真实，规划越可信。系统会结合学情、家庭条件与主观状态推演路线。
              </p>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">学生姓名</span>
                  <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">省份（决定政策规则库）</span>
                  <select value={form.province} onChange={(e) => setForm({ ...form, province: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400">
                    {['浙江', '江苏', '广东', '山东', '北京', '上海', '全国'].map((p) => <option key={p}>{p}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">年级</span>
                  <select value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400">
                    {['高一', '高二', '高三', '初中', '小学'].map((g) => <option key={g}>{g}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">规划主学科</span>
                  <select value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400">
                    {['数学', '物理', '化学', '语文', '英语', '生物', '历史', '地理', '政治'].map((s) => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">{form.subject}当前分数</span>
                  <input type="number" value={form.score} onChange={(e) => setForm({ ...form, score: Number(e.target.value) })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">目标院校 · 专业</span>
                  <input value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">家庭月预算（元）</span>
                  <input type="number" value={form.budget} onChange={(e) => setForm({ ...form, budget: Number(e.target.value) })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">焦虑程度（1-5）· 当前 {form.anxiety}</span>
                  <input type="range" min={1} max={5} value={form.anxiety}
                    onChange={(e) => setForm({ ...form, anxiety: Number(e.target.value) })}
                    className="mt-3 w-full" />
                  {form.anxiety >= 4 && <span className="mt-1 block text-[11px] text-amber-600">系统会自动降低每周任务量，防止孩子崩溃</span>}
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">每周可学时长（小时）</span>
                  <input type="number" min={1} max={60} value={form.studyHours}
                    onChange={(e) => setForm({ ...form, studyHours: Number(e.target.value) })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">学习动力（1-5）· 当前 {form.motivation}</span>
                  <input type="range" min={1} max={5} value={form.motivation}
                    onChange={(e) => setForm({ ...form, motivation: Number(e.target.value) })}
                    className="mt-3 w-full" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-slate-600">家长可陪伴时间</span>
                  <select value={form.parentAvailability} onChange={(e) => setForm({ ...form, parentAvailability: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400">
                    {['工作日晚上', '周末', '每天', '基本没空'].map((v) => <option key={v}>{v}</option>)}
                  </select>
                </label>
                <div className="sm:col-span-2">
                  <span className="mb-1 block text-[12px] text-slate-600">选科意向（浙江 7 选 3，可多选）</span>
                  <div className="flex flex-wrap gap-2">
                    {['物理', '化学', '生物', '政治', '历史', '地理', '技术'].map((s) => {
                      const on = form.subjects.includes(s)
                      return (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setForm({
                            ...form,
                            subjects: on ? form.subjects.filter((x) => x !== s) : [...form.subjects, s].slice(0, 3),
                          })}
                          className={`rounded-md border px-3 py-1.5 text-[12px] transition ${on ? 'border-blue-500 bg-blue-50 font-medium text-blue-700' : 'border-slate-200 text-slate-600 hover:border-blue-300'}`}
                        >
                          {s}{on ? ' ✓' : ''}
                        </button>
                      )
                    })}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">已选 {form.subjects.length}/3 · 选科会影响可选专业范围与规划路径</p>
                </div>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[12px] text-slate-600">薄弱知识点（顿号分隔）</span>
                  <input value={form.weak} onChange={(e) => setForm({ ...form, weak: e.target.value })}
                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </label>
              </div>

              {err && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700">{err}</p>}

              <button onClick={generate} disabled={loading}
                className="mt-5 w-full rounded-lg bg-blue-600 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
                {loading ? 'AI 推演中（约 15 秒）…' : '生成学涯路线图'}
              </button>
            </section>

            <aside className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="text-[13px] font-semibold text-slate-800">系统会推演什么</h3>
              <ul className="mt-3 space-y-2.5 text-[12px] leading-5 text-slate-600">
                <li>① 从 {form.score} 分到目标分，需要几个阶段、每阶段多久</li>
                <li>② 预算 {form.budget} 元/月 下，哪些阶段该自学、哪些该上班课</li>
                <li>③ 焦虑 {form.anxiety}/5 时，任务量要不要压下来</li>
                <li>④ 每个阶段的达标线是多少，不达标怎么办</li>
              </ul>
              <div className="mt-5 rounded-lg bg-slate-50 p-3 text-[11px] leading-5 text-slate-500">
                规划由 AI 起草，建议经老师复核后再给孩子执行。系统不会用过去的年份或编造成绩。
              </div>
            </aside>
          </div>
        )}

        {tab === 'roadmap' && step === 'plan' && plan && (
          <div className="space-y-5">
            {/* 目标概览 */}
            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-start gap-6">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[17px] font-semibold text-slate-800">{plan.title}</h2>
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-600">
                      {plan.generated_by === 'ai' ? 'AI 起草' : '模板草案'}
                    </span>
                  </div>
                  <p className="mt-2 text-[13px] leading-6 text-slate-600">{plan.roadmap_summary}</p>
                  {plan.strategy_note && (
                    <p className="mt-2 text-[12px] leading-5 text-slate-500">策略：{plan.strategy_note}</p>
                  )}
                </div>
                <div className="grid shrink-0 grid-cols-3 gap-3">
                  {[
                    { k: '总周期', v: `${stats.totalDays} 天` },
                    { k: '阶段数', v: String(nodes.length) },
                    { k: '平均达标率', v: `${stats.avgRate}%` },
                  ].map((x) => (
                    <div key={x.k} className="rounded-lg bg-slate-50 px-4 py-3 text-center">
                      <div className="text-[10px] text-slate-500">{x.k}</div>
                      <div className="mt-1 text-[15px] font-semibold text-slate-800">{x.v}</div>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* 甘特条 */}
            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-slate-800">阶段时间轴</h3>
                <div className="flex items-center gap-3 text-[10px] text-slate-500">
                  <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-blue-500" />进行中</span>
                  <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-emerald-500" />已达标</span>
                  <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-amber-500" />需关注</span>
                  <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-red-500" />红灯预警</span>
                </div>
              </div>
              <div className="relative h-16">
                <div className="absolute inset-x-0 top-7 h-px bg-slate-200" />
                {gantt.map((n, i) => (
                  <div
                    key={n.id}
                    className="absolute top-3 h-8 rounded-md border text-[10px] leading-8 text-white shadow-sm"
                    style={{
                      left: `${n.left}%`,
                      width: `${n.width}%`,
                      background: n.risk_level === 'red' ? '#ef4444' : n.status === 'achieved' ? '#10b981' : n.status === 'at_risk' ? '#f59e0b' : '#3b82f6',
                      opacity: 0.92,
                      top: `${12 + (i % 2) * 22}px`,
                    }}
                    title={`${n.title}（${fmtDate(n.period_start)} → ${fmtDate(n.period_end)}）`}
                  >
                    <span className="block truncate px-1.5">{n.title.slice(0, 10)}</span>
                  </div>
                ))}
              </div>
            </section>

            {/* 节点详情 */}
            <section className="space-y-3">
              {nodes.map((n, idx) => {
                const isRed = n.risk_level === 'red'
                const st = isRed ? RED_META : STATUS_META[n.status] || STATUS_META.pending
                const cur = Number(n.metric?.current ?? 0)
                const tgt = Number(n.metric?.target ?? 1) || 1
                const pct = Math.min(100, Math.round((cur / tgt) * 100))
                return (
                  <div key={n.id} className="rounded-xl border border-slate-200 bg-white p-5">
                    <div className="flex flex-wrap items-start gap-4">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[12px] font-semibold text-slate-600">
                        {idx + 1}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-[14px] font-semibold text-slate-800">{n.title}</h4>
                          <span className={`rounded px-1.5 py-0.5 text-[10px] ${st.cls}`}>{st.text}</span>
                          {n.delivery_mode && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                              {DELIVERY_LABEL[n.delivery_mode] || n.delivery_mode}
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400">
                            {fmtDate(n.period_start)} → {fmtDate(n.period_end)}（{daysBetween(n.period_start, n.period_end)} 天）
                          </span>
                        </div>
                        <p className="mt-1.5 text-[12px] leading-5 text-slate-600">{n.description}</p>
                        {isRed && n.risk_reason && (
                          <p className="mt-1.5 rounded bg-red-50 px-2 py-1 text-[11px] leading-5 text-red-700">
                            🔴 {n.risk_reason}
                          </p>
                        )}

                        {(n.risk_level === 'red' || n.status === 'at_risk') && (
                          <button
                            onClick={() => openRemedy(n.id)}
                            className="mt-2.5 inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-red-700"
                          >
                            ⚠ 查看补救方案
                          </button>
                        )}

                        {n.metric && (
                          <div className="mt-2.5 max-w-md">
                            <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
                              <span>{n.metric.name || '达标率'}</span>
                              <span>{pct}%（目标 {Math.round(tgt * 100)}%）</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className={`h-full rounded-full ${pct >= 80 ? 'bg-emerald-500' : pct >= 60 ? 'bg-blue-500' : 'bg-amber-500'}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </section>

            <p className="pb-8 text-center text-[11px] text-slate-400">
              规划由 AI 起草，建议老师复核后执行 · 数据实时同步至 students/plan 表
            </p>
          </div>
        )}
      </main>

      {/* 补救方案弹窗 */}
      {remedyOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-800">AI 补救方案</h3>
                <p className="text-[11px] text-slate-500">
                  {remedy?.topics?.length ? `针对：${remedy.topics.join('、')}` : '正在分析薄弱点…'}
                </p>
              </div>
              <button onClick={() => setRemedyOpen(false)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100">✕</button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {remedyLoading && (
                <div className="flex items-center gap-2.5 rounded-lg bg-blue-50 px-3.5 py-3">
                  <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-blue-200 border-t-blue-600" />
                  <div>
                    <p className="text-[13px] font-medium text-blue-800">正在生成补救方案与微卷…</p>
                    <p className="text-[11px] text-blue-600">检索题目 + 排版 PDF 约需 10 秒，请稍候</p>
                  </div>
                </div>
              )}
              {remedy?.error && <p className="rounded bg-red-50 px-3 py-2 text-[12px] text-red-700">{remedy.error}</p>}

              {remedy && !remedy.error && (
                <div className="space-y-4">
                  <div className="rounded-lg bg-slate-50 p-3.5">
                    <div className="mb-1.5 text-[12px] font-semibold text-slate-700">给家长的行动建议</div>
                    <p className="whitespace-pre-line text-[12px] leading-6 text-slate-600">{remedy.advice}</p>
                  </div>

                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-slate-700">
                        微卷（{remedy.questionCount} 题）
                      </span>
                      {remedy.pdfBase64 && (
                        <a
                          href={`data:application/pdf;base64,${remedy.pdfBase64}`}
                          download={remedy.pdfName || '微卷.pdf'}
                          className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] text-blue-700 hover:bg-blue-100"
                        >
                          下载 PDF 微卷
                        </a>
                      )}
                    </div>
                    <div className="space-y-2">
                      {(remedy.questions || []).map((q: any, i: number) => (
                        <div key={q.id || i} className="rounded-md border border-slate-200 p-2.5 text-[12px] leading-5 text-slate-600">
                          <span className="mr-1 font-semibold text-slate-700">{i + 1}.</span>
                          <span
                            className="[&_.katex]:text-[13px]"
                            dangerouslySetInnerHTML={{ __html: renderStem(String(q.content || '')) }}
                          />
                          {q.difficulty ? <span className="ml-2 rounded bg-slate-100 px-1.5 text-[10px]">{q.difficulty}</span> : null}
                        </div>
                      ))}
                      {!remedy.questions?.length && <p className="text-[12px] text-slate-400">暂未检索到匹配题目，将由老师手动补充。</p>}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <span className="mr-auto text-[11px] text-slate-400">补救方案需老师审核后执行</span>
              <button onClick={() => setRemedyOpen(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">
                关闭
              </button>
              {hasTeacher ? (
                <button
                  onClick={sendToTeacher}
                  disabled={sent}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {sent ? '✓ 已发送，等待老师审核' : '发送给老师审核'}
                </button>
              ) : (
                <button
                  onClick={selfAssign}
                  disabled={sent}
                  className="rounded-lg bg-slate-300 px-4 py-2 text-sm font-medium text-slate-600 disabled:opacity-70"
                  title="未绑定老师，微卷会自动加入学生自己的学习任务"
                >
                  {sent ? '✓ 已加入学习任务' : '未绑定老师，已自动生成巩固微卷并加入学习任务'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 驳回并重推：意见会静默沉淀为纠错语料，同时直接进入下一版生成 */}
      {rejectOpen && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-800">告诉 AI 哪里不合适</h3>
              <button onClick={() => setRejectOpen(false)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100" aria-label="关闭">✕</button>
            </div>
            <p className="mt-1 text-[12px] text-slate-500">
              例如：任务量太大、想冲刺的专业选科不匹配、预算写错了。我们会按你的意见重新推演整条路线图。
            </p>
            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={4}
              placeholder="请具体写下希望调整的地方…"
              className="mt-3 w-full resize-none rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400"
            />
            {err && <p className="mt-2 rounded bg-red-50 px-3 py-2 text-[12px] text-red-700">{err}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setRejectOpen(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">取消</button>
              <button
                onClick={regenerate}
                disabled={regenerating || !rejectReason.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {regenerating ? '正在按意见重推（约 15 秒）…' : '按意见重新推演'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
