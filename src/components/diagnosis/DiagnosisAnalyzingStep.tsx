import { ANALYSIS_STEPS } from '../../types/diagnosis'

interface Props {
  message?: string
  hasImage?: boolean
  mode?: 'prepare' | 'ocr' | 'diagnosis' | 'async'
  /** 异步任务阶段：queued | ocr | analysis | done */
  stage?: string
  /** 进度百分比 0-100（异步任务驱动；不传则只显示转圈） */
  progress?: number
}

const STAGE_STEPS: { key: string; label: string }[] = [
  { key: 'ocr', label: '① OCR 识别答题卡' },
  { key: 'analysis', label: '② AI 逐题判分与归因' },
  { key: 'done', label: '③ 生成深度诊断报告' },
]

const STAGE_ORDER = ['queued', 'ocr', 'analysis', 'done']

export default function DiagnosisAnalyzingStep({ message, hasImage, mode = 'diagnosis', stage, progress }: Props) {
  const prepareSteps = [
    '正在解析试卷...',
    '正在识别答题卡（豆包视觉 OCR）...',
    '即将展示识别结果供您确认',
  ]
  const asyncSteps = [
    '正在解析试卷（Word/PDF）...',
    '正在识别手写答题卡（豆包视觉 OCR）...',
    'AI 正在对比分析并生成诊断报告...',
    '预计需要 20-40 秒，请勿关闭页面',
  ]
  const diagnosisSteps = hasImage
    ? ['正在AI对比分析试卷与答题卡...', ...ANALYSIS_STEPS]
    : ANALYSIS_STEPS
  const steps =
    mode === 'prepare' ? prepareSteps : mode === 'async' ? asyncSteps : diagnosisSteps

  const hasProgress = typeof progress === 'number'
  const currentIdx = stage ? STAGE_ORDER.indexOf(stage) : -1

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 opacity-0 animate-[fadeIn_0.5s_ease_forwards]">
      <div className="h-16 w-16 animate-spin rounded-full border-4 border-blue-500/30 border-t-blue-400" />
      <p className="mt-8 text-lg font-medium text-[#1D2129]">
        {message ?? 'AI正在分析你的学习数据...'}
      </p>

      {hasProgress && (
        <div className="mt-6 w-full max-w-md">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="text-[#4E5969]">分析进度</span>
            <span className="tabular-nums font-semibold text-[#165DFF]">{Math.round(progress as number)}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-white">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-500 ease-out"
              style={{ width: `${Math.max(progress as number, 3)}%` }}
            />
          </div>
          <div className="mt-4 flex flex-col gap-1.5 sm:flex-row sm:justify-between">
            {STAGE_STEPS.map((s, i) => {
              const reached = currentIdx >= STAGE_ORDER.indexOf(s.key) && currentIdx >= 0
              const active = currentIdx === STAGE_ORDER.indexOf(s.key)
              return (
                <span
                  key={s.key}
                  className={
                    active
                      ? 'text-xs font-semibold text-[#0A9FCF]'
                      : reached
                        ? 'text-xs text-cyan-500/80'
                        : 'text-xs text-[#86909C]'
                  }
                >
                  {reached && !active ? '✓ ' : ''}{s.label}
                </span>
              )
            })}
          </div>
          <p className="mt-4 text-center text-xs text-[#86909C]">
            AI 正在后台分析，可稍候查看；本页会自动更新进度，请勿重复提交或关闭页面。
          </p>
        </div>
      )}

      {!hasProgress && (
        <div className="mt-6 max-w-md space-y-2 text-center">
          {steps.map((text) => (
            <p key={text} className="text-sm text-[#86909C]">
              · {text}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}
