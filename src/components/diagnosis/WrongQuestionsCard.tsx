import MathRenderer from '../common/MathRenderer'
import type { WrongQuestionAnalysis } from '../../types/diagnosis'

/** 诊断报告里的题干/答案/解析全部含 LaTeX 与 HTML 图片，必须统一走 MathRenderer，禁止裸字符串渲染 */
export default function WrongQuestionsCard({ questions }: { questions: WrongQuestionAnalysis[] }) {
  return (
    <div className="rounded-2xl border border-blue-500/20 bg-white/60 p-5 sm:p-6">
      <h3 className="mb-4 text-base font-semibold text-[#165DFF]">典型错题精析</h3>
      <div className="space-y-5">
        {questions.map((q, i) => (
          <div key={q.id} className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4">
            <p className="text-sm font-medium text-[#165DFF]">错题 {i + 1}</p>
            <div className="mt-2 text-sm text-[#4E5969]">
              <MathRenderer text={q.content || ''} displayMode={false} className="inline" />
            </div>
            <div className="mt-2 text-xs text-[#F53F3F]">
              <span className="font-medium">你的答案：</span>
              <MathRenderer text={String(q.studentAnswer || '')} displayMode={false} className="inline" />
            </div>
            <div className="mt-1 text-xs text-[#00A870]">
              <span className="font-medium">正确解法：</span>
              <MathRenderer text={String(q.correctAnswer || '')} displayMode={false} className="inline" />
            </div>
            <div className="mt-2 text-xs text-[#4E5969]">
              <span className="font-medium text-[#4E5969]">思维卡点：</span>
              <MathRenderer text={String(q.thinkingBlock || '')} displayMode={false} className="inline" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
