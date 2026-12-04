import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import MathRenderer from '../components/common/MathRenderer'
import SplitQuestionEditor from '../components/SplitQuestionEditor'
import LatexFormulaEditor from '../components/common/LatexFormulaEditor'
import GeometryBoard from '../components/common/GeometryBoard'
import { useAuth } from '../context/AuthContext'
import { useQuestionBasket } from '../context/QuestionBasketContext'
import { prepareExamFileForDecompose } from '../lib/examUploadPrepare'
import QuestionImportModal from '../components/QuestionImportModal'
import SearchHighlight from '../components/common/SearchHighlight'
import QuestionAiPanel from '../components/QuestionAiPanel'
import KnowledgePointTreeSelector from '../components/knowledge/KnowledgePointTreeSelector'
import QuestionBankSidebar, { type SidebarTab } from '../components/questionBank/QuestionBankSidebar'
import { defaultGradeForSubject, hasTopicTaxonomy } from '../data/topicTaxonomy'
import {
  batchImportQuestions,
  batchGenerateQuestionAnalysis,
  batchUpdateTags,
  batchUpdateVisibility,
  createQuestion,
  deleteQuestions,
  fetchQuestions,
  fetchQuestionStats,
  fetchTopics,
  importQuestionsFromExcel,
  submitDecomposeTask,
  updateQuestion,
} from '../lib/teacherApi'
import QuestionMetadataFields from '../components/QuestionMetadataFields'
import { sanitizeAnalysisText } from '../lib/analysisText'
import { questionVisualState } from '../lib/questionVisualGuard'
import { knowledgeIdsToLegacyString } from '../lib/knowledgePointTree'
import { normalizeOption, detectChoiceKind, choiceKindLabel } from '../utils/choiceOptions'
import { formatQuestionTag, formatQuestionTags } from '../lib/questionTagLabels'
import type { BankQuestion, MathTopicGroup, TopicsResponse } from '../types/teacher'
import {
  KNOWLEDGE_POINTS,
  buildSubjectKnowledgeTree,
  type TreeNode,
  type TreeNodeLevel,
} from '../data/knowledgePointsBySubject'
import {
  ABILITY_DIMENSIONS,
  DIFFICULTIES,
  QUESTION_SOURCES,
  SUBJECT_QUESTION_TYPES,
  SUITABLE_STAGES,
  TEXTBOOK_VERSIONS,
  TEACHER_GRADES,
  TEACHER_SUBJECTS,
  ALL_QUESTION_TYPES,
  btnPrimary,
  btnSecondary,
  inputClass,
  selectClass,
} from '../types/teacher'

/* ===================================================================
   Tree Data Types & Constants
   =================================================================== */



interface FilterPath {
  subject: string
  grade: string
  semester: string
  knowledge_point: string
}

interface ActiveTag {
  id: string
  label: string
  type: 'subject' | 'grade' | 'semester' | 'knowledge_point' | 'difficulty' | 'question_type' | 'source' | 'year' | 'region' | 'custom'
  onRemove: () => void
}

/* ===================================================================
   Knowledge Points by Subject → Grade → Semester
   =================================================================== */


/* ===================================================================
   Build Tree
   =================================================================== */


/** 学科内知识点树节点解析（节点 ID 不含学科，学科由当前选定学科决定） */
function parseSubjectNodeId(nodeId: string, subject: string): FilterPath {
  if (!nodeId.includes('::')) {
    return { subject, grade: nodeId, semester: '', knowledge_point: '' }
  }
  const parts = nodeId.split('::')
  return {
    subject,
    grade: parts[0] || '',
    semester: parts[1] || '',
    knowledge_point: parts.slice(2).join('::') || '',
  }
}

/* ===================================================================
   Empty Question Factory
   =================================================================== */

const emptyQuestion = (subject: string): BankQuestion => ({
  subject,
  grade: '八年级',
  knowledge_point: '',
  knowledge_point_ids: [],
  question_type: '选择题',
  difficulty: '中等',
  content: '',
  options: ['A', 'B', 'C', 'D'],
  answer: '',
  analysis: '',
  source: '手动录入',
  ability_dimension: '',
  suitable_stage: '',
  estimated_time: undefined,
  tags: [],
  visibility: 'personal',
})

/* ===================================================================
   Semantic Icon Map (3 levels)
   =================================================================== */

const LEVEL_ICONS: Record<TreeNodeLevel, string> = {
  subject: '📘',
  grade: '📖',
  semester: '📄',
  knowledge_point: '•',
}

const LEVEL_COLORS: Record<TreeNodeLevel, string> = {
  subject: '#165DFF',
  grade: '#A78BFA',
  semester: '#00B42A',
  knowledge_point: '#D97706',
}

/* ===================================================================
   Sub-component: TreeNodeItem
   =================================================================== */

