/**
 * 全局多智能体任务中心
 * - 常驻左下角，显示 pending/processing 任务的实时进度（2 秒轮询）。
 * - 任务进入终态自动弹窗通知，提供产物下载与结果摘要。
 * - 与右下角 AiCopilot 互不遮挡，不阻塞前台任何操作。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchAgentTask, isTerminal, listAgentTasks, TASK_TYPE_LABEL,
  type AgentTask,
} from '../../lib/agentTaskApi'

function statusLabel(s: string) {
  if (s === 'pending') return '已下发'
  if (s === 'processing') return '部门处理中'
  if (s === 'success') return '已完成'
  if (s === 'failed') return '未通过质检'
  return s
}

function statusColor(s: string) {
  if (s === 'success') return '#0a9b62'
  if (s === 'failed') return '#d92d20'
  if (s === 'processing') return '#165dff'
  return '#8a94a6'
}

async function downloadArtifact(task: AgentTask) {
  const art = task.result?.artifact || task.result?.artifacts?.ggb || null
  const name = art?.name
  if (!name) return
  const res = await fetch(`/api/agent/artifacts/${encodeURIComponent(name)}`)
  if (!res.ok) throw new Error('产物下载失败')
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 3000)
}

export default function AgentTaskCenter() {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('huaqi.auth.token') : null
  const [open, setOpen] = useState(false)
  const [tasks, setTasks] = useState<AgentTask[]>([])
  const [notice, setNotice] = useState<AgentTask | null>(null)
  const knownRef = useRef<Set<string>>(new Set())
  const initializedRef = useRef(false)
  const prevStatusRef = useRef<Map<string, string>>(new Map())

  const load = useCallback(async () => {
    if (!token) return
    try {
      const list = await listAgentTasks(20)
      const active = list.filter((t) => !isTerminal(t.status))
      setTasks((prev) => {
        const map = new Map(prev.map((t) => [t.taskId, t]))
        for (const t of list) map.set(t.taskId, t)
        return [...map.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 20)
      })
      if (!initializedRef.current) {
        initializedRef.current = true
        list.forEach((t) => knownRef.current.add(t.taskId))
      }
      // 新任务被受理 → 轻提示；终态变化 → 弹窗通知
      for (const t of list) {
        if (!knownRef.current.has(t.taskId)) {
          knownRef.current.add(t.taskId)
          if (t.status === 'pending') setNotice(t)
        } else if (isTerminal(t.status)) {
          const prev = prevStatusRef.current.get(t.taskId)
          if (prev && prev !== t.status) setNotice(t)
        }
        prevStatusRef.current.set(t.taskId, t.status)
      }
      // 精细刷新正在执行的任务进度
      for (const t of active) {
        void fetchAgentTask(t.taskId).then((fresh) => {
          setTasks((prev) => prev.map((x) => (x.taskId === fresh.taskId ? fresh : x)))
        }).catch(() => {})
      }
    } catch { /* 网络抖动不打扰用户 */ }
  }, [token])


  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 2000)
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [load])

  if (!token) return null
  const active = tasks.filter((t) => !isTerminal(t.status))

  return (
    <>
      <div className="fixed bottom-5 left-5 z-[65] print:hidden">
        {open && (
          <div className="mb-2 w-[330px] rounded-2xl border border-[#E5E6EB] bg-white p-3 shadow-xl">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold text-[#1D2129]">后台部门任务</span>
              <span className="text-xs text-[#86909C]">{active.length} 个进行中</span>
            </div>
            <div className="max-h-[320px] space-y-2 overflow-y-auto">
              {tasks.length === 0 && <div className="py-6 text-center text-xs text-[#86909C]">暂无任务，下发后这里会实时显示进度</div>}
              {tasks.map((t) => (
                <div key={t.taskId} className="rounded-xl border border-[#F0F1F3] bg-[#FAFBFC] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-[#1D2129]">{TASK_TYPE_LABEL[t.taskType] || t.taskType}</span>
                    <span className="shrink-0 text-[11px]" style={{ color: statusColor(t.status) }}>{statusLabel(t.status)}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#E5E6EB]">
                    <div className="h-full rounded-full transition-all" style={{ width: `${Math.max(3, t.progress || 0)}%`, background: statusColor(t.status) }} />
                  </div>
                  <div className="mt-1 truncate text-[11px] text-[#86909C]" title={t.message}>{t.message}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 rounded-full border border-[#165DFF]/20 bg-white px-3.5 py-2 text-xs font-medium text-[#165DFF] shadow-lg hover:bg-[#F5F8FF]"
          title="多智能体后台任务中心"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
          </svg>
          任务中心
          {active.length > 0 && <span className="rounded-full bg-[#165DFF] px-1.5 text-[10px] leading-4 text-white">{active.length}</span>}
        </button>
      </div>

      {notice && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4" onClick={() => setNotice(null)}>
          <div className="w-full max-w-md rounded-2xl border border-[#E5E6EB] bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-full" style={{ background: notice.status === 'success' ? '#E8FFF3' : '#FFF1F0' }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={statusColor(notice.status)} strokeWidth="2.4">
                  {notice.status === 'success' ? <path d="M5 13l4 4L19 7" /> : <path d="M12 8v5M12 17h.01" />}
                </svg>
              </span>
              <div>
                <div className="text-base font-semibold text-[#1D2129]">
                  {notice.status === 'success' ? '后台部门任务已完成' : '任务未通过质量闸门'}
                </div>
                <div className="text-xs text-[#86909C]">{TASK_TYPE_LABEL[notice.taskType] || notice.taskType}</div>
              </div>
            </div>
            <div className="mt-3 rounded-xl bg-[#F7F8FA] p-3 text-sm text-[#4E5969]">{notice.message}</div>
            {notice.result?.audit?.checks?.length ? (
              <div className="mt-2 space-y-1 text-xs text-[#86909C]">
                {notice.result.audit.checks.map((c: any) => (
                  <div key={c.label}>{c.pass ? '✓' : '✗'} {c.label}{c.detail ? ` · ${c.detail}` : ''}</div>
                ))}
              </div>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              {notice.result?.artifact?.name && (
                <button onClick={() => void downloadArtifact(notice).catch(() => {})} className="rounded-lg bg-[#165DFF] px-3.5 py-1.5 text-sm text-white">下载产物</button>
              )}
              <button onClick={() => setNotice(null)} className="rounded-lg border border-[#E5E6EB] px-3.5 py-1.5 text-sm text-[#4E5969]">知道了</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
