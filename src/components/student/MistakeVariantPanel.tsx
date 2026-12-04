import { useEffect, useState } from 'react'
import type { MistakeItem, MistakeVariant } from '../../lib/fetchMistakeBook'
import { fetchMistakeVariant, markMistakeMastered } from '../../lib/fetchMistakeBook'
import MarkdownContent from '../common/MarkdownContent'

interface Props {
  mistake: MistakeItem
  userId: string
  onClose: () => void
  /** 答对并标记掌握后回调，父组件据此刷新列表 */
  onMastered: (id: string) => void
}

/** 取选项/答案的首字母作为比对键（"B. 2" → "B"；"2" → "2"） */
function choiceKey(s: string): string {
  const t = String(s || '').trim()
  const m = t.match(/^([A-Da-d])(?![A-Za-z])/)
  if (m) return m[1].toUpperCase()
  return t.toUpperCase()
}

export default function MistakeVariantPanel({ mistake, userId, onClose, onMastered }: Props) {
  const [loading, setLoading] = useState(true)
  const [variant, setVariant] = useState<MistakeVariant | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [judged, setJudged] = useState(false)
  const [isCorrect, setIsCorrect] = useState(false)
  const [saving, setSaving] = useState(false)

  const loadVariant = async () => {
    setLoading(true)
    setError(null)
    setVariant(null)
    setSelected(null)
    setJudged(false)
    const res = await fetchMistakeVariant(userId, mistake.id).catch(() => null)
    if (!res || !res.ok) {
      setError(res?.message || '生成变式题失败，请重试')
      setLoading(false)
      return
    }
    setVariant(res.variant)
    setLoading(false)
  }

  useEffect(() => {
    void loadVariant()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleChoose = async (opt: string) => {
    if (judged || !variant || saving) return
    setSelected(opt)
    setJudged(true)
    const ok = choiceKey(opt) === choiceKey(variant.answer)
    setIsCorrect(ok)

    // 立即把结果写库：答对 → mastered_at；答错 → 仅记录练习痕迹
    setSaving(true)
    const r = await markMistakeMastered(userId, mistake.id, ok).catch(() => null)
    setSaving(false)
    if (ok && r?.ok) onMastered(mistake.id)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm sm:items-center">
      <div className="my-8 w-full max-w-2xl rounded-2xl border border-blue-500/25 bg-white shadow-2xl">
        {/* 头部 */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E5E6EB] px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-[#1D2129]">举一反三 · 变式练习</h3>
            <p className="mt-0.5 truncate text-xs text-[#86909C]">
              知识点：{mistake.knowledge_point || '未标注'}
              {mistake.error_type_name ? ` · 原错因：${mistake.error_type_name}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-[#E5E6EB] px-3 py-1 text-sm text-[#4E5969] hover:border-[#E5E6EB] hover:text-[#1D2129]"
          >
            关闭
          </button>
        </div>

        <div className="px-5 py-4">
          {loading && (
            <div className="flex flex-col items-center justify-center py-14">
              <div className="h-10 w-10 animate-spin rounded-full border-4 border-blue-500/30 border-t-blue-400" />
              <p className="mt-4 text-sm text-[#4E5969]">AI 正在针对这道错题生成变式题…</p>
            </div>
          )}

          {!loading && error && (
            <div className="py-8 text-center">
              <p className="text-sm text-[#F53F3F]">{error}</p>
              <button
                type="button"
                onClick={() => void loadVariant()}
                className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
              >
                重新生成
              </button>
            </div>
          )}

          {!loading && !error && variant && (
            <div className="space-y-4">
              {/* 题干 */}
              <div className="rounded-xl bg-white/50 p-4">
                <p className="mb-2 text-xs text-[#0A9FCF]">变式题</p>
                <div className="text-sm leading-relaxed text-[#1D2129]">
                  <MarkdownContent content={variant.stem} />
                </div>
              </div>

              {/* 选项 / 填空 */}
              {variant.objective ? (
                <div className="space-y-2">
                  {variant.options.map((opt) => {
                    const isPicked = selected === opt
                    const pickedWrong = judged && isPicked && !isCorrect
                    const isAnswer = judged && choiceKey(opt) === choiceKey(variant.answer)
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => void handleChoose(opt)}
                        disabled={judged}
                        className={`w-full rounded-xl border px-4 py-3 text-left text-sm transition ${
                          isAnswer
                            ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-100'
                            : pickedWrong
                              ? 'border-rose-500/60 bg-rose-500/15 text-rose-100'
                              : 'border-[#E5E6EB] bg-white/40 text-[#1D2129] hover:border-blue-500/50 hover:bg-white'
                        } disabled:cursor-default`}
                      >
                        {opt}
                        {isAnswer && <span className="ml-2 text-xs text-[#00A870]">✓ 正确答案</span>}
                        {pickedWrong && <span className="ml-2 text-xs text-[#F53F3F]">✗ 你的选择</span>}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4 text-sm text-[#4E5969]">
                  <p className="text-xs text-[#86909C]">本题为填空/解答题，请先独立思考，再对照下方解析。</p>
                  <button
                    type="button"
                    onClick={() => void handleChoose('__fill__')}
                    disabled={judged}
                    className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    我已掌握，查看解析
                  </button>
                </div>
              )}

              {/* 判定结果 + 解析 */}
              {judged && (
                <div className="space-y-3">
                  <div
                    className={`rounded-xl px-4 py-3 text-sm font-medium ${
                      isCorrect
                        ? 'bg-emerald-500/15 text-[#00A870]'
                        : 'bg-rose-500/15 text-[#F53F3F]'
                    }`}
                  >
                    {isCorrect ? '✅ 答对了！这道错题已标记为「已掌握」。' : '❌ 还差一点，看看解析再试一次。'}
                    {saving && <span className="ml-2 text-xs text-[#4E5969]">（保存中…）</span>}
                  </div>

                  {variant.analysis && (
                    <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4">
                      <p className="mb-2 text-xs text-[#0A9FCF]">解析</p>
                      <div className="text-sm leading-relaxed text-[#4E5969]">
                        <MarkdownContent content={variant.analysis} />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {!isCorrect && (
                      <button
                        type="button"
                        onClick={() => void loadVariant()}
                        className="rounded-lg border border-[#E5E6EB] px-4 py-2 text-sm text-[#4E5969] hover:border-blue-500/50"
                      >
                        换一道再练
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-sm font-medium text-white"
                    >
                      完成
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
