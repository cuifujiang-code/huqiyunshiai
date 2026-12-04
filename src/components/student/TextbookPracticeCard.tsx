/**
 * 讲义在线练习卡片：单选 / 多选 / 填空 三态作答
 * 复用 MathRenderer / MarkdownContent 渲染题干与选项（LaTeX 原样呈现），
 * 选项按钮三态样式照搬 MistakeVariantPanel。
 */
import { useMemo, useState } from 'react'
import MathRenderer from '../common/MathRenderer'
import MarkdownContent from '../common/MarkdownContent'
import type { TextbookQuestion } from '../../lib/teacherTextbookApi'

interface Props {
  question: TextbookQuestion
  index: number
  /** 学生已选择/填写的答案（受控，父组件收集） */
  value: string
  onChange: (answer: string) => void
  /** 是否已提交（提交后锁定 + 显示对错） */
  submitted?: boolean
  /** 该题判定结果（提交后由父组件回填） */
  result?: { correct: boolean; errorTypeName?: string; unverifiable?: boolean }
}

const qtypeLabel = (q: string) => ({ single: '单选题', multiple: '多选题', blank: '填空题', solution: '解答题' })[q] || '练习'

export default function TextbookPracticeCard({ question, index, value, onChange, submitted, result }: Props) {
  const qtype = (question.qtype || '').toLowerCase()
  const options = question.options || []
  const isChoice = (qtype === 'single' || qtype === 'multiple' || options.length > 0) && options.length > 0
  const isBlank = qtype === 'blank' || (!isChoice && qtype !== 'solution')

  // 多选：value 是排序后的字母串，如 "AB"
  const selected = useMemo(() => new Set(value.split('').filter(Boolean)), [value])
  const toggleMulti = (key: string) => {
    if (submitted) return
    const next = new Set(selected)
    if (next.has(key)) next.delete(key); else next.add(key)
    onChange([...next].sort().join(''))
  }

  const showAnswer = submitted && question.answer

  return (
    <div className="rounded-xl border border-[#E5E6EB]/80 bg-white/50 p-4 sm:p-5">
      {/* 题头 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-blue-500/20 px-2.5 py-0.5 text-[11px] font-medium text-[#0A9FCF]">
          第 {index + 1} 题
        </span>
        <span className="rounded bg-[#F2F3F5]/60 px-2 py-0.5 text-[11px] text-[#4E5969]">{qtypeLabel(question.qtype)}</span>
        {question.difficulty && (
          <span className="text-[11px] text-[#86909C]">难度 {'★'.repeat(Math.min(5, question.difficulty))}</span>
        )}
        {submitted && result && (
          <span className={`ml-auto rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
            result.unverifiable ? 'bg-amber-500/20 text-[#D97706]'
              : result.correct ? 'bg-emerald-500/20 text-[#00A870]'
                : 'bg-rose-500/20 text-[#F53F3F]'
          }`}>
            {result.unverifiable ? '需人工批阅' : result.correct ? '✓ 正确' : `✗ ${result.errorTypeName || '错误'}`}
          </span>
        )}
      </div>

      {/* 题干 */}
      <div className="mb-4 text-sm leading-relaxed text-[#1D2129]">
        <MathRenderer text={question.stem} className="text-sm leading-relaxed text-[#1D2129]" />
      </div>

      {/* 选项：单选 / 多选 */}
      {isChoice && (
        <div className="space-y-2">
          {options.map((opt) => {
            const key = (opt.key || '').trim().toUpperCase()
            const picked = qtype === 'multiple' ? selected.has(key) : value.trim().toUpperCase() === key
            const correctKey = (question.answer || '').trim().toUpperCase().replace(/[.、,，]/g, '')
            const isAnswer = showAnswer && (
              qtype === 'multiple' ? correctKey.includes(key) : correctKey.startsWith(key)
            )
            const pickedWrong = showAnswer && picked && !isAnswer
            let cls = 'border-[#E5E6EB] bg-white/40 text-[#1D2129]'
            if (isAnswer) cls = 'border-emerald-500/60 bg-emerald-500/15 text-emerald-100'
            else if (pickedWrong) cls = 'border-rose-500/60 bg-rose-500/15 text-rose-100'
            else if (picked) cls = 'border-blue-500/60 bg-blue-500/10 text-[#1D2129]'
            return (
              <button
                key={key + opt.text}
                type="button"
                disabled={submitted}
                onClick={() => (qtype === 'multiple' ? toggleMulti(key) : onChange(key))}
                className={`flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left text-sm transition ${cls} disabled:cursor-default`}
              >
                <span className="shrink-0 font-semibold">{key}.</span>
                <span className="flex-1"><MathRenderer text={opt.text} displayMode={false} /></span>
                {isAnswer && <span className="shrink-0 text-xs text-[#00A870]">✓ 正确答案</span>}
                {pickedWrong && <span className="shrink-0 text-xs text-[#F53F3F]">✗ 你的选择</span>}
              </button>
            )
          })}
        </div>
      )}

      {/* 填空 / 解答：输入框 */}
      {!isChoice && (
        <div>
          <input
            type="text"
            value={value}
            disabled={submitted}
            onChange={(e) => onChange(e.target.value)}
            placeholder={qtype === 'solution' ? '在此写下你的解答要点…' : '输入你的答案…'}
            className="w-full rounded-xl border border-[#E5E6EB] bg-white/40 px-4 py-3 text-sm text-[#1D2129] placeholder:text-[#86909C] focus:border-blue-500/50 focus:outline-none disabled:cursor-default disabled:opacity-70"
          />
          {qtype === 'solution' && (
            <p className="mt-2 text-xs text-[#D97706]/80">解答题需老师人工批阅，提交后不计入自动判定。</p>
          )}
        </div>
      )}

      {/* 提交后显示标准答案与解析 */}
      {showAnswer && (
        <div className="mt-4 space-y-2 border-t border-[#E5E6EB]/60 pt-4">
          <div className="text-sm">
            <span className="font-medium text-[#00A870]">标准答案：</span>
            <MathRenderer text={question.answer} displayMode={false} className="text-[#1D2129]" />
          </div>
          {question.analysis && (
            <div className="rounded-lg bg-white/40 p-3">
              <p className="mb-1 text-xs font-medium text-[#4E5969]">解析</p>
              <MarkdownContent content={question.analysis} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
