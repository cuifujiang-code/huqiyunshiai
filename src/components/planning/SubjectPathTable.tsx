import type { SubjectPath } from '../../types/planning'

interface Props {
  subjectPaths: SubjectPath[]
  /** 点击知识点旁的「靶向练习」：交给上层弹出巩固微卷 */
  onGenerateExam?: (knowledgePoint: string, subject?: string) => void
}

function StarRating({ count }: { count: number }) {
  const stars = Math.min(5, Math.max(1, Math.round(count)))
  return (
    <span className="text-[#D97706]" aria-label={`${stars}星`}>
      {'★'.repeat(stars)}
      <span className="text-[#4E5969]">{'★'.repeat(5 - stars)}</span>
    </span>
  )
}

export default function SubjectPathTable({ subjectPaths, onGenerateExam }: Props) {
  return (
    <section className="rounded-2xl border border-blue-500/20 bg-white/60 p-5 sm:p-6">
      <h3 className="mb-4 flex items-center gap-2 text-lg font-semibold text-[#165DFF]">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/20 text-sm">3</span>
        学科路径规划
      </h3>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="border-b border-[#E5E6EB] text-xs text-[#4E5969]">
              <th className="pb-3 pr-4 font-medium">学科</th>
              <th className="pb-3 pr-4 font-medium">重要性</th>
              <th className="pb-3 pr-4 font-medium">时间占比</th>
              <th className="pb-3 pr-4 font-medium">关键知识点</th>
              <th className="pb-3 font-medium">推荐资源</th>
              <th className="pb-3 pl-3 font-medium">靶向练习</th>
            </tr>
          </thead>
          <tbody>
            {subjectPaths.map((row) => (
              <tr key={row.subject} className="border-b border-[#E5E6EB]/80 last:border-0">
                <td className="py-3 pr-4 font-medium text-[#1D2129]">{row.subject}</td>
                <td className="py-3 pr-4">
                  <StarRating count={row.importance} />
                </td>
                <td className="py-3 pr-4 text-[#4E5969]">{row.timePercent}%</td>
                <td className="py-3 pr-4 text-[#4E5969]">
                  <div className="flex flex-wrap gap-1.5">
                    {row.keyKnowledgePoints.map((kp) => (
                      <button
                        key={kp}
                        type="button"
                        disabled={!onGenerateExam}
                        onClick={() => onGenerateExam?.(kp, row.subject)}
                        title={`为「${kp}」生成 10 道针对性真题`}
                        className="rounded-md bg-blue-50 px-2 py-0.5 text-xs text-[#165DFF] transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {kp}
                      </button>
                    ))}
                  </div>
                </td>
                <td className="py-3 text-[#4E5969]">{row.resourceTypes.join('、')}</td>
                <td className="py-3 pl-3">
                  {row.keyKnowledgePoints[0] && onGenerateExam && (
                    <button
                      type="button"
                      onClick={() => onGenerateExam(row.keyKnowledgePoints[0], row.subject)}
                      className="whitespace-nowrap rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500"
                    >
                      生成微卷
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
