import type { PlanningReport } from '../../types/planning'

export default function OrchestrationMetaCard({ report }: { report: PlanningReport }) {
  const meta = report.orchestrationMeta
  if (!meta?.providersUsed?.length) return null

  return (
    <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/[0.05] p-4">
      <h3 className="mb-2 text-sm font-semibold text-[#0A9FCF]">多 AI 协同审查</h3>
      <p className="mb-2 text-xs text-[#4E5969]">
        参与角色：{meta.providersUsed.join(' → ')}
        {meta.reviewRequired && (
          <span className="ml-2 text-[#D97706]">（经质检修订）</span>
        )}
      </p>
      {meta.finalNotes && (
        <p className="mb-2 text-xs text-[#4E5969]">{meta.finalNotes}</p>
      )}
      {meta.reviewerNotes && meta.reviewerNotes.length > 0 && (
        <ul className="list-inside list-disc text-xs text-[#D97706]/80">
          {meta.reviewerNotes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
