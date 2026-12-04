import { useMemo, useState } from 'react'
import type { PaperCategory } from '../../types/paper'
import { PAPER_SUBJECTS } from '../../types/paper'
import {
  buildSubjectKnowledgeTree,
  type TreeNode,
} from '../../data/knowledgePointsBySubject'

interface Props {
  categories: PaperCategory[]
  selectedSubject: string
  selectedCategoryId: string
  /** 选中的知识点路径（'高一::上册::集合与常用逻辑用语'），空=不限 */
  selectedKnowledgePath: string
  onSubjectSelect: (subject: string) => void
  onCategorySelect: (id: string, name: string) => void
  onKnowledgeSelect: (path: string, label: string) => void
  collapsed: boolean
  onToggleCollapse: () => void
}

/** 展开状态：节点 id → 是否展开 */
type Expanded = Record<string, boolean>

export default function PaperCategorySidebar({
  categories,
  selectedSubject,
  selectedCategoryId,
  selectedKnowledgePath,
  onSubjectSelect,
  onCategorySelect,
  onKnowledgeSelect,
  collapsed,
  onToggleCollapse,
}: Props) {
  // 知识点树：随选中学科变化
  const [expanded, setExpanded] = useState<Expanded>({})

  const knowledgeTree = useMemo<TreeNode[]>(() => {
    if (!selectedSubject) return []
    return buildSubjectKnowledgeTree(selectedSubject)
  }, [selectedSubject])

  // 当前选中学科的年级（用于默认展开）
  const selectedGrade = selectedKnowledgePath ? selectedKnowledgePath.split('::')[0] : ''

  function toggle(id: string) {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  function isOpen(id: string): boolean {
    if (expanded[id] !== undefined) return expanded[id]
    // 默认：选中知识点所在的年级 + 学期展开
    if (!selectedKnowledgePath) return false
    const [g, sem] = selectedKnowledgePath.split('::')
    return id === g || id === `${g}::${sem}`
  }

  function renderTree(nodes: TreeNode[], depth: number) {
    return nodes.map((node) => {
      const open = isOpen(node.id)
      const hasChildren = Boolean(node.children && node.children.length)
      const active = selectedKnowledgePath === node.id
      // 知识点节点的路径 id 形如 '高一::上册::xxx'
      const label = depth === 0 ? node.label : node.label
      return (
        <div key={node.id}>
          <button
            type="button"
            className={`flex w-full items-center gap-1 rounded py-1.5 pr-3 text-left transition ${
              depth === 0
                ? 'px-4 text-[13px] font-medium'
                : depth === 1
                  ? 'pl-6 text-xs'
                  : 'pl-9 text-[11px]'
            } ${
              active
                ? 'bg-[#165DFF]/15 text-[#165DFF] font-medium'
                : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#1D2129]'
            }`}
            onClick={() => {
              if (hasChildren) toggle(node.id)
              if (node.level === 'knowledge_point') {
                onKnowledgeSelect(node.id, node.label)
              } else if (node.level === 'semester') {
                // 点击学期 → 选中该学期下的全部（用学期路径作为筛选）
                onKnowledgeSelect(node.id, node.label)
              }
            }}
          >
            <span className={`inline-block shrink-0 text-[9px] text-[#86909C] transition ${open ? 'rotate-90' : ''}`}>
              {hasChildren ? '▶' : '·'}
            </span>
            <span className="truncate">{label}</span>
          </button>
          {hasChildren && open && renderTree(node.children!, depth + 1)}
        </div>
      )
    })
  }

  return (
    <div className="flex h-full flex-col border-r border-[#1D2129]/[0.06] bg-[#F5F7FA]" style={{ width: collapsed ? 48 : 240 }}>
      <div className="flex items-center justify-between border-b border-[#1D2129]/[0.04] px-3 py-3">
        {!collapsed && <span className="text-sm font-medium text-[#1D2129]">试题试卷</span>}
        <button
          type="button"
          className="rounded p-1 text-[#4E5969] hover:bg-[#1D2129]/[0.06] hover:text-[#1D2129]"
          onClick={onToggleCollapse}
          title={collapsed ? '展开' : '收起'}
        >
          {collapsed ? '»' : '«'}
        </button>
      </div>
      {!collapsed && (
        <nav className="flex-1 overflow-y-auto py-2 text-sm">
          <div className="px-2 pb-2 mb-1 border-b border-[#1D2129]/[0.04]">
            <p className="px-2 pb-1 text-[10px] uppercase tracking-wide text-[#86909C]">学科</p>
            <button
              type="button"
              className={`block w-full px-3 py-1.5 text-left text-xs rounded transition ${!selectedSubject ? 'bg-[#165DFF]/15 text-[#165DFF]' : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#1D2129]'}`}
              onClick={() => onSubjectSelect('')}
            >
              全部学科
            </button>
            {PAPER_SUBJECTS.map((s) => (
              <button
                key={s}
                type="button"
                className={`block w-full px-3 py-1.5 text-left text-xs rounded transition ${selectedSubject === s ? 'bg-[#165DFF]/15 text-[#165DFF] font-medium' : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04]'}`}
                onClick={() => onSubjectSelect(s)}
              >
                {s}
              </button>
            ))}
          </div>

          {/* ★ 知识点三级树：年级 → 学期(上册/下册) → 知识点 */}
          <div className="px-2 pb-2 mb-1 border-b border-[#1D2129]/[0.04]">
            <p className="px-2 pb-1 text-[10px] uppercase tracking-wide text-[#86909C]">知识点</p>
            {!selectedSubject ? (
              <p className="px-3 py-1.5 text-[11px] text-[#86909C]">先选学科</p>
            ) : knowledgeTree.length === 0 ? (
              <p className="px-3 py-1.5 text-[11px] text-[#86909C]">该学科暂无知识点</p>
            ) : (
              <>
                <button
                  type="button"
                  className={`block w-full px-3 py-1.5 text-left text-xs rounded transition ${!selectedKnowledgePath ? 'bg-[#165DFF]/15 text-[#165DFF]' : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#1D2129]'}`}
                  onClick={() => onKnowledgeSelect('', '全部知识点')}
                >
                  全部知识点
                </button>
                {renderTree(knowledgeTree, 0)}
              </>
            )}
          </div>

          <p className="px-4 pb-1 text-[10px] uppercase tracking-wide text-[#86909C]">分类</p>
          <button
            type="button"
            className={`block w-full px-4 py-2 text-left transition ${!selectedCategoryId ? 'bg-[#165DFF]/15 text-[#165DFF]' : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#1D2129]'}`}
            onClick={() => onCategorySelect('', '全部')}
          >
            全部试卷
          </button>
          {categories.map((cat) => (
            <div key={cat.id}>
              <button
                type="button"
                className={`block w-full px-4 py-2 text-left font-medium transition ${selectedCategoryId === cat.id ? 'bg-[#165DFF]/15 text-[#165DFF]' : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#1D2129]'}`}
                onClick={() => onCategorySelect(cat.id, cat.category_name)}
              >
                {cat.category_name}
              </button>
              {cat.children?.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  className={`block w-full py-1.5 pl-8 pr-4 text-left text-xs transition ${selectedCategoryId === sub.id ? 'bg-[#165DFF]/10 text-[#165DFF]' : 'text-[#4E5969] hover:bg-[#1D2129]/[0.04] hover:text-[#4E5969]'}`}
                  onClick={() => onCategorySelect(sub.id, sub.category_name)}
                >
                  {sub.category_name}
                </button>
              ))}
            </div>
          ))}
        </nav>
      )}
    </div>
  )
}
