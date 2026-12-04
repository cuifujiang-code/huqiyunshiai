import { useMemo } from 'react'
import { getKnowledgePoints } from '../../data/knowledgePointsBySubject'

/**
 * 知识点级联选择器 —— 年级 → 学期(上册/下册) → 知识点
 *
 * 数据来源与题库页共用 `src/data/knowledgePointsBySubject.ts`（8 科齐全）。
 * 选中后产出路径 '高一::上册::集合与常用逻辑用语'，
 * 后端以 'kp:<路径>' 存进 paper.tags 数组（P1 标签主表上线后改引用 label_id）。
 */
interface Props {
  subject: string
  grade: string
  /** 当前路径 '高一::上册::xxx' */
  value: string
  onChange: (path: string) => void
}

const SEMESTERS = ['上册', '下册'] as const

export default function KnowledgePointSelect({ subject, grade, value, onChange }: Props) {
  const parts = value ? value.split('::') : []
  const semester = parts[1] ?? ''
  const point = parts[2] ?? ''

  const points = useMemo(() => {
    if (!subject || !grade) return []
    return getKnowledgePoints(subject, grade, semester)
  }, [subject, grade, semester])

  const hasSubjectData = Boolean(subject && getKnowledgePoints(subject, grade).length)

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-[#4E5969]">知识点学期</span>
          <select
            className="mt-1 w-full rounded border border-[#1D2129]/[0.08] bg-[#F5F7FA] px-2 py-2 text-[#1D2129] disabled:opacity-40"
            value={semester}
            disabled={!subject || !grade}
            onChange={(e) => onChange(e.target.value ? `${grade}::${e.target.value}` : '')}
          >
            <option value="">不限</option>
            {SEMESTERS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-[#4E5969]">知识点</span>
          <select
            className="mt-1 w-full rounded border border-[#1D2129]/[0.08] bg-[#F5F7FA] px-2 py-2 text-[#1D2129] disabled:opacity-40"
            value={point}
            disabled={!semester || points.length === 0}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">不限</option>
            {points.map((p) => (
              <option key={p} value={`${grade}::${semester}::${p}`}>{p}</option>
            ))}
          </select>
        </label>
      </div>
      {subject && grade && !hasSubjectData && (
        <p className="text-[11px] text-[#86909C]">该学科该年级暂无知识点数据，可跳过</p>
      )}
    </div>
  )
}
