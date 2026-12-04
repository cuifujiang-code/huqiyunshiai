import type { PhaseTaskGroup } from '../../types/planning'

interface Props {
  phaseTasks: PhaseTaskGroup[]
  onGenerateExam?: (knowledgePoint: string) => void
}

export default function TaskListCard({ phaseTasks, onGenerateExam }: Props) {
  return (
    <section className="rounded-2xl border border-blue-500/20 bg-white/60 p-5 sm:p-6">
      <h3 className="mb-4 flex items-center gap-2 text-lg font-semibold text-[#165DFF]">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/20 text-sm">4</span>
        阶段性任务清单
      </h3>
      <div className="space-y-5">
        {phaseTasks.map((group) => (
          <div key={group.phase}>
            <h4 className="mb-3 text-sm font-semibold text-[#0A9FCF]">{group.phase}</h4>
            <div className="space-y-3">
              {group.tasks.map((task) => (
                <div
                  key={task.name}
                  className="rounded-xl border border-[#E5E6EB]/50 bg-white/30 p-4 transition hover:border-blue-500/25"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-medium text-[#1D2129]">{task.name}</p>
                    <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-xs text-[#165DFF]">
                      {task.duration}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-[#4E5969]">
                    <span className="text-[#86909C]">完成标准：</span>
                    {task.criteria}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {task.knowledgePoints.map((kp) => (
                      <button
                        key={kp}
                        type="button"
                        disabled={!onGenerateExam}
                        onClick={() => onGenerateExam?.(kp)}
                        title={`为「${kp}」生成 10 道针对性真题`}
                        className="rounded-md bg-[#F2F3F5] px-2 py-0.5 text-xs text-[#4E5969] transition hover:bg-blue-50 hover:text-[#165DFF] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {kp} {onGenerateExam ? '＋' : ''}
                      </button>
                    ))}
                  </div>
                  {task.relatedExercises.length > 0 && (
                    <p className="mt-2 text-xs text-[#86909C]">
                      关联练习：{task.relatedExercises.join('、')}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
