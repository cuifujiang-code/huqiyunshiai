import type { UniversityLookupResult } from '../../types/planning'

interface Props {
  lookup: UniversityLookupResult
  targetMajor: string
  onMajorChange: (major: string) => void
  onConfirm: () => void
  onCancel: () => void
  loading?: boolean
}

export default function PlanningUniversityConfirmModal({
  lookup,
  targetMajor,
  onMajorChange,
  onConfirm,
  onCancel,
  loading = false,
}: Props) {
  if (!lookup.matched) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
        <div className="max-w-md rounded-2xl border border-red-500/30 bg-[#FFFFFF] p-6 shadow-xl">
          <h3 className="mb-2 text-lg font-semibold text-[#F53F3F]">暂无权威录取数据</h3>
          <p className="mb-4 text-sm leading-relaxed text-[#86909C]">
            {lookup.message || '知识库中未找到匹配的院校数据，系统禁止 AI 自行编造分数线。'}
          </p>
          <button
            type="button"
            onClick={onCancel}
            className="w-full rounded-xl bg-[#E5E6EB] py-2.5 text-sm text-[#1D2129] hover:bg-[#343f52]"
          >
            返回修改
          </button>
        </div>
      </div>
    )
  }

  const adm = lookup.admission
  const isDegraded = lookup.degraded === true || adm?.is_estimate === true

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="max-w-lg rounded-2xl border border-[#165DFF]/30 bg-[#FFFFFF] p-6 shadow-xl">
        <h3 className="mb-1 text-lg font-semibold text-[#1D2129]">
          {isDegraded ? '目标院校数据（层级估算模式）' : '确认目标院校录取数据'}
        </h3>
        <p className="mb-4 text-xs text-[#86909C]">
          {isDegraded
            ? '以下数据为同层次院校录取区间估算值，非精确数据。AI 将基于此生成参考规划，志愿填报时请以教育考试院数据为准。'
            : '以下数据来自知识库，AI 将严格基于此生成规划并引用来源'}
        </p>

        {isDegraded && (
          <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-[#D97706]">
            ⚠️ 层级估算模式：当前目标「{lookup.university}」不在知识库精确收录范围，系统已基于
            {lookup.tier || '同层次'}院校录取区间生成估算数据。
          </div>
        )}

        <div className="mb-4 space-y-2 rounded-xl bg-[#F7F9FC] p-4 text-sm">
          <div className="flex justify-between">
            <span className="text-[#4E5969]">{isDegraded ? '目标层次' : '目标院校'}</span>
            <span className="font-medium text-[#1D2129]">{lookup.university}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#4E5969]">省份</span>
            <span className="text-[#1D2129]">{lookup.province}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#4E5969]">数据年份</span>
            <span className="text-[#1D2129]">{lookup.year}年</span>
          </div>
          {isDegraded ? (
            <>
              <div className="flex justify-between">
                <span className="text-[#4E5969]">录取分数区间</span>
                <span className="font-semibold text-[#D97706]">
                  {adm?.min_score ?? '—'} ~ {adm?.max_score ?? '—'} 分
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4E5969]">录取位次区间</span>
                <span className="font-semibold text-[#D97706]">
                  {adm?.min_rank != null ? adm.min_rank.toLocaleString() : '—'} ~ {adm?.max_rank != null ? adm.max_rank.toLocaleString() : '—'}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="flex justify-between">
                <span className="text-[#4E5969]">最低录取分</span>
                <span className="font-semibold text-[#00A870]">{adm?.min_score ?? '—'} 分</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4E5969]">最低位次</span>
                <span className="font-semibold text-[#00A870]">
                  {adm?.min_rank != null ? adm.min_rank.toLocaleString() : '—'}
                </span>
              </div>
            </>
          )}
          {adm?.elective_requirement && (
            <div className="flex justify-between">
              <span className="text-[#4E5969]">选科要求</span>
              <span className="text-[#1D2129]">{adm.elective_requirement}</span>
            </div>
          )}
        </div>

        <div className="mb-4">
          <label className="mb-1 block text-xs text-[#4E5969]">目标专业（知识库键名）</label>
          <input
            type="text"
            value={targetMajor}
            onChange={(e) => onMajorChange(e.target.value)}
            className="w-full rounded-xl border border-[#E5E6EB] bg-[#F7F9FC] px-3 py-2 text-sm text-[#1D2129]"
            placeholder="如：计算机科学与技术，或 通用"
          />
          <p className="mt-1 text-[10px] text-[#86909C]">当前匹配专业：{lookup.major}</p>
        </div>

        {lookup.citation && (
          <p className="mb-4 rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2 text-[10px] text-[#00A870]/90">
            {lookup.citation}
          </p>
        )}

        <div className="flex gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="flex-1 rounded-xl border border-[#E5E6EB] py-2.5 text-sm text-[#86909C] hover:bg-[#F7F9FC] disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className="flex-1 rounded-xl bg-[#165DFF] py-2.5 text-sm font-medium text-white hover:bg-[#1a6fe8] disabled:opacity-50"
          >
            {loading ? '生成中…' : '确认并生成规划'}
          </button>
        </div>
      </div>
    </div>
  )
}
