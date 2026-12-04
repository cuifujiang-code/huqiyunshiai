import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import MathRenderer from '../components/common/MathRenderer'
import { useAuth } from '../context/AuthContext'
import { useQuestionBasket, type BasketQuestion } from '../context/QuestionBasketContext'
import { exportExamV2 } from '../lib/examExport'
import { cleanQuestionContent, hasAnalysisSection, normalizeCardOptions } from '../lib/questionCardCleaner'
import { isUnusableQuestion } from '../lib/questionVisualGuard'
import {
  buildExam,
  fetchIntentTags,
  fetchQuestionsDeep,
  fetchQuestionFilterOptions,
  replaceExamQuestion,
  type IntentTag,
  type QuestionFilterOptions,
} from '../lib/teacherApi'
import { builtExamToLayoutData, saveLayoutExamData } from '../types/examLayout'
import type { BankQuestion, BuiltExam, ExamTypeRow } from '../types/teacher'
import { SUBJECT_QUESTION_TYPES, TEACHER_GRADES, TEACHER_SUBJECTS } from '../types/teacher'

const defaultRow = (): ExamTypeRow => ({
  question_type: '选择题',
  count: 5,
  scorePerQuestion: 3,
  difficultyMix: [2, 2, 1],
})

/** 学科网式筛选维度（第一波：UI 框架 + 本地筛选，后端深筛随后接入） */
type FilterKey = 'scene' | 'type' | 'difficulty' | 'category' | 'year' | 'region'
type Filters = Record<FilterKey, string>

const FILTER_GROUPS: { key: FilterKey; label: string; options: string[] }[] = [
  { key: 'scene', label: '场景', options: ['全部', '预习', '作业', '考试'] },
  { key: 'type', label: '题型', options: ['全部', '选择题', '填空题', '解答题'] },
  { key: 'difficulty', label: '难度', options: ['全部', '基础', '中等', '拔高'] },
  { key: 'category', label: '分类', options: ['全部', '真题', '模拟', '压轴题'] },
  { key: 'year', label: '年份', options: ['全部', '2026', '2025', '2024', '2023'] },
  { key: 'region', label: '地区', options: ['全部', '浙江', '江苏', '北京', '全国'] },
]

const DEFAULT_FILTERS: Filters = {
  scene: '全部', type: '全部', difficulty: '全部',
  category: '全部', year: '全部', region: '全部',
}

/** 知识点树（第一波内置数学章节骨架，后续可切 fetchTopics 的真实树） */
const KP_TREE: { chapter: string; nodes: string[] }[] = [
  { chapter: '集合与常用逻辑用语', nodes: ['集合运算', '充分必要条件', '量词'] },
  { chapter: '函数与导数', nodes: ['函数性质', '指数对数函数', '导数应用', '函数图象'] },
  { chapter: '三角函数与解三角形', nodes: ['三角恒等变换', '正弦定理', '余弦定理'] },
  { chapter: '数列', nodes: ['等差等比数列', '数列求和', '数列不等式'] },
  { chapter: '立体几何', nodes: ['空间线面关系', '体积表面积', '空间向量'] },
  { chapter: '解析几何', nodes: ['直线与圆', '椭圆', '双曲线', '抛物线'] },
  { chapter: '概率统计', nodes: ['古典概型', '统计图表', '随机变量'] },
]

const TYPE_ORDER = ['选择题', '填空题', '解答题']
const scoreFor = (type: string) => (type === '解答题' ? 12 : type === '填空题' ? 5 : 5)

interface DownloadOptions {
  answerPos: '卷尾' | '题后' | '不显示'
  analysis: boolean
  knowledgePoint: boolean
  videoQr: boolean
  paper: 'A4' | 'A3'
  format: 'Word' | 'PDF'
  fontSize: '五号' | '小四'
}

const DEFAULT_DOWNLOAD: DownloadOptions = {
  answerPos: '卷尾', analysis: true, knowledgePoint: false,
  videoQr: false, paper: 'A4', format: 'Word', fontSize: '小四',
}

