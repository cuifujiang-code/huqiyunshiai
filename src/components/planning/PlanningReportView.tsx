import { useState, type RefObject } from 'react'
import type { PlanningReport, GanttTask, PlanningTaskProgress } from '../../types/planning'
import MicroExamPanel from './MicroExamPanel'
import MilestoneRemindersCard from './MilestoneRemindersCard'
import RiskMitigationCard from './RiskMitigationCard'
import StageGoalsTimeline from './StageGoalsTimeline'
import StudentProfileCard from './StudentProfileCard'
import SubjectPathTable from './SubjectPathTable'
import TaskListCard from './TaskListCard'
import GanttChart from './GanttChart'
import ProgressChecklist from './ProgressChecklist'
import ScoreAnalysisCard from './ScoreAnalysisCard'
import ExamTimelineCard from './ExamTimelineCard'
import OrchestrationMetaCard from './OrchestrationMetaCard'
import FiveStagePlanningTimeline from './FiveStagePlanningTimeline'
import PathOptionsCard from './PathOptionsCard'

interface Props {
  report: PlanningReport
  reportRef?: RefObject<HTMLDivElement | null>
  /** 甘特图数据 */
  ganttTasks?: GanttTask[]
  /** 任务进度（前端本地状态） */
  checklistProgress?: Record<string, boolean>
  onChecklistToggle?: (phaseIndex: number, taskIndex: number) => void
  /** Supabase 进度数据 */
  supabaseProgress?: PlanningTaskProgress[]
  /** 是否只读（教师端查看） */
  readOnly?: boolean
  /** 甘特图勾选回调 */
  onGanttToggle?: (taskId: string) => void
  /** 是否显示知识点旁的「靶向练习」按钮（默认显示） */
  enableMicroExam?: boolean
}

export default function PlanningReportView({
  report, reportRef, ganttTasks, checklistProgress, onChecklistToggle,
  supabaseProgress, readOnly, onGanttToggle, enableMicroExam = true,
}: Props) {
  const [microKp, setMicroKp] = useState<{ point: string; subject?: string } | null>(null)
  const openMicroExam = (point: string, subject?: string) => setMicroKp({ point, subject })

  return (
    <div ref={reportRef} id="planning-report-content" className="space-y-5 pb-4">
      <StudentProfileCard report={report} />
      <ScoreAnalysisCard report={report} />
      <FiveStagePlanningTimeline
        stages={report.fiveStagePlan ?? []}
        citation={report.dataSourceCitations?.[0]}
      />
      <ExamTimelineCard report={report} />
      <OrchestrationMetaCard report={report} />
      <StageGoalsTimeline stageGoals={report.stageGoals} />

      {/* 甘特图 —— 将简化的 GanttTask[] 转换为 GanttChart 需要的 GanttData */}
      {ganttTasks && ganttTasks.length > 0 && (
        <GanttChart
          ganttData={{
            planId: 'report',
            planName: report.title || '学习规划',
            planStartDate: ganttTasks[0]?.startDate || new Date().toISOString().slice(0, 10),
            taskList: ganttTasks.map((t, i) => ({
              taskId: t.id || `task-${i}`,
              taskName: t.name,
              routeType: 'custom',
              stageName: t.phase,
              startDate: t.startDate,
              endDate: t.endDate,
              taskDays: Math.max(1, Math.round((new Date(t.endDate).getTime() - new Date(t.startDate).getTime()) / 86400000)),
              isParallel: false,
              preTaskId: '',
              completeRate: t.completed ? 100 : 0,
              status: t.completed ? 'finish' : 'unfinish',
              extJson: '{}',
            })),
          }}
          onTaskClick={onGanttToggle}
          readOnly={readOnly}
        />
      )}

      {/* 阶段任务清单（可勾选） */}
      {report.phaseTasks.length > 0 && (
        <ProgressChecklist
          phaseTasks={report.phaseTasks}
          progress={checklistProgress}
          onToggle={onChecklistToggle}
          readOnly={readOnly}
          supabaseProgress={supabaseProgress}
        />
      )}

      <SubjectPathTable
        subjectPaths={report.subjectPaths}
        onGenerateExam={enableMicroExam ? openMicroExam : undefined}
      />
      <TaskListCard
        phaseTasks={report.phaseTasks}
        onGenerateExam={enableMicroExam ? (kp) => openMicroExam(kp) : undefined}
      />
      <MilestoneRemindersCard milestones={report.milestones} />
      <RiskMitigationCard risks={report.risks} />
      {report.pathOptions && report.pathOptions.length > 0 && (
        <PathOptionsCard pathOptions={report.pathOptions} />
      )}

      {microKp && (
        <MicroExamPanel
          knowledgePoint={microKp.point}
          subject={microKp.subject || report.subjectPaths?.[0]?.subject || '数学'}
          grade={report.studentProfile?.grade || '高三'}
          onClose={() => setMicroKp(null)}
        />
      )}
    </div>
  )
}