function TreeNodeItem(props: {
  node: TreeNode
  expanded: Set<string>
  selected: string | null
  depth: number
  onToggle: (id: string) => void
  onSelect: (id: string) => void
}) {
  const { node, expanded, selected, depth, onToggle, onSelect } = props
  const hasChildren = node.children && node.children.length > 0
  const isExpanded = expanded.has(node.id)
  const isSelected = selected === node.id
  const isInPath = selected === node.id || (selected?.startsWith(`${node.id}::`) ?? false)
  const isTopLevel = node.level === 'grade'

  return (
    <div>
      <button
        type="button"
        className={`w-full flex items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-sm transition cursor-pointer
          ${isSelected || isInPath
            ? 'bg-[#165DFF]/10 text-[#165DFF]'
            : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#1D2129]'
          }
          ${isTopLevel ? 'font-semibold' : 'font-normal'}
        `}
        style={{ paddingLeft: `${depth * 16 + 8}px`, color: isSelected || isInPath ? LEVEL_COLORS[node.level] : undefined }}
        onClick={() => {
          onSelect(node.id)
          if (hasChildren) onToggle(node.id)
        }}
      >
        {/* Expand / Collapse arrow */}
        {hasChildren ? (
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
        ) : (
          <span className="w-[14px] shrink-0 text-center text-[10px]">{LEVEL_ICONS[node.level]}</span>
        )}
        {/* Icon & Label */}
        {hasChildren && <span className="text-xs shrink-0">{LEVEL_ICONS[node.level]}</span>}
        <span className="truncate">{node.label}</span>
      </button>
      {/* Children */}
      {hasChildren && isExpanded && (
        <div>
          {node.children!.map((child) => (
            <TreeNodeItem
              key={child.id}
              node={child}
              expanded={expanded}
              selected={selected}
              depth={depth + 1}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/* ===================================================================
   Sub-component: TopicFilterBar / FilterTagRow / SubjectSelector
   =================================================================== */

function TopicFilterBar(props: {
  topics: { topic: string; count: number }[]
  selectedTopic: string
  onTopicChange: (topic: string) => void
}) {
  const { topics, selectedTopic, onTopicChange } = props
  if (!topics.length) return null

  return (
    <div className="flex items-center gap-1 flex-wrap mb-2">
      <span className="text-[11px] text-[#86909C] mr-1 shrink-0">专题：</span>
      <button
        type="button"
        className={`rounded-[6px] px-2.5 py-0.5 text-[11px] transition border ${
          !selectedTopic
            ? 'bg-emerald-500/15 text-[#00A870] border-emerald-500/25'
            : 'bg-[#1D2129]/[0.02] text-[#4E5969] border-[#1D2129]/[0.04] hover:bg-[#1D2129]/[0.04] hover:text-[#4E5969]'
        }`}
        onClick={() => onTopicChange('')}
      >
        全部专题
      </button>
      {topics.map(({ topic, count }) => {
        const isActive = selectedTopic === topic
        return (
          <button
            key={topic}
            type="button"
            className={`rounded-[6px] px-2.5 py-0.5 text-[11px] transition border ${
              isActive
                ? 'bg-[#165DFF]/15 text-[#165DFF] border-[#165DFF]/30'
                : 'bg-[#1D2129]/[0.02] text-[#4E5969] border-[#1D2129]/[0.04] hover:bg-[#1D2129]/[0.04] hover:text-[#4E5969]'
            }`}
            onClick={() => onTopicChange(isActive ? '' : topic)}
          >
            {topic}
            <span className={`ml-1 opacity-70 ${isActive ? 'text-[#165DFF]' : ''}`}>{count}</span>
          </button>
        )
      })}
    </div>
  )
}

function FilterTagRow(props: {
  label: string
  value: string
  options: readonly string[]
  onChange: (value: string) => void
}) {
  const { label, value, options, onChange } = props
  return (
    <div className="flex items-start gap-2 py-1.5 flex-wrap">
      <span className="shrink-0 pt-0.5 text-xs font-medium text-[#4E5969] w-10">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          className={`rounded-full px-3 py-0.5 text-xs transition border ${
            !value
              ? 'bg-[#165DFF] text-white border-[#165DFF]'
              : 'bg-[#1D2129]/[0.03] text-[#4E5969] border-[#1D2129]/[0.08] hover:border-[#165DFF]/40'
          }`}
          onClick={() => onChange('')}
        >
          全部
        </button>
        {options.map((opt) => (
          <button
            key={opt}
            type="button"
            className={`rounded-full px-3 py-0.5 text-xs transition border ${
              value === opt
                ? 'bg-[#165DFF] text-white border-[#165DFF]'
                : 'bg-[#1D2129]/[0.03] text-[#4E5969] border-[#1D2129]/[0.08] hover:border-[#165DFF]/40'
            }`}
            onClick={() => onChange(value === opt ? '' : opt)}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  )
}

function SubjectSelector(props: {
  value: string
  onChange: (subject: string) => void
  counts?: Record<string, number>
}) {
  const { value, onChange, counts } = props
  return (
    <div className="relative">
      <select
        className="appearance-none rounded-[8px] border border-[#165DFF]/40 bg-[#165DFF] pl-3 pr-8 py-2 text-sm font-semibold text-white shadow-sm outline-none cursor-pointer hover:bg-[#165DFF] transition min-w-[140px]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {TEACHER_SUBJECTS.map((s) => (
          <option key={s} value={s} className="bg-[#FFFFFF] text-[#1D2129]">
            高中{s}{counts?.[s] != null ? ` (${counts[s]})` : ''}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#1D2129]/80 text-xs">▼</span>
    </div>
  )
}

/* ===================================================================
   Sub-component: ActivePathBar
   =================================================================== */

function ActivePathBar(props: { selected: string | null; subject: string }) {
  const { selected, subject } = props
  if (!selected) return null

  const { grade, semester, knowledge_point } = parseSubjectNodeId(selected, subject)
  const parts = [subject, grade, semester, knowledge_point].filter(Boolean)

  return (
    <div className="flex items-center gap-1.5 mb-4 text-xs">
      <span className="text-[#4E5969]">当前位置：</span>
      {parts.map((part, i) => (
        <span key={i} className="flex items-center gap-1.5">
          {i > 0 && <span className="text-[#4A5266]">/</span>}
          <span className={`px-2 py-0.5 rounded-[6px] font-medium ${
            i === parts.length - 1
              ? 'bg-[#165DFF]/15 text-[#165DFF]'
              : 'bg-[#1D2129]/[0.04] text-[#4E5969]'
          }`}>
            {part}
          </span>
        </span>
      ))}
    </div>
  )
}

/* ===================================================================
   Sub-component: FilterChips
   =================================================================== */

function FilterChips(props: {
  chips: ActiveTag[]
  onClearAll?: () => void
}) {
  const { chips, onClearAll } = props
  if (chips.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-1.5 mb-3">
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="inline-flex items-center gap-1 rounded-[6px] bg-[#165DFF]/10 px-2 py-0.5 text-xs text-[#165DFF] border border-[#165DFF]/20"
        >
          {chip.label}
          <button
            type="button"
            className="rounded-full p-0.5 hover:bg-[#165DFF]/20 transition"
            onClick={chip.onRemove}
            title="移除"
          >
            <svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round">
              <line x1={18} y1={6} x2={6} y2={18} />
              <line x1={6} y1={6} x2={18} y2={18} />
            </svg>
          </button>
        </span>
      ))}
      {chips.length > 1 && onClearAll && (
        <button
          type="button"
          className="text-xs text-[#4E5969] hover:text-[#1D2129] underline"
          onClick={onClearAll}
        >
          清除全部
        </button>
      )}
    </div>
  )
}

/* ===================================================================
   Sub-component: QuestionCard
   =================================================================== */

/** 来源展示统一为「试题来源：高一」，去掉历史遗留的“拆题”字样 */
function questionSourceLabel(q: BankQuestion): string {
  const clean = (v?: string) => String(v || '').replace(/拆题/g, '').replace(/\s+/g, ' ').trim()
  const grade = clean(q.grade)
  const source = clean(q.source)
  const label = grade || source || '未标注'
  return `试题来源：${label}`
}

function QuestionCard(props: {
  question: BankQuestion
  index: number
  isPublicTab: boolean
  selected: boolean
  highlightKeyword?: string
  onToggleSelect: () => void
  onEdit: () => void
  onDelete: () => void
  onAddToBasket: () => void
  inBasket: boolean
  onTagClick: (tag: string) => void
}) {
  const { question: q, index, isPublicTab, selected, highlightKeyword, onToggleSelect, onEdit, onDelete, onAddToBasket, inBasket, onTagClick } = props
  const latexBlocks = Array.isArray(q.latex_blocks) ? q.latex_blocks : []
  const [showDetail, setShowDetail] = useState(false)
  // 视觉守卫：源图丢失打红色警告；乱码题隐藏内容（任务二兜底 + 任务四前端过滤）
  const visual = useMemo(() => questionVisualState(q), [q.content, q.is_dirty, q.needs_figure])
  const needsFigure = visual.needsFigure || q.needs_figure === true
  // 乱码隐藏只认前端 100% 确定的水印块；is_dirty 题已由后端查询过滤，
  // 不再用字段重复隐藏（避免个别 API 返回脏字段造成合法题被误藏）
  const garbled = visual.garbled
  // 斩草除根：废题（原图丢失/公式损坏/死链）整卡隐藏，绝不让老师滑到半成品
  const unusable = visual.unusable

  const answerText = String(q.answer ?? '').trim()
  const analysisText = String(q.analysis ?? '').trim()
  const hasAnswer = answerText.length > 0 && !/^略$|^无$|^—$|-$/.test(answerText)
  const hasAnalysis = analysisText.length > 0 && !/^略$|^暂无$|^无$/.test(analysisText)
  const canExpand = hasAnswer || hasAnalysis

  const handleCardClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!canExpand) return
    const target = e.target as HTMLElement
    if (target.closest('button, a, input, label, [data-no-expand]')) return
    setShowDetail((v) => !v)
  }

  const difficultyColors: Record<string, string> = {
    '基础': 'bg-emerald-500/15 text-[#00A870] border-emerald-500/25',
    '中等': 'bg-amber-500/15 text-[#D97706] border-amber-500/25',
    '拔高': 'bg-red-500/15 text-[#F53F3F] border-red-500/25',
  }
  // 层级标签：[知识点] [意图方法1] [意图方法2]；无意图库命中时退化为知识点 + 旧意图标签
  const hierarchyTags = (
    q.intent_tags?.length ? q.intent_tags : [q.knowledge_point, q.intent_tag].filter(Boolean) as string[]
  ).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 3)

  // 标签中文化：保留 raw 供筛选，label 只用于展示，重复 label 去重
  const visibleTags = useMemo(() => {
    const seen = new Set<string>()
    const out: { raw: string; label: string }[] = []
    for (const raw of Array.isArray(q.tags) ? q.tags : []) {
      const label = formatQuestionTag(String(raw ?? ''))
      if (!label || seen.has(label)) continue
      seen.add(label)
      out.push({ raw: String(raw ?? ''), label })
    }
    return out.slice(0, 8)
  }, [q.tags])

  // 原图丢失/公式损坏/死链的废题：整卡不渲染，列表中彻底消失
  if (unusable) return null

  return (
    <div
      role={canExpand ? 'button' : undefined}
      tabIndex={canExpand ? 0 : undefined}
      onClick={handleCardClick}
      onKeyDown={(e) => {
        if (!canExpand) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          setShowDetail((v) => !v)
        }
      }}
      className={`rounded-[10px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-4 transition-all hover:border-[#165DFF]/30 hover:shadow-md ${canExpand ? 'cursor-pointer' : ''} ${showDetail ? 'border-[#165DFF]/40 ring-1 ring-[#165DFF]/20' : ''}`}
      style={{ backgroundColor: selected ? 'rgba(37,132,255,0.05)' : '#FFFFFF' }}
    >
      {/* 题源 / 元信息（组卷网风格） */}
      <div className="mb-2 flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <label className="flex items-center gap-2 cursor-pointer select-none shrink-0" data-no-expand>
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              className="rounded border-white/20 bg-transparent accent-[#165DFF]"
            />
          </label>
          <span className="text-xs text-[#165DFF] hover:underline truncate" title={questionSourceLabel(q)}>
            {questionSourceLabel(q)}
          </span>
        </div>
        <span className="text-[10px] text-[#86909C] shrink-0">
          {q.updated_at ? new Date(q.updated_at).toLocaleDateString('zh-CN') : ''}
        </span>
      </div>

      {/* 标签行：题型 / 难度 / 知识点 / 能力维度 */}
      <div className="mb-3 flex flex-wrap gap-1.5">
        <span className="rounded-full bg-[#165DFF]/12 px-2.5 py-0.5 text-[11px] text-[#165DFF] border border-[#165DFF]/20">
          {/* 选择题细分为单选/多选，其它题型保持原样 */}
          {q.question_type === '选择题' || q.question_type === '多选题'
            ? choiceKindLabel(detectChoiceKind(q.question_type, q.answer))
            : q.question_type}
        </span>
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] border ${difficultyColors[q.difficulty] || 'bg-[#1D2129]/[0.04] text-[#4E5969] border-[#1D2129]/[0.06]'}`}>
          {q.difficulty}
        </span>
        {hierarchyTags.length > 0 && (
          <span className="flex flex-wrap items-center gap-1" title={q.intent_detail || hierarchyTags.join(' / ')}>
            {hierarchyTags.map((tag, i) => (
              <span
                key={i}
                className={`rounded px-1.5 py-0.5 text-[11px] border max-w-[220px] truncate ${
                  i === 0
                    ? 'bg-[#1D2129]/[0.04] text-[#4E5969] border-[#1D2129]/[0.06]'
                    : 'bg-[#165DFF]/10 text-[#165DFF] border-[#165DFF]/20'
                }`}
              >
                [{tag}]
              </span>
            ))}
          </span>
        )}
        {q.ability_dimension && (
          <span className="rounded-full bg-violet-500/10 px-2.5 py-0.5 text-[11px] text-[#722ED1] border border-violet-500/20">
            {q.ability_dimension}
          </span>
        )}
        {q.suitable_stage && (
          <span className="rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-[#D97706] border border-amber-500/20">
            {q.suitable_stage}
          </span>
        )}
        {q.textbook_version && (
          <span className="rounded-full bg-cyan-500/10 px-2.5 py-0.5 text-[11px] text-[#0A9FCF] border border-cyan-500/20">
            {q.textbook_version}
          </span>
        )}
        {q.stats && q.stats.total_attempts > 0 && (
          <>
            {q.stats.error_rate != null && (
              <span className="rounded-full bg-red-500/10 px-2.5 py-0.5 text-[11px] text-[#F53F3F] border border-red-500/20" title="错误率">
                错 {(q.stats.error_rate * 100).toFixed(0)}%
              </span>
            )}
            {q.stats.avg_score_rate != null && (
              <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-[#00A870] border border-emerald-500/20" title="平均得分率">
                得分 {(q.stats.avg_score_rate * 100).toFixed(0)}%
              </span>
            )}
          </>
        )}
        {canExpand && !showDetail && (
          <span className="rounded-full bg-[#165DFF]/8 px-2.5 py-0.5 text-[11px] text-[#165DFF]/80 border border-[#165DFF]/15">
            点击查看解析
          </span>
        )}
      </div>

      {/* 视觉守卫警告条：源图丢失 / 乱码隐藏（绝不让老师拿到盲题） */}
      {(needsFigure || garbled) && (
        <div className="mb-2 flex flex-wrap gap-1.5" data-no-expand>
          {needsFigure && (
            <span
              className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-[#F53F3F]"
              title="题干写明「如图/下图」，但源文件里没有图片"
            >
              ⚠️ 本题依赖图形，但源图丢失，请老师手动补图
            </span>
          )}
          {garbled && (
            <span className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-[#F53F3F]">
              ⚠️ 题目内容解析异常，已隐藏
            </span>
          )}
        </div>
      )}

      {/* 题干：学科网式清晰层级——题干加粗、行高舒展 */}
      <div className="mb-3 text-[15px] font-semibold leading-[1.75] text-[#1D2129] question-content-render">
        {garbled ? (
          <span className="text-[#86909C] italic">（内容解析异常，已隐藏以避免误导）</span>
        ) : highlightKeyword?.trim() ? (
          <SearchHighlight text={q.content} keyword={highlightKeyword} className="text-[15px] font-semibold leading-[1.75]" />
        ) : (
          <MathRenderer text={q.content} latexBlocks={latexBlocks} className="text-[15px] font-semibold leading-[1.75]" />
        )}
      </div>

      {/* Options：正文比题干小一档，字母只由渲染层画一次 */}
      {Array.isArray(q.options) && q.options.length > 0 && (
        <div className="mb-1 grid grid-cols-2 gap-2.5">
          {q.options.map((opt: string, oi: number) => {
            const { displayLetter, body } = normalizeOption(opt, oi)
            return (
              <div
                key={oi}
                className="rounded-[6px] bg-[#F7F8FA] border border-[#E5E6EB] px-3 py-2 text-[13px] leading-6 text-[#4E5969]"
              >
                <span className="mr-1 font-semibold text-[#165DFF]">{displayLetter}.</span>
                {highlightKeyword?.trim() ? (
                  <SearchHighlight text={body} keyword={highlightKeyword} className="inline text-[13px] leading-6" />
                ) : (
                  <MathRenderer text={body} latexBlocks={latexBlocks} className="inline text-[13px] leading-6" />
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* 点击展开：答案与解析 */}
      {showDetail && canExpand && (
        <div className="mb-3 rounded-[8px] border border-[#165DFF]/20 bg-[#165DFF]/5 px-3 py-3 space-y-2 text-sm" data-no-expand>
          {hasAnswer && (
            <div>
              <span className="text-xs font-medium text-[#00A870]">答案</span>
              <div className="mt-1 text-[#1D2129]">
                <MathRenderer text={q.answer!} latexBlocks={latexBlocks} />
              </div>
            </div>
          )}
          {hasAnalysis && (
            <div>
              <span className="text-xs font-medium text-[#165DFF]">解析</span>
              <div className="mt-1 text-[#4E5969] leading-relaxed">
                <MathRenderer text={q.analysis!} latexBlocks={latexBlocks} />
              </div>
            </div>
          )}
        </div>
      )}

      {visibleTags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5" data-no-expand>
          {visibleTags.map(({ raw, label }, i) => (
            <button
              key={`${label}-${i}`}
              type="button"
              data-no-expand
              className="rounded-[4px] bg-[#F2F3F5] px-2 py-0.5 text-[11px] leading-5 text-[#86909C] border border-transparent hover:bg-[#E8F3FF] hover:text-[#165DFF] transition cursor-pointer"
              onClick={() => onTagClick(raw)}
              title={`筛选：${label}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex items-center gap-2 pt-2 border-t border-[#1D2129]/[0.04]" data-no-expand>
        {!isPublicTab && (
          <>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-[6px] bg-[#1D2129]/[0.04] px-3 py-1.5 text-xs text-[#4E5969] border border-[#1D2129]/[0.06] hover:bg-[#1D2129]/[0.08] hover:text-[#1D2129] transition"
              onClick={onEdit}
            >
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
              编辑
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-[6px] bg-red-500/8 px-3 py-1.5 text-xs text-[#F53F3F] border border-red-500/12 hover:bg-red-500/16 transition"
              onClick={onDelete}
            >
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
              删除
            </button>
          </>
        )}
        {isPublicTab && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-[6px] bg-[#1D2129]/[0.04] px-3 py-1.5 text-xs text-[#4E5969] border border-[#1D2129]/[0.06] hover:bg-[#1D2129]/[0.08] transition"
            onClick={onEdit}
          >
            <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            查看
          </button>
        )}
        <div className="flex-1" />
        <button
          type="button"
          className={`inline-flex items-center gap-1 rounded-[6px] px-4 py-1.5 text-xs font-medium border transition ${
            inBasket
              ? 'bg-emerald-500/15 text-[#00A870] border-emerald-500/30'
              : 'bg-[#165DFF] text-white border-[#165DFF] hover:bg-[#165DFF]'
          }`}
          onClick={onAddToBasket}
        >
          <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <circle cx={9} cy={21} r={1} /><circle cx={20} cy={21} r={1} />
            <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
          </svg>
          {inBasket ? '已加入试卷筐' : '加入试卷筐'}
        </button>
      </div>
    </div>
  )
}

/* ===================================================================
   Sub-component: EditQuestionModal
   =================================================================== */

function EditQuestionModal(props: {
  editing: BankQuestion
  setEditing: (q: BankQuestion) => void
  onSave: () => void
  onClose: () => void
  isPublicTab: boolean
  editingMode: 'edit' | 'view'
  teacherId: string
  onReload?: () => void
}) {
  const { editing, setEditing, onSave, onClose, isPublicTab, editingMode, teacherId, onReload } = props
  const readonly = editingMode === 'view'
  const [showGeoboard, setShowGeoboard] = useState(false)

  // 后端行数据可能是字符串/null，防御性收敛，避免详情弹窗 .map/.join 崩溃
  const options = Array.isArray(editing.options) ? editing.options : []
  const tags = Array.isArray(editing.tags) ? editing.tags : []
  const questionContent = String(editing.content ?? '')
  const answerText = String(editing.answer ?? '')
  const analysisText = String(editing.analysis ?? '')

  const subjectTypes = SUBJECT_QUESTION_TYPES[editing.subject] || ALL_QUESTION_TYPES

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#1D2129]/[0.08] p-6 shadow-2xl"
        style={{ backgroundColor: '#F5F7FA' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-5 text-lg font-semibold text-[#1D2129] flex items-center gap-2">
          {editing.id
            ? (readonly ? '查看题目' : '编辑题目')
            : '添加题目'}
          {editing.id && <span className="text-xs text-[#4E5969] font-normal">ID: {editing.id.slice(0, 8)}</span>}
        </h3>

        {editing.stats && editing.stats.total_attempts > 0 && (
          <div className="mb-4 flex flex-wrap gap-2 text-xs">
            <span className="rounded-[6px] bg-[#1D2129]/[0.04] px-2 py-1 text-[#4E5969]">
              作答 {editing.stats.total_attempts} 次
            </span>
            {editing.stats.error_rate != null && (
              <span className="rounded-[6px] bg-red-500/10 px-2 py-1 text-[#F53F3F]">
                错误率 {(editing.stats.error_rate * 100).toFixed(1)}%
              </span>
            )}
            {editing.stats.avg_score_rate != null && (
              <span className="rounded-[6px] bg-emerald-500/10 px-2 py-1 text-[#00A870]">
                平均得分率 {(editing.stats.avg_score_rate * 100).toFixed(1)}%
              </span>
            )}
          </div>
        )}

        {editing.id && teacherId && (
          <div className="mb-4">
            <QuestionAiPanel teacherId={teacherId} question={editing} onSavedVariant={onReload} />
          </div>
        )}

        <div className="space-y-3">
          {/* Subject + Grade + Type + Difficulty */}
          <div className="grid grid-cols-2 gap-3">
            <select
              className={inputClass}
              value={editing.subject}
              onChange={(e) => setEditing({ ...editing, subject: e.target.value, question_type: '' })}
              disabled={readonly}
            >
              {TEACHER_SUBJECTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select
              className={inputClass}
              value={editing.grade}
              onChange={(e) => setEditing({ ...editing, grade: e.target.value })}
              disabled={readonly}
            >
              {TEACHER_GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
            <select
              className={inputClass}
              value={editing.question_type}
              onChange={(e) => setEditing({ ...editing, question_type: e.target.value })}
              disabled={readonly}
            >
              {subjectTypes.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select
              className={inputClass}
              value={editing.difficulty}
              onChange={(e) => setEditing({ ...editing, difficulty: e.target.value })}
              disabled={readonly}
            >
              {DIFFICULTIES.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>

          {/* 元数据 + 知识点树 */}
          <QuestionMetadataFields
            draft={editing}
            disabled={readonly}
            onChange={(patch) => setEditing({ ...editing, ...patch })}
          />

          {/* Content with LaTeX Editor */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-[#4E5969]">题目内容</label>
              {!readonly && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[#1D2129]/[0.08] bg-[#1D2129]/[0.03] px-2 py-0.5 text-[11px] text-[#165DFF] hover:bg-[#165DFF]/10 transition"
                  onClick={() => setShowGeoboard(true)}
                >
                  <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    <rect x={3} y={3} width={18} height={18} rx={2} ry={2} />
                    <circle cx={8.5} cy={8.5} r={1.5} />
                    <polyline points="21 15 16 10 5 21" />
                  </svg>
                  几何板
                </button>
              )}
            </div>
            {readonly ? (
              <div className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-3 min-h-[80px]">
                <MathRenderer text={questionContent} className="text-sm leading-relaxed" />
              </div>
            ) : (
              <LatexFormulaEditor
                value={questionContent}
                onChange={(value: string) => setEditing({ ...editing, content: value })}
                placeholder="题目内容（支持 LaTeX: $...$ 行内公式, $$...$$ 独立公式）"
                className="min-h-[120px]"
              />
            )}
          </div>

          {/* Content Preview (LaTeX rendering) */}
          {!readonly && (
            <div>
              <label className="mb-1 block text-xs text-[#4E5969]">内容预览（公式渲染）</label>
              <div className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-3 min-h-[40px]">
                <MathRenderer text={questionContent} className="text-sm leading-relaxed" />
              </div>
            </div>
          )}

          {/* Options */}
          <div>
            <label className="mb-1 block text-xs text-[#4E5969]">选项（每行一个）</label>
            {readonly ? (
              <div className="space-y-1">
                {options.map((opt, i) => (
                  <div key={i} className="rounded-[6px] bg-[#FFFFFF] border border-[#1D2129]/[0.04] px-3 py-1.5 text-xs text-[#4E5969]">
                    <MathRenderer text={String(opt ?? '')} />
                  </div>
                ))}
              </div>
            ) : (
              <LatexFormulaEditor
                value={options.join('\n')}
                onChange={(text) => setEditing({ ...editing, options: text.split('\n') })}
                placeholder="A. 选项A（每行一个，支持 LaTeX）"
              />
            )}
          </div>

          {/* Answer */}
          <div>
            <label className="mb-1 block text-xs text-[#4E5969]">正确答案（支持 LaTeX）</label>
            {readonly ? (
              <div className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-3">
                <span className="text-[#00A870] text-sm"><MathRenderer text={answerText} /></span>
              </div>
            ) : (
              <LatexFormulaEditor
                value={answerText}
                onChange={(value: string) => setEditing({ ...editing, answer: value })}
                placeholder="正确答案（支持 LaTeX）"
              />
            )}
          </div>

          {/* Analysis — Markdown/LaTeX 纯文本 */}
          <div>
            <label className="mb-1 block text-xs text-[#4E5969]">解析（Markdown/LaTeX，块级公式用 $$...$$）</label>
            {readonly ? (
              <div className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-3">
                <MathRenderer text={analysisText} className="text-sm text-[#165DFF]" />
              </div>
            ) : (
              <>
                <LatexFormulaEditor
                  value={analysisText}
                  onChange={(value: string) => setEditing({ ...editing, analysis: sanitizeAnalysisText(value) })}
                  placeholder="解析：支持 $行内$ 与 $$块级$$ 公式"
                />
                {analysisText && (
                  <div className="mt-2 rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA] p-3">
                    <p className="mb-1 text-[10px] text-[#86909C]">KaTeX 预览</p>
                    <MathRenderer text={analysisText} className="text-sm text-[#165DFF]" />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Tags */}
          <div>
            <label className="mb-1 block text-xs text-[#4E5969]">标签（逗号分隔）</label>
            <input
              className={inputClass}
              placeholder="中考真题, 上海, 力学"
              value={tags.join(',')}
              onChange={(e) => setEditing({ ...editing, tags: e.target.value.split(',').map((t: string) => t.trim()).filter(Boolean) })}
              disabled={readonly}
            />
          </div>

          {/* Visibility */}
          {!readonly && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#4E5969]">可见性：</span>
              <select
                className={`${inputClass} w-auto`}
                value={editing.visibility || 'personal'}
                onChange={(e) => setEditing({ ...editing, visibility: e.target.value as 'personal' | 'public' })}
              >
                <option value="personal">个人题库</option>
                <option value="public">公域题库</option>
              </select>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {readonly ? '关闭' : '取消'}
          </button>
          {!readonly && (
            <button type="button" className={btnPrimary} onClick={onSave}>
              保存题目
            </button>
          )}
        </div>

        {/* Geometry Board Modal */}
        {showGeoboard && !readonly && (
          <GeometryBoard
            onSave={(base64: string) => {
              setEditing({ ...editing, content: editing.content + `\n![几何图](${base64})` })
              setShowGeoboard(false)
            }}
            onClose={() => setShowGeoboard(false)}
          />
        )}
      </div>
    </div>
  )
}

/* ===================================================================
   Main Page Component: TeacherQuestionBankPage
   =================================================================== */

export default function TeacherQuestionBankPage() {
  const { profile } = useAuth()
  const teacherId = profile?.id ?? ''

  // Data
  const [items, setItems] = useState<BankQuestion[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>([])

  // Filters
  const [filters, setFilters] = useState({
    subject: '数学',
    grade: '',
    question_type: '',
    difficulty: '',
    source: '',
    keyword: '',
    visibility: 'personal' as 'personal' | 'public',
    knowledge_point: '',
    topic_group: '',
    topic_tag: '',
    textbook_version: '',
    ability_dimension: '',
    suitable_stage: '',
    knowledge_point_id: '',
    min_error_rate: '',
    max_error_rate: '',
    min_estimated_time: '',
    max_estimated_time: '',
  })
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [batchAiLoading, setBatchAiLoading] = useState(false)

  const activeSubject = filters.subject || '数学'
  const subjectTree = useMemo(() => buildSubjectKnowledgeTree(activeSubject), [activeSubject])
  const [kpSearch, setKpSearch] = useState('')

  // Tree state
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set())
  const [selectedTreeNode, setSelectedTreeNode] = useState<string | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('knowledge')

  // Tag chips from filters
  const [activeFilterTags, setActiveFilterTags] = useState<string[]>([])

  // Edit modal
  const [editing, setEditing] = useState<BankQuestion | null>(null)

  // Decompose / Import
  const [splitPreview, setSplitPreview] = useState<Partial<BankQuestion>[] | null>(null)
  const [importing, setImporting] = useState(false)
  const [excelImportOpen, setExcelImportOpen] = useState(false)
  const [excelImporting, setExcelImporting] = useState(false)

  // Exam basket：改用全局试题篮，保证题库页加题后能在智能组卷页继续排版导出
  const basket = useQuestionBasket()

  // Subject/Topic quick filter
  const [subjectTopics, setSubjectTopics] = useState<TopicsResponse | null>(null)
  const [questionStats, setQuestionStats] = useState<{ subjectCounts: Record<string, number>; topicCounts: Record<string, Record<string, number>> } | null>(null)
  const [quickTopicTag, setQuickTopicTag] = useState('')
  const [quickTopicGroup, setQuickTopicGroup] = useState('')

  // Scroll to top on filter/page change
  const mainRef = useRef<HTMLDivElement>(null)

  // Question types based on current filter subject
  const questionTypes = SUBJECT_QUESTION_TYPES[activeSubject] || ALL_QUESTION_TYPES
  const topicGrade = filters.grade || defaultGradeForSubject(activeSubject)
  const topicGroups: MathTopicGroup[] = useMemo(
    () => (subjectTopics?.grouped ? subjectTopics.groups : []),
    [subjectTopics],
  )
  const showTopicTab = hasTopicTaxonomy(topicGrade, activeSubject)

  /* ---- Load data ---- */
  const load = useCallback(async () => {
    if (!teacherId) return
    setLoading(true)
    try {
      const apiFilters: Record<string, string | number> = {
        page,
        pageSize: 10,
        visibility: filters.visibility,
      }
      if (filters.subject) apiFilters.subject = filters.subject
      if (filters.grade) apiFilters.grade = filters.grade
      if (filters.question_type) apiFilters.question_type = filters.question_type
      if (filters.difficulty) apiFilters.difficulty = filters.difficulty
      if (filters.source) apiFilters.source = filters.source
      if (filters.keyword) apiFilters.keyword = filters.keyword
      if (filters.knowledge_point) apiFilters.knowledge_point = filters.knowledge_point
      if (filters.topic_group) apiFilters.topic_group = filters.topic_group
      if (filters.topic_tag) apiFilters.topic_tag = filters.topic_tag
      if (filters.textbook_version) apiFilters.textbook_version = filters.textbook_version
      if (filters.ability_dimension) apiFilters.ability_dimension = filters.ability_dimension
      if (filters.suitable_stage) apiFilters.suitable_stage = filters.suitable_stage
      if (filters.knowledge_point_id) apiFilters.knowledge_point_id = filters.knowledge_point_id
      if (filters.min_error_rate) apiFilters.min_error_rate = filters.min_error_rate
      if (filters.max_error_rate) apiFilters.max_error_rate = filters.max_error_rate
      if (filters.min_estimated_time) apiFilters.min_estimated_time = filters.min_estimated_time
      if (filters.max_estimated_time) apiFilters.max_estimated_time = filters.max_estimated_time

      const data = await fetchQuestions(teacherId, apiFilters)
      setItems(data.items)
      setTotal(data.total)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [teacherId, filters, page])

  useEffect(() => {
    load()
  }, [load])

  /* ---- Load topics & stats ---- */
  useEffect(() => {
    if (!teacherId) return
    let cancelled = false
    Promise.all([
      fetchTopics(teacherId, activeSubject, topicGrade).catch(() => null),
      fetchQuestionStats(teacherId).catch(() => null),
    ]).then(([topics, stats]) => {
      if (cancelled) return
      setSubjectTopics(topics)
      setQuestionStats(stats)
    })
    return () => { cancelled = true }
  }, [teacherId, activeSubject, topicGrade])

  /* ---- Subject / topic handlers ---- */
  const handleSubjectChange = useCallback((subject: string) => {
    setFilters((f) => ({
      ...f,
      subject,
      grade: '',
      knowledge_point: '',
      topic_group: '',
      topic_tag: '',
      question_type: '',
    }))
    setQuickTopicTag('')
    setQuickTopicGroup('')
    setSelectedTreeNode(null)
    setSidebarTab('knowledge')
    setExpandedNodes(new Set())
    setKpSearch('')
    setPage(1)
  }, [])

  const handleQuickTopic = useCallback((topic: string) => {
    setQuickTopicTag(topic)
    setQuickTopicGroup('')
    setFilters((f) => ({ ...f, knowledge_point: topic, topic_tag: '', topic_group: '' }))
    setPage(1)
  }, [])

  const handleMathTopicTag = useCallback((tag: string, group?: string) => {
    setSidebarTab('topic')
    setQuickTopicTag(tag)
    setQuickTopicGroup(group || '')
    setSelectedTreeNode(null)
    setFilters((f) => ({
      ...f,
      topic_tag: tag,
      topic_group: group || '',
      knowledge_point: '',
      grade: '',
    }))
    setPage(1)
  }, [])

  /* ---- Build active tags from filters ---- */
  const activeTagChips = useMemo((): ActiveTag[] => {
    const chips: ActiveTag[] = []
    if (filters.grade) {
      chips.push({
        id: 'tag-grade',
        label: filters.grade,
        type: 'grade',
        onRemove: () => { setFilters((f) => ({ ...f, grade: '', knowledge_point: '' })); setPage(1) },
      })
    }
    if (filters.knowledge_point) {
      chips.push({
        id: 'tag-kp',
        label: filters.knowledge_point,
        type: 'knowledge_point',
        onRemove: () => { setFilters((f) => ({ ...f, knowledge_point: '' })); setPage(1) },
      })
    }
    if (filters.topic_tag) {
      chips.push({
        id: 'tag-topic',
        label: filters.topic_group ? `${filters.topic_group} / ${filters.topic_tag}` : filters.topic_tag,
        type: 'custom',
        onRemove: () => {
          setQuickTopicTag('')
          setQuickTopicGroup('')
          setFilters((f) => ({ ...f, topic_tag: '', topic_group: '' }))
          setPage(1)
        },
      })
    }
    if (filters.question_type) {
      chips.push({
        id: 'tag-type',
        label: filters.question_type,
        type: 'question_type',
        onRemove: () => { setFilters((f) => ({ ...f, question_type: '' })); setPage(1) },
      })
    }
    if (filters.difficulty) {
      chips.push({
        id: 'tag-diff',
        label: filters.difficulty,
        type: 'difficulty',
        onRemove: () => { setFilters((f) => ({ ...f, difficulty: '' })); setPage(1) },
      })
    }
    if (filters.source) {
      chips.push({
        id: 'tag-source',
        label: filters.source,
        type: 'source',
        onRemove: () => { setFilters((f) => ({ ...f, source: '' })); setPage(1) },
      })
    }
    if (filters.textbook_version) {
      chips.push({
        id: 'tag-tbv',
        label: filters.textbook_version,
        type: 'custom',
        onRemove: () => { setFilters((f) => ({ ...f, textbook_version: '' })); setPage(1) },
      })
    }
    if (filters.ability_dimension) {
      chips.push({
        id: 'tag-ability',
        label: filters.ability_dimension,
        type: 'custom',
        onRemove: () => { setFilters((f) => ({ ...f, ability_dimension: '' })); setPage(1) },
      })
    }
    if (filters.suitable_stage) {
      chips.push({
        id: 'tag-stage',
        label: filters.suitable_stage,
        type: 'custom',
        onRemove: () => { setFilters((f) => ({ ...f, suitable_stage: '' })); setPage(1) },
      })
    }
    // Additional tag-based chips
    activeFilterTags.forEach((tag) => {
      chips.push({
        id: `tag-ft-${tag}`,
        label: formatQuestionTag(tag),
        type: 'custom',
        onRemove: () => setActiveFilterTags((t) => t.filter((x) => x !== tag)),
      })
    })
    return chips
  }, [filters, activeFilterTags])

  /* ---- Tree handlers ---- */
  const handleTreeToggle = useCallback((id: string) => {
    setExpandedNodes((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const handleTreeSelect = useCallback((nodeId: string) => {
    setSidebarTab('knowledge')
    setSelectedTreeNode(nodeId)
    const path = parseSubjectNodeId(nodeId, activeSubject)
    setFilters((f) => ({
      ...f,
      subject: activeSubject,
      grade: path.grade || f.grade,
      knowledge_point: path.knowledge_point || '',
    }))
    setQuickTopicTag('')
    setPage(1)
  }, [activeSubject])

  /* ---- Tag click from question card ---- */
  const handleTagClick = useCallback((tag: string) => {
    setActiveFilterTags((prev) => {
      if (prev.includes(tag)) return prev
      return [...prev, tag]
    })
    setPage(1)
  }, [])

  /* ---- Clear all filters ---- */
  const handleClearAll = useCallback(() => {
    setFilters({
      subject: activeSubject,
      grade: '',
      question_type: '',
      difficulty: '',
      source: '',
      keyword: '',
      visibility: filters.visibility,
      knowledge_point: '',
      topic_group: '',
      topic_tag: '',
      textbook_version: '',
      ability_dimension: '',
      suitable_stage: '',
      knowledge_point_id: '',
      min_error_rate: '',
      max_error_rate: '',
      min_estimated_time: '',
      max_estimated_time: '',
    })
    setShowAdvanced(false)
    setActiveFilterTags([])
    setSelectedTreeNode(null)
    setQuickTopicTag('')
    setQuickTopicGroup('')
    setPage(1)
  }, [filters.visibility, activeSubject])

  /* ---- CRUD handlers ---- */
  const handleSave = async () => {
    if (!editing || !teacherId) return
    try {
      const payload: BankQuestion = {
        ...editing,
        analysis: sanitizeAnalysisText(editing.analysis),
        knowledge_point: editing.knowledge_point
          || knowledgeIdsToLegacyString(editing.knowledge_point_ids ?? []),
        knowledge_point_ids: editing.knowledge_point_ids ?? [],
      }
      if (payload.id) await updateQuestion(teacherId, payload.id, payload)
      else await createQuestion(teacherId, payload)
      setEditing(null)
      setMessage('保存成功')
      load()
      if (payload.subject) {
        fetchTopics(teacherId, payload.subject, payload.grade || defaultGradeForSubject(payload.subject)).then(setSubjectTopics).catch(() => {})
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '保存失败')
    }
  }

  const handleDeleteOne = async (id: string) => {
    if (!teacherId || !id) return
    try {
      await deleteQuestions(teacherId, [id])
      setMessage('已删除')
      load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '删除失败')
    }
  }

  const handleBatchDelete = async () => {
    if (!teacherId || selected.length === 0) return
    try {
      await deleteQuestions(teacherId, selected)
      setSelected([])
      setMessage(`已删除 ${selected.length} 道题目`)
      load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '批量删除失败')
    }
  }

  const handleBatchTagUpdate = async () => {
    if (!teacherId || selected.length === 0) return
    const tag = prompt('输入标签（逗号分隔）')
    if (!tag) return
    try {
      await batchUpdateTags(teacherId, selected, tag.split(',').map((t) => t.trim()))
      setSelected([])
      setMessage('标签已更新')
      load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '更新失败')
    }
  }

  const handleBatchAiAnalysis = async () => {
    if (!teacherId || selected.length === 0) return
    setBatchAiLoading(true)
    try {
      const { updated, skipped } = await batchGenerateQuestionAnalysis(teacherId, selected)
      setMessage(`AI解析完成：成功 ${updated} 道，跳过 ${skipped} 道`)
      setSelected([])
      load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '批量解析失败')
    } finally {
      setBatchAiLoading(false)
    }
  }

  const handleVisibilityChange = async (ids: string[], vis: 'personal' | 'public') => {
    if (!teacherId) return
    try {
      await batchUpdateVisibility(teacherId, ids, vis)
      setSelected([])
      setMessage(vis === 'public' ? '已移至公域题库' : '已移至个人题库')
      load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '操作失败')
    }
  }

  const handleImportFile = async (file: File) => {
    if (!teacherId) return
    setImporting(true)
    setMessage(null)
    try {
      const prepared = await prepareExamFileForDecompose(file)
      if (prepared.convertedFromPdf) {
        setMessage('检测到扫描版 PDF，已自动转为图片进行 OCR 拆题…')
      }
      const result = await submitDecomposeTask(
        teacherId,
        prepared.base64,
        prepared.fileName,
        filters.subject || '物理',
        filters.grade || '八年级',
      )
      if (!result.success) {
        throw new Error(result.message || '提交拆题任务失败')
      }
      setMessage('任务已提交，正在后台处理，可稍后查看')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '提交失败')
    } finally {
      setImporting(false)
    }
  }

  const confirmImport = async () => {
    if (!splitPreview || !teacherId) return
    try {
      const { questions, topicTagging } = await batchImportQuestions(teacherId, splitPreview)
      setSplitPreview(null)
      const tagMsg = topicTagging
        ? `；专题自动归类：成功 ${topicTagging.matched}，归入综合题型 ${topicTagging.fallback}`
        : ''
      setMessage(`批量入库成功 ${questions.length} 题${tagMsg}`)
      load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '入库失败')
    }
  }

  const handleExcelImport = async (file: File) => {
    if (!teacherId) throw new Error('请先登录')
    setExcelImporting(true)
    try {
      const result = await importQuestionsFromExcel(teacherId, file)
      if (result.successCount > 0) {
        load()
        setMessage(`Excel 导入完成：成功 ${result.successCount} 条${result.failureCount ? `，失败 ${result.failureCount} 条` : ''}`)
      }
      return result
    } finally {
      setExcelImporting(false)
    }
  }

  /* ---- Toggle question selection ---- */
  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }, [])

  /* ---- Exam basket ---- */
  const toggleBasket = useCallback((q: BankQuestion) => {
    const id = String(q.id || '')
    if (!id) return
    if (basket.isInBasket(id)) basket.removeItem(id)
    else basket.addItem(q, 'bank')
  }, [basket])

  /* ---- Derived values ---- */
  const pageCount = Math.max(1, Math.ceil(total / 10))
  const isPublicTab = filters.visibility === 'public'
  const hasFilters = !!(
    filters.grade || filters.question_type || filters.difficulty || filters.source || filters.keyword
    || filters.knowledge_point || filters.topic_tag || filters.topic_group
    || filters.textbook_version || filters.ability_dimension || filters.suitable_stage
    || filters.knowledge_point_id || filters.min_error_rate || filters.max_error_rate
    || filters.min_estimated_time || filters.max_estimated_time || activeFilterTags.length > 0
  )

  return (
    <div className="min-h-screen text-[#1D2129]" style={{ backgroundColor: '#F5F7FA' }}>
      <DashboardHeader title="我的题库" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />

      {/* Main layout: sidebar + content */}
      <div className="flex" style={{ height: 'calc(100vh - 56px)' }}>
        {/* ---- LEFT SIDEBAR ---- */}
        <div
          className="shrink-0 border-r border-[#1D2129]/[0.06] overflow-hidden transition-all duration-200"
          style={{ width: sidebarCollapsed ? 48 : (showTopicTab ? 280 : 260) }}
        >
          <QuestionBankSidebar
            subjectLabel={topicGrade ? `${topicGrade}${activeSubject}` : activeSubject}
            grade={topicGrade}
            subject={activeSubject}
            collapsed={sidebarCollapsed}
            onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
            showTopicTab={showTopicTab}
            activeTab={sidebarTab}
            onTabChange={setSidebarTab}
            kpSearch={kpSearch}
            onKpSearchChange={setKpSearch}
            tree={subjectTree}
            renderTreeNode={(node, depth) => (
              <TreeNodeItem
                key={node.id}
                node={node}
                expanded={expandedNodes}
                selected={selectedTreeNode}
                depth={depth}
                onToggle={handleTreeToggle}
                onSelect={handleTreeSelect}
              />
            )}
            topicGroups={topicGroups}
            selectedTopicTag={quickTopicTag}
            selectedTopicGroup={quickTopicGroup}
            onTopicTagChange={handleMathTopicTag}
          />
        </div>

        {/* ---- RIGHT CONTENT ---- */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* 筛选区 + 题目列表：统一滚动，向下滚动时筛选栏向上滑出 */}
          <div className="flex-1 overflow-y-auto" ref={mainRef}>
          {/* Top bar: 学科选择 + tabs */}
          <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-3 border-b border-[#1D2129]/[0.04] flex-wrap"
            style={{ backgroundColor: '#F5F7FA' }}
          >
            <div className="flex items-center gap-4 flex-wrap">
              <SubjectSelector
                value={activeSubject}
                onChange={handleSubjectChange}
                counts={questionStats?.subjectCounts}
              />
              <span className="text-sm text-[#4E5969]">知识点选题</span>
              <div className="flex items-center gap-1 rounded-[10px] p-1" style={{ backgroundColor: '#FFFFFF' }}>
                <button
                  type="button"
                  className={`rounded-[8px] px-4 py-2 text-sm font-medium transition ${
                    !isPublicTab ? 'bg-[#165DFF] text-white shadow' : 'text-[#4E5969] hover:text-[#1D2129]'
                  }`}
                  onClick={() => {
                    setFilters((f) => ({ ...f, visibility: 'personal', grade: '', knowledge_point: '' }))
                    setPage(1); setSelected([]); setSelectedTreeNode(null); setActiveFilterTags([]); setQuickTopicTag('')
                  }}
                >
                  我的题库
                </button>
                <button
                  type="button"
                  className={`rounded-[8px] px-4 py-2 text-sm font-medium transition ${
                    isPublicTab ? 'bg-emerald-600 text-white shadow' : 'text-[#4E5969] hover:text-[#1D2129]'
                  }`}
                  onClick={() => {
                    setFilters((f) => ({ ...f, visibility: 'public', grade: '', knowledge_point: '' }))
                    setPage(1); setSelected([]); setSelectedTreeNode(null); setActiveFilterTags([]); setQuickTopicTag('')
                  }}
                >
                  公域题库
                </button>
              </div>
            </div>

            {/* Exam basket indicator */}
            {basket.count > 0 && (
              <Link
                to="/teacher/exam-builder"
                className="inline-flex items-center gap-1.5 rounded-[8px] bg-emerald-500/10 px-3 py-1.5 text-xs text-[#00A870] border border-emerald-500/20 hover:bg-emerald-500/16 transition"
              >
                <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  <circle cx={9} cy={21} r={1} /><circle cx={20} cy={21} r={1} />
                  <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                </svg>
                试卷筐 ({basket.count})
              </Link>
            )}
          </div>

          {/* 组卷网风格多维筛选 */}
          <div className="px-5 py-3 border-b border-[#1D2129]/[0.04] space-y-1" style={{ backgroundColor: '#F7F9FC' }}>
            <FilterTagRow
              label="来源"
              value={filters.source}
              options={QUESTION_SOURCES}
              onChange={(source) => { setFilters((f) => ({ ...f, source })); setPage(1) }}
            />
            <FilterTagRow
              label="题型"
              value={filters.question_type}
              options={questionTypes}
              onChange={(question_type) => { setFilters((f) => ({ ...f, question_type })); setPage(1) }}
            />
            <FilterTagRow
              label="难度"
              value={filters.difficulty}
              options={DIFFICULTIES}
              onChange={(difficulty) => { setFilters((f) => ({ ...f, difficulty })); setPage(1) }}
            />
            <FilterTagRow
              label="版本"
              value={filters.textbook_version}
              options={TEXTBOOK_VERSIONS}
              onChange={(textbook_version) => { setFilters((f) => ({ ...f, textbook_version })); setPage(1) }}
            />
            <FilterTagRow
              label="能力"
              value={filters.ability_dimension}
              options={ABILITY_DIMENSIONS}
              onChange={(ability_dimension) => { setFilters((f) => ({ ...f, ability_dimension })); setPage(1) }}
            />
            <FilterTagRow
              label="阶段"
              value={filters.suitable_stage}
              options={SUITABLE_STAGES}
              onChange={(suitable_stage) => { setFilters((f) => ({ ...f, suitable_stage })); setPage(1) }}
            />
            <div className="flex items-center gap-3 pt-2 flex-wrap">
              <input
                className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] px-3 py-1.5 text-xs text-[#1D2129] placeholder-[#4E5969] outline-none transition focus:border-[#165DFF] flex-1 min-w-[160px] max-w-xs"
                placeholder="全文搜索：题干/选项/答案/解析…"
                value={filters.keyword}
                onChange={(e) => { setFilters((f) => ({ ...f, keyword: e.target.value })); setPage(1) }}
              />
              <button
                type="button"
                className={`rounded-[8px] border px-3 py-1.5 text-xs transition ${
                  showAdvanced
                    ? 'border-[#165DFF]/40 bg-[#165DFF]/10 text-[#165DFF]'
                    : 'border-[#1D2129]/[0.08] text-[#4E5969] hover:text-[#1D2129]'
                }`}
                onClick={() => setShowAdvanced((v) => !v)}
              >
                高级搜索
              </button>
              <span className="text-xs text-[#86909C] shrink-0">
                共计 <strong className="text-[#1D2129]">{total}</strong> 道试题
                <span className="ml-2 text-[#165DFF]">· 高中{activeSubject}</span>
              </span>
              <div className="flex-1" />
              {!isPublicTab && (
                <div className="flex items-center gap-2 flex-wrap">
                  <button type="button" className={btnPrimary} style={{ fontSize: 12, padding: '6px 12px' }} onClick={() => setEditing(emptyQuestion(activeSubject))}>
                    单题录入
                  </button>
                  <button type="button" className={btnSecondary} style={{ fontSize: 12, padding: '6px 12px' }} onClick={() => setExcelImportOpen(true)}>
                    批量导入
                  </button>
                  <label className={`${btnSecondary} cursor-pointer ${importing ? 'opacity-50 pointer-events-none' : ''}`} style={{ fontSize: 12, padding: '6px 12px' }}>
                    {importing ? '提交中…' : '上传拆题'}
                    <input type="file" accept=".docx,.pdf" className="hidden" onChange={(e) => e.target.files?.[0] && handleImportFile(e.target.files[0])} />
                  </label>
                  <Link to="/teacher/batch-upload" className={btnSecondary} style={{ fontSize: 12, padding: '6px 12px' }}>批量拆题</Link>
                  <Link to="/teacher/analytics" className={btnSecondary} style={{ fontSize: 12, padding: '6px 12px' }}>学情看板</Link>
                </div>
              )}
            </div>
            {showAdvanced && (
              <div className="mt-2 rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA] p-3 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <label className="block text-xs">
                    <span className="text-[#4E5969]">最低错误率 (0-1)</span>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      max={1}
                      className={`${inputClass} mt-1`}
                      placeholder="如 0.4"
                      value={filters.min_error_rate}
                      onChange={(e) => { setFilters((f) => ({ ...f, min_error_rate: e.target.value })); setPage(1) }}
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-[#4E5969]">最高错误率</span>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      max={1}
                      className={`${inputClass} mt-1`}
                      placeholder="如 0.8"
                      value={filters.max_error_rate}
                      onChange={(e) => { setFilters((f) => ({ ...f, max_error_rate: e.target.value })); setPage(1) }}
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-[#4E5969]">最短答题时间(秒)</span>
                    <input
                      type="number"
                      min={0}
                      className={`${inputClass} mt-1`}
                      value={filters.min_estimated_time}
                      onChange={(e) => { setFilters((f) => ({ ...f, min_estimated_time: e.target.value })); setPage(1) }}
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-[#4E5969]">最长答题时间(秒)</span>
                    <input
                      type="number"
                      min={0}
                      className={`${inputClass} mt-1`}
                      value={filters.max_estimated_time}
                      onChange={(e) => { setFilters((f) => ({ ...f, max_estimated_time: e.target.value })); setPage(1) }}
                    />
                  </label>
                </div>
                <div>
                  <span className="mb-1 block text-xs text-[#4E5969]">知识点（树形选择，需先选左侧年级）</span>
                  <KnowledgePointTreeSelector
                    subject={activeSubject}
                    grade={filters.grade || '高一'}
                    value={filters.knowledge_point_id ? [filters.knowledge_point_id] : []}
                    onChange={(ids) => {
                      setFilters((f) => ({ ...f, knowledge_point_id: ids[0] ?? '' }))
                      setPage(1)
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 路径 + 筛选标签（专题已移至左侧边栏） */}
          <div className="px-5 pt-3">
            <ActivePathBar selected={selectedTreeNode} subject={activeSubject} />
            <FilterChips chips={activeTagChips} onClearAll={hasFilters ? handleClearAll : undefined} />
          </div>

          {/* Message toast */}
          {message && (
            <div className="px-5 mb-2 mt-2">
              <p className="rounded-[8px] border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-[#165DFF]">{message}</p>
            </div>
          )}

          {/* Batch operation bar */}
          {selected.length > 0 && (
            <div className="px-5 py-2 flex flex-wrap gap-2 border-b border-[#1D2129]/[0.04]">
              {!isPublicTab && (
                <>
                  <button type="button" className={btnSecondary} style={{ fontSize: 12 }} onClick={handleBatchDelete}>
                    批量删除 ({selected.length})
                  </button>
                  <button type="button" className={btnSecondary} style={{ fontSize: 12 }} onClick={handleBatchTagUpdate}>
                    批量改标签
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-[8px] border border-violet-600/30 bg-transparent px-3 py-1.5 text-xs font-medium text-[#722ED1] transition hover:bg-violet-500/10 disabled:opacity-50"
                    disabled={batchAiLoading}
                    onClick={handleBatchAiAnalysis}
                  >
                    {batchAiLoading ? 'AI解析中…' : `AI批量生成解析 (${selected.length})`}
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-[8px] border border-emerald-600/30 bg-transparent px-3 py-1.5 text-xs font-medium text-[#00A870] transition hover:bg-emerald-500/10"
                    onClick={() => handleVisibilityChange(selected, 'public')}
                  >
                    移至公域
                  </button>
                </>
              )}
              {isPublicTab && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-[8px] border border-amber-600/30 bg-transparent px-3 py-1.5 text-xs font-medium text-[#D97706] transition hover:bg-amber-500/10"
                  onClick={() => handleVisibilityChange(selected, 'personal')}
                >
                  移至个人 ({selected.length})
                </button>
              )}
            </div>
          )}

          {/* Question list */}
          <div className="px-5 py-4 space-y-3">
            {loading ? (
              <div className="flex items-center justify-center py-20">
                <div className="flex items-center gap-2 text-[#4E5969]">
                  <svg className="animate-spin" width={18} height={18} viewBox="0 0 24 24" fill="none">
                    <circle cx={12} cy={12} r={10} stroke="currentColor" strokeWidth={3} strokeDasharray="32" strokeLinecap="round" />
                  </svg>
                  加载中...
                </div>
              </div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <svg width={48} height={48} viewBox="0 0 24 24" fill="none" stroke="#4E5969" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round" className="mb-4 opacity-40">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1={16} y1={13} x2={8} y2={13} />
                  <line x1={16} y1={17} x2={8} y2={17} />
                  <polyline points="10 9 9 9 8 9" />
                </svg>
                <p className="text-[#4E5969] mb-4">
                  {hasFilters ? '筛选条件下暂无题目' : (isPublicTab ? '公域题库暂无题目' : '暂无试题数据')}
                </p>
                {!isPublicTab && !hasFilters && (
                  <Link to="/teacher/batch-upload" className={btnPrimary}>去批量拆题</Link>
                )}
                {hasFilters && (
                  <button type="button" className={btnSecondary} onClick={handleClearAll}>
                    清除筛选
                  </button>
                )}
              </div>
            ) : (
              items.map((q, i) => (
                <QuestionCard
                  key={q.id}
                  question={q}
                  index={i + 1 + (page - 1) * 10}
                  isPublicTab={isPublicTab}
                  selected={selected.includes(q.id!)}
                  highlightKeyword={filters.keyword}
                  onToggleSelect={() => toggleSelect(q.id!)}
                  onEdit={() => setEditing(q)}
                  onDelete={() => handleDeleteOne(q.id!)}
                  onAddToBasket={() => toggleBasket(q)}
                  inBasket={basket.isInBasket(String(q.id || ''))}
                  onTagClick={handleTagClick}
                />
              ))
            )}
          </div>
          </div>{/* end scroll area */}

          {/* Pagination */}
          <div className="shrink-0 px-5 py-3 flex items-center justify-between text-sm text-[#4E5969] border-t border-[#1D2129]/[0.04]">
            <span>共 {total} 题</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                className="rounded-[6px] border border-[#1D2129]/[0.08] bg-transparent px-3 py-1 text-xs text-[#4E5969] hover:bg-[#1D2129]/[0.04] disabled:opacity-30 disabled:cursor-not-allowed transition"
                onClick={() => setPage((p) => p - 1)}
              >
                上一页
              </button>
              <span className="text-xs">
                <span className="text-[#1D2129]">{page}</span>
                <span className="text-[#86909C]"> / {pageCount}</span>
              </span>
              <button
                type="button"
                disabled={page >= pageCount}
                className="rounded-[6px] border border-[#1D2129]/[0.08] bg-transparent px-3 py-1 text-xs text-[#4E5969] hover:bg-[#1D2129]/[0.04] disabled:opacity-30 disabled:cursor-not-allowed transition"
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ---- Edit Modal ---- */}
      {editing && (
        <EditQuestionModal
          editing={editing}
          setEditing={setEditing}
          onSave={handleSave}
          onClose={() => setEditing(null)}
          isPublicTab={isPublicTab}
          editingMode={isPublicTab ? 'view' : 'edit'}
          teacherId={teacherId}
          onReload={load}
        />
      )}

      {/* ---- Split Preview Modal ---- */}
      {splitPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setSplitPreview(null)}>
          <div
            className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#1D2129]/[0.08] p-6 shadow-2xl"
            style={{ backgroundColor: '#F5F7FA' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-4 text-lg font-semibold text-[#1D2129]">
              拆题结果确认（{splitPreview.length} 道）
            </h3>
            <div className="space-y-3">
              {splitPreview.map((q, i) => (
                <div key={i} className="rounded-[10px] border border-[#1D2129]/[0.06] p-4" style={{ backgroundColor: '#FFFFFF' }}>
                  <p className="text-xs text-[#4E5969] mb-2">
                    {q.question_type} · {q.difficulty} · {q.knowledge_point || '未分类'}
                  </p>
                  {teacherId && (
                    <SplitQuestionEditor
                      question={q}
                      teacherId={teacherId}
                      onChange={(updated) => {
                        const next = [...splitPreview]
                        next[i] = updated
                        setSplitPreview(next)
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className={btnSecondary} onClick={() => setSplitPreview(null)}>
                取消
              </button>
              <button type="button" className={btnPrimary} onClick={confirmImport}>
                确认入库
              </button>
            </div>
          </div>
        </div>
      )}

      <QuestionImportModal
        open={excelImportOpen}
        onClose={() => setExcelImportOpen(false)}
        onImport={handleExcelImport}
        loading={excelImporting}
      />
    </div>
  )
}