export default function TeacherExamBuilderPage() {
  const { profile } = useAuth()
  const teacherId = profile?.id ?? ''
  const navigate = useNavigate()

  // ===== 组卷配置（保留 AI 智能组卷能力） =====
  const [title, setTitle] = useState('单元测试卷')
  const [subject, setSubject] = useState('数学')
  const [grade, setGrade] = useState('高一')
  const [rows, setRows] = useState<ExamTypeRow[]>([defaultRow()])
  const [knowledgeCoverage, setKnowledgeCoverage] = useState('')
  const [intentTags, setIntentTags] = useState<IntentTag[]>([])
  const [intentFilter, setIntentFilter] = useState('')
  const [exam, setExam] = useState<BuiltExam | null>(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [expandedQuestions, setExpandedQuestions] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState<'docx' | 'pdf' | null>(null)
  const [replacingKey, setReplacingKey] = useState<string | null>(null)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<{ content: string; answer: string; analysis: string } | null>(null)

  // ===== 学科网式选卷体验 =====
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS)
  const [selectedKps, setSelectedKps] = useState<string[]>([])
  const [bankItems, setBankItems] = useState<BankQuestion[]>([])
  const [bankTotal, setBankTotal] = useState(0)
  const [filterOptions, setFilterOptions] = useState<QuestionFilterOptions | null>(null)
  const [bankLoading, setBankLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [debouncedKeyword, setDebouncedKeyword] = useState('')
  const [expandedCardIds, setExpandedCardIds] = useState<Set<string>>(new Set())
  /** 题卡「AI 配图」：qid → 生成好的图片 dataUrl */
  const [autoFigs, setAutoFigs] = useState<Record<string, string>>({})
  const [autoFigBusy, setAutoFigBusy] = useState<Record<string, boolean>>({})
  const [autoFigErr, setAutoFigErr] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const [basketOpen, setBasketOpen] = useState(false)
  const [stage, setStage] = useState<'select' | 'preview'>('select')
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [downloadOpts, setDownloadOpts] = useState<DownloadOptions>(DEFAULT_DOWNLOAD)
  const basket = useQuestionBasket()

  const questionTypes = SUBJECT_QUESTION_TYPES[subject] || ['选择题', '填空题', '解答题']
  const totalScore = rows.reduce((s, r) => s + r.count * r.scorePerQuestion, 0)

  useEffect(() => {
    fetchIntentTags().then(setIntentTags).catch(() => setIntentTags([]))
    fetchQuestionFilterOptions().then(setFilterOptions).catch(() => setFilterOptions(null))
  }, [])

  // 搜索框防抖，避免每敲一个字就打一次深筛接口
  useEffect(() => {
    const t = setTimeout(() => { setDebouncedKeyword(keyword.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [keyword])

  /** 题库列表：六维筛选 + 关键词 + 知识点树全部由后端真实 SQL 查询 7.9 万题库 */
  useEffect(() => {
    if (!teacherId || stage !== 'select') return
    let cancelled = false
    setBankLoading(true)
    const apiFilters: Record<string, string | number | string[]> = { page, pageSize: 12 }
    if (debouncedKeyword) apiFilters.keyword = debouncedKeyword
    if (subject) apiFilters.subject = subject
    if (grade) apiFilters.grade = grade
    if (filters.scene !== '全部') apiFilters.scene = filters.scene
    if (filters.type !== '全部') apiFilters.type = filters.type
    if (filters.difficulty !== '全部') apiFilters.difficulty = filters.difficulty
    if (filters.category !== '全部') apiFilters.category = filters.category
    if (filters.year !== '全部') apiFilters.year = filters.year
    if (filters.region !== '全部') apiFilters.region = filters.region
    if (selectedKps.length) apiFilters.knowledgePoints = selectedKps
    fetchQuestionsDeep(teacherId, apiFilters)
      .then((r) => {
        if (cancelled) return
        setBankItems(r.items || [])
        setBankTotal(Number(r.total) || 0)
      })
      .catch(() => { if (!cancelled) { setBankItems([]); setBankTotal(0) } })
      .finally(() => { if (!cancelled) setBankLoading(false) })
    return () => { cancelled = true }
  }, [teacherId, subject, grade, filters, selectedKps, page, stage, debouncedKeyword])

  /** 筛选项与知识点树来自数据库真实聚合 */
  const filterGroups = useMemo(() => FILTER_GROUPS.map((group) => {
    if (group.key === 'year' && filterOptions?.years?.length) {
      return { ...group, options: ['全部', ...filterOptions.years.slice(0, 6).map((x) => x.value)] }
    }
    if (group.key === 'region' && filterOptions?.regions?.length) {
      return { ...group, options: ['全部', ...filterOptions.regions.slice(0, 6).map((x) => x.value)] }
    }
    return group
  }), [filterOptions])
  const kpTree = useMemo(
    () => (filterOptions?.kpTree?.length
      ? filterOptions.kpTree.map((g) => ({ chapter: g.chapter, nodes: g.nodes.map((n) => n.value) }))
      : KP_TREE),
    [filterOptions],
  )

  const buildConfig = () => ({ title, subject, grade, knowledgeCoverage, intentFilter, typeDistribution: rows })

  const handleBuild = async () => {
    if (!teacherId) return
    setLoading(true)
    setMessage(null)
    try {
      const result = await buildExam(teacherId, buildConfig())
      setExam(result)
      setStage('preview')
      setMessage(intentFilter ? `已按「${intentFilter}」组卷，共 ${result.sections.reduce((s, sec) => s + sec.questions.length, 0)} 题` : '组卷成功')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '组卷失败')
    } finally {
      setLoading(false)
    }
  }

  /** 试题篮 → 标准试卷预览（按题型分组、自动编号、按题型计分） */
  const goToPreview = () => {
    const sections = TYPE_ORDER
      .map((type) => ({
        question_type: type,
        questions: basket.items
          .filter((q) => (q.question_type || '选择题') === type)
          .map((q, i) => ({ ...q, number: i + 1, score: scoreFor(type) })),
      }))
      .filter((s) => s.questions.length > 0)
    if (!sections.length) { setBasketOpen(false); setMessage('试题篮是空的，请先加入题目'); return }
    const score = sections.reduce((sum, s) => sum + s.questions.reduce((a, q) => a + (q.score || 0), 0), 0)
    setExam({
      title: title || `${grade}${subject}作业`,
      subject, grade, totalScore: score, sections,
      generatedAt: new Date().toISOString(),
    })
    setStage('preview')
    setBasketOpen(false)
    setMessage(null)
  }

  const handleReplaceQuestion = async (sectionIndex: number, questionIndex: number) => {
    if (!exam || !teacherId) return
    const sec = exam.sections[sectionIndex]
    const q = sec.questions[questionIndex]
    const key = `${sectionIndex}-${questionIndex}`
    setReplacingKey(key)
    try {
      const md5Of = (x: unknown) => String((x as { content_md5?: string })?.content_md5 || (x as { content?: string })?.content || '')
      const allIds = exam.sections.flatMap((s) => s.questions.map((x) => String(x.id || md5Of(x))))
      const replacement = await replaceExamQuestion(teacherId, buildConfig(), {
        question_type: sec.question_type,
        difficulty: q.difficulty,
        knowledge_point: (q as typeof q & { knowledge_point?: string; kp?: string }).knowledge_point
          || (q as typeof q & { kp?: string }).kp || '',
        excludeIds: allIds.filter((id) => id !== String(q.id || md5Of(q))),
      } as Parameters<typeof replaceExamQuestion>[2])
      if (!replacement) { setMessage('暂无同类型可替换题，请手动编辑题干'); return }
      setExam((prev) => {
        if (!prev) return prev
        const next = { ...prev, sections: prev.sections.map((s) => ({ ...s, questions: [...s.questions] })) }
        next.sections[sectionIndex].questions[questionIndex] = {
          ...targetOrEmpty(next, sectionIndex, questionIndex),
          content: replacement.content,
          options: Array.isArray(replacement.options) ? replacement.options : [],
          answer: replacement.answer || '',
          analysis: replacement.analysis || '',
          knowledge_point: replacement.knowledge_point || '',
          difficulty: replacement.difficulty || '',
          source: replacement.source || '题库替换',
          id: replacement.id || '',
        }
        next.totalScore = next.sections.reduce((sum, s) => sum + s.questions.reduce((a, x) => a + (x.score || 0), 0), 0)
        return next
      })
      setMessage('已替换为一道同类型题')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '换一题失败')
    } finally {
      setReplacingKey(null)
    }
  }

  const targetOrEmpty = (e: BuiltExam, si: number, qi: number) => e.sections[si].questions[qi]

  const openEditQuestion = (sectionIndex: number, questionIndex: number) => {
    const q = exam?.sections[sectionIndex]?.questions[questionIndex]
    if (!q) return
    setEditingKey(`${sectionIndex}-${questionIndex}`)
    setEditDraft({ content: q.content || '', answer: q.answer || '', analysis: q.analysis || '' })
  }
  const saveQuestionEdit = () => {
    if (!exam || !editingKey || !editDraft) return
    const [si, qi] = editingKey.split('-').map(Number)
    setExam((prev) => {
      if (!prev) return prev
      const next = { ...prev, sections: prev.sections.map((s) => ({ ...s, questions: [...s.questions] })) }
      next.sections[si].questions[qi] = { ...next.sections[si].questions[qi], ...editDraft }
      return next
    })
    setEditingKey(null)
    setEditDraft(null)
    setMessage('题目已更新')
  }

  const buildExportPayload = () => ({
    title: exam!.title,
    meta: {
      subject: exam!.subject,
      grade: exam!.grade,
      totalScore: exam!.totalScore,
    },
    download: {
      answerPosition: downloadOpts.answerPos,
      includeAnalysis: downloadOpts.analysis,
      includeKnowledgePoint: downloadOpts.knowledgePoint,
      includeVideoQr: downloadOpts.videoQr,
      paperSize: downloadOpts.paper,
      format: downloadOpts.format,
      fontSize: downloadOpts.fontSize,
    },
    sections: exam!.sections.map((sec) => ({
      question_type: sec.question_type,
      title: (sec as typeof sec & { title?: string }).title,
      scorePerQuestion: (sec as typeof sec & { scorePerQuestion?: number }).scorePerQuestion,
      showAnswer: downloadOpts.answerPos !== '不显示',
      showAnalysis: downloadOpts.analysis,
      questions: sec.questions.map((q) => ({
        number: q.number,
        content: q.content,
        options: q.options || [],
        answer: q.answer || '',
        analysis: q.analysis || '',
        knowledge_point: (q as typeof q & { knowledge_point?: string }).knowledge_point || '',
        id: (q as typeof q & { id?: string }).id || '',
        content_md5: (q as typeof q & { content_md5?: string }).content_md5 || '',
        score: q.score,
      })),
    })),
  })

  const handleExport = async (format: 'Word' | 'PDF') => {
    if (!exam) return
    setExporting(format === 'Word' ? 'docx' : 'pdf')
    setMessage(null)
    try {
      const result = await exportExamV2(buildExportPayload(), exam.title)
      const bits = [
        `${format} 导出成功`,
        `答案${result.answerPosition || downloadOpts.answerPos}`,
        `${result.formulaCount} 个可编辑公式`,
      ]
      if (downloadOpts.videoQr) bits.push(`${result.qrCount} 个视频二维码`)
      bits.push(`${downloadOpts.paper} / ${downloadOpts.fontSize}`)
      setMessage(bits.join('，'))
    } catch (e) {
      setMessage(`${format} 导出失败：${e instanceof Error ? e.message : String(e)}`)
    } finally { setExporting(null) }
  }

  const doExport = async () => {
    const format = downloadOpts.format
    setDownloadOpen(false)
    await handleExport(format)
  }

  const toggleExpand = (qid: string) => {
    setExpandedQuestions((prev) => {
      const next = new Set(prev)
      if (next.has(qid)) next.delete(qid)
      else next.add(qid)
      return next
    })
  }

  const toggleKp = (kp: string) => {
    setSelectedKps((prev) => (prev.includes(kp) ? prev.filter((x) => x !== kp) : [...prev, kp]))
    setPage(1)
  }

  const filterValue = (key: FilterKey, value: string) => {
    setFilters((prev) => ({ ...prev, [key]: value }))
    setPage(1)
  }

  const todayLabel = useMemo(() => {
    const d = new Date()
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
  }, [])

  return (
    <div className="min-h-screen text-[#1D2129]" style={{ backgroundColor: '#F5F7FA' }}>
      <DashboardHeader title="智能组卷" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />
      {message && (
        <div className="mx-auto mt-3 max-w-[1600px] px-5">
          <p className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-[#165DFF]">{message}</p>
        </div>
      )}

      {stage === 'select' ? (
        <main className="mx-auto flex max-w-[1600px] flex-col gap-4 px-5 py-4" style={{ height: 'calc(100vh - 120px)' }}>
          {/* ===== 顶部超强筛选区 ===== */}
          <section className="shrink-0 rounded-xl border border-[#E5E6EB] bg-white p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <input
                className="h-9 w-[280px] rounded-lg border border-[#E5E6EB] px-3 text-sm outline-none focus:border-[#165DFF]"
                placeholder="搜索题干 / 知识点 / 来源"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
              <select className="h-9 rounded-lg border border-[#E5E6EB] px-2 text-sm" value={subject} onChange={(e) => setSubject(e.target.value)}>
                {TEACHER_SUBJECTS.map((s) => <option key={s}>{s}</option>)}
              </select>
              <select className="h-9 rounded-lg border border-[#E5E6EB] px-2 text-sm" value={grade} onChange={(e) => setGrade(e.target.value)}>
                {TEACHER_GRADES.map((g) => <option key={g}>{g}</option>)}
              </select>
              <button type="button" className="ml-auto rounded-lg bg-[#165DFF] px-5 py-2 text-sm font-medium text-white hover:bg-[#0E4BC7]" onClick={handleBuild} disabled={loading}>
                {loading ? '智能组卷中…' : '✨ AI 智能组卷'}
              </button>
              <button type="button" className="rounded-lg border border-[#165DFF] px-4 py-2 text-sm text-[#165DFF]" onClick={() => setBasketOpen(true)}>
                试题篮 {basket.count}
              </button>
            </div>
            <div className="space-y-2">
              {filterGroups.map((group) => (
                <div key={group.key} className="flex items-start gap-3 text-xs">
                  <span className="w-10 shrink-0 pt-1 font-semibold text-[#86909C]">{group.label}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {group.options.map((opt) => {
                      const active = filters[group.key] === opt
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => filterValue(group.key, opt)}
                          className={`rounded-md px-3 py-1 transition ${active ? 'bg-[#165DFF] text-white' : 'bg-[#F2F3F5] text-[#4E5969] hover:bg-[#E8EFFD]'}`}
                        >
                          {opt}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="flex min-h-0 flex-1 gap-4">
            {/* ===== 左侧知识点树 ===== */}
            <aside className="w-[230px] shrink-0 overflow-y-auto rounded-xl border border-[#E5E6EB] bg-white p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold">知识点导航</h3>
                {selectedKps.length > 0 && (
                  <button type="button" className="text-[11px] text-[#165DFF]" onClick={() => setSelectedKps([])}>清空</button>
                )}
              </div>
              {kpTree.map((group) => (
                <div key={group.chapter} className="mb-2">
                  <p className="py-1 text-xs font-medium text-[#1D2129]">▾ {group.chapter}</p>
                  <div className="ml-3 space-y-0.5">
                    {group.nodes.map((node) => (
                      <label key={node} className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-xs text-[#4E5969] hover:bg-[#F2F3F5]">
                        <input type="checkbox" className="h-3 w-3 accent-[#165DFF]" checked={selectedKps.includes(node)} onChange={() => toggleKp(node)} />
                        {node}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </aside>

            {/* ===== 中间题库列表卡片 ===== */}
            <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#E5E6EB] bg-white">
              <div className="flex shrink-0 items-center justify-between border-b border-[#E5E6EB] px-4 py-2.5">
                <p className="text-sm text-[#4E5969]">共 <strong className="text-[#165DFF]">{bankTotal}</strong> 道试题
                  {selectedKps.length > 0 && <span className="ml-2 text-xs">· 已选 {selectedKps.length} 个知识点</span>}
                </p>
                <div className="flex items-center gap-2 text-xs">
                  <button type="button" className="rounded border border-[#E5E6EB] px-2 py-1 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>上一页</button>
                  <span>第 {page} 页</span>
                  <button type="button" className="rounded border border-[#E5E6EB] px-2 py-1 disabled:opacity-40" disabled={page * 12 >= bankTotal} onClick={() => setPage((p) => p + 1)}>下一页</button>
                </div>
              </div>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-[#F7F8FA] p-4">
                {bankLoading && <p className="py-10 text-center text-sm text-[#86909C]">题库加载中…</p>}
                {!bankLoading && bankItems.length === 0 && (
                  <div className="rounded-xl border border-dashed border-[#C9CDD4] bg-white py-16 text-center">
                    <p className="text-sm text-[#4E5969]">暂无符合条件的试题</p>
                    <p className="mt-1 text-xs text-[#86909C]">试试调整筛选条件，或先上传试卷拆题入库</p>
                  </div>
                )}
                {!bankLoading && bankItems.map((q) => {
                  // 斩草除根：原图丢失/公式损坏/死链的废题直接跳过，绝不让老师滑到半成品
                  if (isUnusableQuestion(q)) return null
                  const qid = String(q.id || q.content?.slice(0, 40) || Math.random())
                  const added = basket.isInBasket(qid)
                  // 卡片只展示纯题干+选项，解析收进「查看详情」
                  const cardContent = cleanQuestionContent(q.content, 200)
                  const cardOptions = normalizeCardOptions(q.options)
                  const detailOpen = expandedCardIds.has(qid)
                  const hasDetail = hasAnalysisSection(q.content)
                    || Boolean(q.answer && q.answer !== '暂无')
                    || Boolean(q.analysis && q.analysis !== '暂无')
                  // 题干提到图但没有任何图片标记 → 需要 AI 配图
                  const rawContent = String((q as any).content || '')
                  // 需要配图 = 「提到图」或「是立体/平面几何题」，且正文里确实没有可用图片
                  const needsFig = /(?:如\s*图|下\s*图|图\s*中|四棱锥|三棱锥|棱锥|棱柱|棱台|正方体|长方体|圆柱|圆锥|圆台|三视图|展开图)/.test(rawContent)
                    && !/!\[|<img|\\includegraphics/i.test(rawContent)
                  const toggleDetail = () => setExpandedCardIds((prev) => {
                    const next = new Set(prev)
                    if (next.has(qid)) next.delete(qid); else next.add(qid)
                    return next
                  })
                  return (
                    <article key={qid} className="rounded-xl border border-[#E5E6EB] bg-white p-4 shadow-sm transition hover:border-[#165DFF]/40">
                      <div className="mb-2 flex items-start gap-2">
                        <div className="min-w-0 flex-1 text-sm leading-relaxed">
                          <MathRenderer text={cardContent || '（暂无题干）'} className="text-sm" />
                          {hasDetail && (
                            <button type="button" onClick={toggleDetail} className="ml-2 whitespace-nowrap text-[11px] text-[#86909C] hover:text-[#165DFF]">
                              {detailOpen ? '收起详情' : '查看详情 ▾'}
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={added}
                          onClick={() => basket.addItem(q, 'bank')}
                          className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition ${added ? 'cursor-default bg-[#F2F3F5] text-[#86909C]' : 'border border-[#165DFF] text-[#165DFF] hover:bg-[#165DFF] hover:text-white'}`}
                        >
                          {added ? '✓ 已加入' : '+ 加入试题篮'}
                        </button>
                      </div>
                      {detailOpen && (
                        <div className="mb-2 space-y-1 rounded-lg bg-[#F7F8FA] p-2 text-[11px] leading-relaxed text-[#86909C]">
                          {q.answer && q.answer !== '暂无' && (
                            <div><span className="font-semibold text-[#4E5969]">答案：</span><MathRenderer text={q.answer} className="text-[11px]" /></div>
                          )}
                          {q.analysis && q.analysis !== '暂无' && (
                            <div className="max-h-32 overflow-y-auto"><span className="font-semibold text-[#4E5969]">解析：</span><MathRenderer text={q.analysis} className="text-[11px]" /></div>
                          )}
                          {hasAnalysisSection(q.content) && (
                            <div className="max-h-32 overflow-y-auto"><span className="font-semibold text-[#4E5969]">原题解析段：</span><MathRenderer text={q.content} className="text-[11px]" /></div>
                          )}
                        </div>
                      )}
                      {cardOptions.length > 0 && (
                        <div className="mb-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-[#4E5969]">
                          {cardOptions.map((opt, i) => <MathRenderer key={i} text={opt} className="text-xs min-w-0 break-words" />)}
                        </div>
                      )}
                      {/* AI 配图：题干写「如图」但题库没有图的题，一键导出印刷级矢量图 */}
                      {(needsFig || autoFigs[qid]) && (
                        <div className="mb-2 flex items-start gap-3 rounded-lg border border-[#E5E6EB] bg-[#FAFBFC] p-2">
                          {autoFigs[qid] ? (
                            <img src={autoFigs[qid]} alt="AI 生成配图" className="max-h-40 max-w-[220px] object-contain" />
                          ) : (
                            <div className="flex h-24 w-32 items-center justify-center rounded border border-dashed border-[#C9CDD4] text-[11px] text-[#86909C]">
                              本题缺图
                            </div>
                          )}
                          <div className="flex flex-col gap-1">
                            <button
                              type="button"
                              disabled={autoFigBusy[qid]}
                              onClick={async () => {
                                setAutoFigBusy((p) => ({ ...p, [qid]: true }))
                                setAutoFigErr((p) => ({ ...p, [qid]: '' }))
                                try {
                                  const token = localStorage.getItem('huaqi.auth.token') || ''
                                  const res = await fetch('/api/paper-tools/redraw-figure', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                                    body: JSON.stringify({ stem: String(q.content || '').slice(0, 800) }),
                                  })
                                  const j = await res.json().catch(() => ({}))
                                  // ★ 只有主控 QA PASS 的图才允许进入组卷卡片
                                  if (!res.ok || !j.success || j?.qa?.verdict !== 'PASS') {
                                    const detail = String(j?.qaReport || j?.message || '').slice(0, 100)
                                    throw new Error(j?.message === 'AI 重绘失败，已为您转入深度自愈队列'
                                      ? `AI 重绘失败，已为您转入深度自愈队列${j?.taskId ? `（${j.taskId}）` : ''}${detail ? `：${detail}` : ''}`
                                      : (detail || `生成失败（${res.status}）`))
                                  }
                                  setAutoFigs((p) => ({ ...p, [qid]: j.dataUrl }))
                                  setAutoFigErr((p) => ({ ...p, [qid]: `✓ QA 认证通过${j.taskId ? ` · ${String(j.taskId).slice(0, 16)}` : ''}` }))
                                } catch (e) {
                                  const msg = e instanceof Error ? e.message : '生成失败'
                                  setAutoFigErr((p) => ({ ...p, [qid]: msg.includes('深度自愈队列') ? msg : `AI 重绘失败，已为您转入深度自愈队列：${msg}` }))
                                } finally {
                                  setAutoFigBusy((p) => ({ ...p, [qid]: false }))
                                }
                              }}
                              className="whitespace-nowrap rounded-md bg-gradient-to-r from-violet-500 to-blue-500 px-2.5 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                            >
                              {autoFigBusy[qid] ? 'AI 绘图…' : autoFigs[qid] ? '🪄 重新生成' : '🪄 AI 生成配图'}
                            </button>
                            <span className="text-[10px] text-[#86909C]">结构模板 + 图文视觉终审双门禁</span>
                            {autoFigErr[qid] && (
                              <span className={`text-[10px] font-medium ${autoFigErr[qid].startsWith('✓') ? 'text-[#00B42A]' : 'text-[#F53F3F]'}`}>
                                {autoFigErr[qid]}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#86909C]">
                        <span className="rounded bg-[#E8F3FF] px-2 py-0.5 text-[#165DFF]">{q.question_type || '选择题'}</span>
                        <span className="rounded bg-[#F2F3F5] px-2 py-0.5">{q.difficulty || '中等'}</span>
                        {q.teacher_id === teacherId ? (
                          <span className="rounded bg-[#E8FFEA] px-2 py-0.5 font-medium text-[#00B42A]">我的私有题</span>
                        ) : (
                          <span className="rounded bg-[#F2F3F5] px-2 py-0.5 text-[#86909C]">公共题库</span>
                        )}
                        <span>来源：{q.source || '校本题库'}</span>
                        <span>知识点：{q.knowledge_point || '未分类'}</span>
                        <span>使用 {(q.stats as { usage_count?: number } | undefined)?.usage_count ?? 0} 次</span>
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          </div>
        </main>
      ) : (
        /* ===== 组卷中心：标准试卷预览页 ===== */
        <main className="mx-auto max-w-[1200px] px-5 py-4">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <button type="button" className="rounded-lg border border-[#E5E6EB] bg-white px-4 py-2 text-sm" onClick={() => setStage('select')}>← 返回选题</button>
            <input className="h-9 w-[320px] rounded-lg border border-[#E5E6EB] px-3 text-sm" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="试卷标题" />
            <span className="text-sm text-[#4E5969]">共 {exam?.sections.reduce((s, sec) => s + sec.questions.length, 0) || 0} 题 · {exam?.totalScore || 0} 分</span>
            <div className="ml-auto flex gap-2">
              <button type="button" className="rounded-lg border border-[#E5E6EB] bg-white px-4 py-2 text-sm" onClick={() => { if (exam) { saveLayoutExamData(builtExamToLayoutData(exam)); navigate('/teacher/exam-layout', { state: { exam } }) } }}>一键排版</button>
              <button type="button" className="rounded-lg border border-[#E5E6EB] bg-white px-4 py-2 text-sm" onClick={() => { setStage('select'); setBasketOpen(true) }}>调整试题篮</button>
              <button type="button" className="rounded-lg bg-[#165DFF] px-5 py-2 text-sm font-medium text-white" onClick={() => setDownloadOpen(true)}>下载试卷</button>
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E6EB] bg-[#FFFDF8] p-8 shadow-sm" id="exam-preview">
            <h1 className="text-center text-2xl font-bold tracking-wide">{todayLabel}{subject}作业</h1>
            <p className="mt-3 text-center text-sm text-[#4E5969]">学校：____________　姓名：____________　班级：____________　考号：____________</p>
            <p className="mt-1 text-center text-xs text-[#86909C]">（满分 {exam?.totalScore || 0} 分　建议用时 {Math.max(40, (exam?.totalScore || 0) * 2)} 分钟）</p>
            {exam?.sections.map((sec, sectionIndex) => (
              <div key={sec.question_type} className="mt-8">
                <h2 className="mb-3 border-b border-[#D9D9D9] pb-2 text-base font-semibold">
                  {sec.question_type}（{sec.questions.length} 题，共 {sec.questions.reduce((s, q) => s + (q.score || 0), 0)} 分）
                </h2>
                {sec.questions.map((q, questionIndex) => {
                  const qid = `${sec.question_type}_${q.number}_${questionIndex}`
                  const expanded = expandedQuestions.has(qid)
                  return (
                    <div key={qid} className="mb-5 border-b border-dashed border-[#E5E6EB] pb-4">
                      <div className="flex items-start gap-2">
                        <span className="mt-1 shrink-0 cursor-pointer text-xs text-[#86909C]" onClick={() => toggleExpand(qid)}>{expanded ? '▼' : '▶'}</span>
                        <p className="min-w-0 flex-1 text-sm leading-loose" style={{ textIndent: '2em' }}>
                          <strong>{q.number}.</strong>（{q.score} 分）
                          <MathRenderer text={q.content || '（该题暂无题干，请换一题或点编辑补充）'} className="text-sm" />
                        </p>
                        <div className="flex shrink-0 gap-1">
                          <button type="button" className="rounded border border-[#E5E6EB] bg-white px-2 py-1 text-[11px] text-[#4E5969]" disabled={replacingKey === `${sectionIndex}-${questionIndex}`} onClick={() => handleReplaceQuestion(sectionIndex, questionIndex)}>
                            {replacingKey === `${sectionIndex}-${questionIndex}` ? '换题中…' : '🔄 换一题'}
                          </button>
                          <button type="button" className="rounded border border-[#E5E6EB] bg-white px-2 py-1 text-[11px] text-[#4E5969]" onClick={() => openEditQuestion(sectionIndex, questionIndex)}>✏️ 编辑</button>
                        </div>
                      </div>
                      {expanded && (
                        <div className="ml-6 mt-2 space-y-2 rounded-lg bg-[#F7F8FA] p-3 text-xs">
                          {normalizeCardOptions(q.options).length > 0 && (
                            <div className="grid grid-cols-2 gap-1">
                              {normalizeCardOptions(q.options).map((opt, oi) => <MathRenderer key={oi} text={opt} className="text-xs min-w-0 break-words" />)}
                            </div>
                          )}
                          <div><span className="font-semibold text-green-600">答案：</span><MathRenderer text={q.answer} /></div>
                          {q.analysis && q.analysis !== '暂无' && (
                            <div><span className="font-semibold text-blue-600">解析：</span><MathRenderer text={q.analysis} /></div>
                          )}
                          <div className="text-[#86909C]">知识点：{(q as BankQuestion).knowledge_point || '未分类'} · 难度：{q.difficulty} · 来源：{q.source}</div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </main>
      )}

      {/* ===== 右侧悬浮试题篮抽屉 ===== */}
      {basketOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={() => setBasketOpen(false)}>
          <aside className="flex h-full w-[440px] max-w-[92vw] flex-col bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#E5E6EB] px-5 py-4">
              <h3 className="text-base font-semibold">试题篮 · {basket.count} 题</h3>
              <div className="flex items-center gap-3">
                <button type="button" className="text-xs text-[#86909C] hover:text-[#F53F3F]" onClick={basket.clearBasket}>清空</button>
                <button type="button" className="text-xl text-[#86909C]" onClick={() => setBasketOpen(false)}>×</button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {basket.count === 0 && <p className="mt-16 text-center text-sm text-[#86909C]">试题篮是空的，去左侧挑几道题吧</p>}
              {TYPE_ORDER.map((type) => {
                const group = basket.items.filter((item) => (item.question_type || '选择题') === type)
                if (!group.length) return null
                return (
                  <div key={type} className="mb-4">
                    <h4 className="mb-2 text-xs font-semibold text-[#165DFF]">{type}（{group.length} 题）</h4>
                    <div className="space-y-2">
                      {group.map((item: BasketQuestion, i) => (
                        <div key={item.basketId} className="rounded-lg border border-[#E5E6EB] p-3">
                          <div className="mb-1 flex items-start gap-2">
                            <span className="shrink-0 text-xs text-[#86909C]">{i + 1}.</span>
                            <p className="line-clamp-2 flex-1 text-xs leading-relaxed"><MathRenderer text={cleanQuestionContent(item.content, 120)} className="text-xs" /></p>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-[#86909C]">
                            <span>{item.difficulty || '中等'} · {item.knowledge_point || '未分类'}</span>
                            <div className="flex gap-1">
                              <button type="button" className="rounded border border-[#E5E6EB] px-1.5" title="上移" onClick={() => basket.moveItem(item.basketId, -1)}>↑</button>
                              <button type="button" className="rounded border border-[#E5E6EB] px-1.5" title="下移" onClick={() => basket.moveItem(item.basketId, 1)}>↓</button>
                              <button type="button" className="rounded border border-[#E5E6EB] px-1.5 text-[#F53F3F]" onClick={() => basket.removeItem(item.basketId)}>移除</button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="border-t border-[#E5E6EB] px-5 py-4">
              <p className="mb-3 text-sm text-[#4E5969]">
                共 <strong className="text-[#165DFF]">{basket.count}</strong> 题，总分 <strong className="text-[#F53F3F]">{basket.items.reduce((s, q) => s + scoreFor(q.question_type), 0)}</strong> 分
              </p>
              <button type="button" className="w-full rounded-lg bg-[#165DFF] py-3 text-sm font-semibold text-white hover:bg-[#0E4BC7]" onClick={goToPreview}>
                去组卷 →
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* ===== 下载高级设置弹窗 ===== */}
      {downloadOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDownloadOpen(false)}>
          <div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-5 text-lg font-semibold">下载试卷 · 高级设置</h3>
            <div className="space-y-4 text-sm">
              <div>
                <p className="mb-2 font-medium">答案位置</p>
                <div className="flex gap-2">
                  {(['卷尾', '题后', '不显示'] as const).map((v) => (
                    <button key={v} type="button" onClick={() => setDownloadOpts({ ...downloadOpts, answerPos: v })} className={`rounded-md px-4 py-1.5 ${downloadOpts.answerPos === v ? 'bg-[#165DFF] text-white' : 'bg-[#F2F3F5] text-[#4E5969]'}`}>{v}</button>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-2 font-medium">解析内容</p>
                <div className="flex flex-wrap gap-4 text-[#4E5969]">
                  {([
                    ['analysis', '包含解析'],
                    ['knowledgePoint', '包含知识点'],
                    ['videoQr', '视频二维码'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="flex cursor-pointer items-center gap-1.5">
                      <input type="checkbox" className="h-4 w-4 accent-[#165DFF]" checked={downloadOpts[key]} onChange={(e) => setDownloadOpts({ ...downloadOpts, [key]: e.target.checked })} />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="mb-2 font-medium">纸张大小</p>
                  <select className="w-full rounded-md border border-[#E5E6EB] px-2 py-1.5" value={downloadOpts.paper} onChange={(e) => setDownloadOpts({ ...downloadOpts, paper: e.target.value as DownloadOptions['paper'] })}>
                    <option>A4</option><option>A3</option>
                  </select>
                </div>
                <div>
                  <p className="mb-2 font-medium">文件格式</p>
                  <select className="w-full rounded-md border border-[#E5E6EB] px-2 py-1.5" value={downloadOpts.format} onChange={(e) => setDownloadOpts({ ...downloadOpts, format: e.target.value as DownloadOptions['format'] })}>
                    <option>Word</option><option>PDF</option>
                  </select>
                </div>
              </div>
              <div>
                <p className="mb-2 font-medium">正文字号</p>
                <div className="flex gap-2">
                  {(['五号', '小四'] as const).map((v) => (
                    <button key={v} type="button" onClick={() => setDownloadOpts({ ...downloadOpts, fontSize: v })} className={`rounded-md px-4 py-1.5 ${downloadOpts.fontSize === v ? 'bg-[#165DFF] text-white' : 'bg-[#F2F3F5] text-[#4E5969]'}`}>{v}</button>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" className="rounded-lg border border-[#E5E6EB] px-5 py-2 text-sm" onClick={() => setDownloadOpen(false)}>取消</button>
              <button type="button" className="rounded-lg bg-[#165DFF] px-6 py-2 text-sm font-medium text-white" disabled={!!exporting} onClick={doExport}>
                {exporting ? '生成中…' : '确认下载'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 单题编辑弹窗 */}
      {editingKey && editDraft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setEditingKey(null)}>
          <div className="w-full max-w-2xl rounded-xl border border-[#E5E6EB] bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-4 text-lg font-semibold">编辑试卷中的题目</h3>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-[#86909C]">题干（支持 $...$ LaTeX）</label>
                <textarea className="w-full rounded border border-[#E5E6EB] p-2 text-sm" rows={4} value={editDraft.content} onChange={(e) => setEditDraft({ ...editDraft, content: e.target.value })} />
                <div className="mt-1 rounded bg-[#F7F8FA] p-2 text-sm"><MathRenderer text={editDraft.content} className="text-sm" /></div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#86909C]">正确答案</label>
                <input className="w-full rounded border border-[#E5E6EB] p-2 text-sm" value={editDraft.answer} onChange={(e) => setEditDraft({ ...editDraft, answer: e.target.value })} />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#86909C]">解析（支持 LaTeX）</label>
                <textarea className="w-full rounded border border-[#E5E6EB] p-2 text-sm" rows={3} value={editDraft.analysis} onChange={(e) => setEditDraft({ ...editDraft, analysis: e.target.value })} />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="rounded border border-[#E5E6EB] px-4 py-1.5 text-sm" onClick={() => setEditingKey(null)}>取消</button>
              <button type="button" className="rounded bg-[#165DFF] px-4 py-1.5 text-sm text-white" onClick={saveQuestionEdit}>保存修改</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
