import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useWallet } from '../context/WalletContext'
import DashboardHeader from '../components/layout/DashboardHeader'
import PaperCategorySidebar from '../components/paper/PaperCategorySidebar'
import PaperFilterBar from '../components/paper/PaperFilterBar'
import PaperCard from '../components/paper/PaperCard'
import PaperUploadModal from '../components/paper/PaperUploadModal'
import PaperPreviewModal from '../components/paper/PaperPreviewModal'
import PaperBasketModal from '../components/paper/PaperBasketModal'
import {
  defaultPaperFilters,
  filterCategoriesByGrade,
  isGaokaoCategory,
  isJuniorGrade,
  PAPER_SORT_TABS,
  type PaperCategory,
  type PaperFilters,
  type PaperItem,
} from '../types/paper'
import {
  deletePaper,
  downloadPaper,
  fetchPaperCategories,
  fetchPaperCollection,
  fetchPaperDetail,
  fetchPapers,
  togglePaperCollect,
} from '../lib/paperApi'

interface Props {
  mode: 'teacher' | 'student'
}

export default function PaperResourcePage({ mode }: Props) {
  const { profile } = useAuth()
  const { guard, settle } = useWallet()
  const navigate = useNavigate()
  const userId = profile?.id ?? ''
  const isTeacher = mode === 'teacher'

  const [categories, setCategories] = useState<PaperCategory[]>([])
  const [filters, setFilters] = useState<PaperFilters>(defaultPaperFilters())
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  const [selectedKnowledgePath, setSelectedKnowledgePath] = useState('')
  const [selectedKnowledgeLabel, setSelectedKnowledgeLabel] = useState('')
  const [selectedCategoryName, setSelectedCategoryName] = useState('全部')
  // 小屏默认折叠侧栏（48px 图标条），避免 240px 侧栏挤占手机屏内容区
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768,
  )
  const [sortTab, setSortTab] = useState('latest')
  const [viewMode, setViewMode] = useState<'single' | 'set' | ''>('')
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<PaperItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [previewPaper, setPreviewPaper] = useState<PaperItem | null>(null)
  const [basketOpen, setBasketOpen] = useState(false)
  const [basket, setBasket] = useState<PaperItem[]>([])
  const scrollRef = useRef<HTMLDivElement>(null)

  const pageSize = 10
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  const selectedSubject = filters.subject === '不限' ? '' : filters.subject
  const visibleCategories = useMemo(
    () => filterCategoriesByGrade(categories, filters.grade),
    [categories, filters.grade],
  )

  const loadCategories = useCallback(async () => {
    try {
      const cats = await fetchPaperCategories(filters.grade)
      setCategories(cats)
    } catch {
      /* 未配置 Supabase 时静默 */
    }
  }, [filters.grade])

  const loadBasket = useCallback(async () => {
    if (!userId) return
    try {
      const list = await fetchPaperCollection(userId)
      setBasket(list)
    } catch {
      setBasket([])
    }
  }, [userId])

  const loadPapers = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    try {
      const result = await fetchPapers(userId, {
        ...filters,
        category_id: selectedCategoryId,
        knowledge_path: selectedKnowledgePath,
        set_type: viewMode,
        sort: sortTab,
        page,
        pageSize,
        my_uploads: isTeacher && filters.my_uploads,
      })
      setItems(result.items)
      setTotal(result.total)
    } catch {
      setItems([])
      setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [userId, filters, selectedCategoryId, selectedKnowledgePath, viewMode, sortTab, page, isTeacher])

  useEffect(() => {
    loadCategories()
    loadBasket()
  }, [loadCategories, loadBasket])

  useEffect(() => {
    const t = setTimeout(loadPapers, 200)
    return () => clearTimeout(t)
  }, [loadPapers])

  useEffect(() => {
    if (isJuniorGrade(filters.grade) && isGaokaoCategory(categories, selectedCategoryId)) {
      setSelectedCategoryId('')
      setSelectedCategoryName('全部')
      setPage(1)
    }
  }, [filters.grade, categories, selectedCategoryId])

  const handleFilterChange = (patch: Partial<PaperFilters>) => {
    setFilters((f) => ({ ...f, ...patch }))
    setPage(1)
  }

  const handleSubjectSelect = (subject: string) => {
    handleFilterChange({ subject: subject || '不限' })
  }

  const handleCategorySelect = (id: string, name: string) => {
    setSelectedCategoryId(id)
    setSelectedCategoryName(name)
    setPage(1)
  }

  const handlePreview = async (p: PaperItem) => {
    // 新版对标学科网的详情页（三标签 / 右侧下载设置 / 底部推荐）
    navigate(`/${isTeacher ? 'teacher' : 'student'}/paper/${p.id}`)
  }

  const handleDownload = async (p: PaperItem, sharedRef = '') => {
    if (!sharedRef && !(await guard('paper_download_single'))) return
    try {
      // 后端会按 paper_download_single 扣 1 分（sharedRef 用于整套下载幂等去重）
      const { url, fileName } = await downloadPaper(userId, p.id, sharedRef)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName || p.title
      a.target = '_blank'
      a.rel = 'noopener'
      a.click()
    } catch {
      window.open(p.file_url, '_blank')
    }
  }

  /** 整套下载：先一次性扣 10 积分，再把同一 refId 传给每份下载，后端幂等不会重复扣 */
  const handleDownloadAll = async () => {
    if (!basket.length) return
    if (!(await guard('paper_download_bundle'))) return
    const ref = `paper_download_bundle:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
    await settle('paper_download_bundle', ref)
    for (const p of basket) await handleDownload(p, ref)
  }

  const handleCollect = async (p: PaperItem) => {
    const collect = !p.collected
    await togglePaperCollect(userId, p.id, collect)
    setItems((prev) => prev.map((x) => (x.id === p.id ? { ...x, collected: collect } : x)))
    loadBasket()
  }

  const handleDelete = async (p: PaperItem) => {
    if (!confirm('确定删除此试卷？')) return
    await deletePaper(userId, p.id)
    loadPapers()
  }

  const title = useMemo(() => (isTeacher ? '试题试卷' : '试卷资源'), [isTeacher])
  const backTo = isTeacher ? '/teacher/dashboard' : '/student/dashboard'
  const breadcrumb = useMemo(() => {
    const parts = []
    if (selectedSubject) parts.push(selectedSubject)
    if (selectedKnowledgeLabel) parts.push(selectedKnowledgeLabel)
    parts.push(selectedCategoryName)
    return parts.join(' · ')
  }, [selectedSubject, selectedKnowledgeLabel, selectedCategoryName])

  return (
    <div className="min-h-screen text-[#1D2129]" style={{ backgroundColor: '#F5F7FA' }}>
      <DashboardHeader title={title} backTo={backTo} backLabel="返回" featureNavRole={mode} />

      <div className="flex" style={{ height: 'calc(100vh - 56px)' }}>
        <PaperCategorySidebar
          categories={visibleCategories}
          selectedSubject={selectedSubject}
          selectedCategoryId={selectedCategoryId}
          selectedKnowledgePath={selectedKnowledgePath}
          onSubjectSelect={handleSubjectSelect}
          onCategorySelect={handleCategorySelect}
          onKnowledgeSelect={(path, label) => {
            setSelectedKnowledgePath(path)
            setSelectedKnowledgeLabel(label)
            setPage(1)
          }}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        />

        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto" ref={scrollRef}>
            <PaperFilterBar
              filters={filters}
              onChange={handleFilterChange}
              isTeacher={isTeacher}
              syncHref={`/${mode}/paper-resources?sync=1`}
              onUpload={isTeacher ? () => setUploadOpen(true) : undefined}
              onOpenBasket={() => setBasketOpen(true)}
              basketCount={basket.length}
            />

            <div className="border-b border-[#1D2129]/[0.04] px-5 py-2 flex flex-wrap items-center gap-3 bg-[#F5F7FA]">
              <span className="text-xs text-[#4E5969]">{breadcrumb}</span>
              <div className="flex gap-1">
                {PAPER_SORT_TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`rounded-full px-3 py-1 text-xs ${sortTab === t.id ? 'bg-[#165DFF]/20 text-[#165DFF]' : 'text-[#4E5969] hover:text-[#1D2129]'}`}
                    onClick={() => { setSortTab(t.id); setPage(1) }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="flex gap-1 ml-auto">
                <button type="button" className={`text-xs px-2 py-1 rounded ${viewMode === 'single' ? 'text-[#165DFF]' : 'text-[#4E5969]'}`} onClick={() => setViewMode('single')}>单份</button>
                <button type="button" className={`text-xs px-2 py-1 rounded ${viewMode === 'set' ? 'text-[#165DFF]' : 'text-[#4E5969]'}`} onClick={() => setViewMode('set')}>成套</button>
                <button type="button" className={`text-xs px-2 py-1 rounded ${viewMode === '' ? 'text-[#165DFF]' : 'text-[#4E5969]'}`} onClick={() => setViewMode('')}>全部</button>
              </div>
              {isTeacher && (
                <button
                  type="button"
                  className={`text-xs ${filters.my_uploads ? 'text-[#165DFF]' : 'text-[#4E5969]'}`}
                  onClick={() => handleFilterChange({ my_uploads: !filters.my_uploads })}
                >
                  我的上传
                </button>
              )}
            </div>

            <div className="px-5 py-4 space-y-3">
              {loading ? (
                <div className="py-16 text-center text-[#4E5969]">加载中…</div>
              ) : items.length === 0 ? (
                <div className="py-16 text-center text-[#4E5969]">暂无试卷资源</div>
              ) : (
                items.map((p) => (
                  <PaperCard
                    key={p.id}
                    paper={p}
                    isTeacher={isTeacher}
                    onPreview={() => handlePreview(p)}
                    onDownload={() => handleDownload(p)}
                    onCollect={() => handleCollect(p)}
                    onDelete={isTeacher ? () => handleDelete(p) : undefined}
                  />
                ))
              )}
            </div>
          </div>

          <div className="shrink-0 flex items-center justify-between border-t border-[#1D2129]/[0.04] px-5 py-3 text-sm text-[#4E5969]">
            <span>共 {total} 份</span>
            <div className="flex items-center gap-3">
              <button type="button" disabled={page <= 1} className="rounded border border-[#1D2129]/[0.08] px-3 py-1 text-xs disabled:opacity-30" onClick={() => setPage((p) => p - 1)}>上一页</button>
              <span>{page} / {pageCount}</span>
              <button type="button" disabled={page >= pageCount} className="rounded border border-[#1D2129]/[0.08] px-3 py-1 text-xs disabled:opacity-30" onClick={() => setPage((p) => p + 1)}>下一页</button>
            </div>
          </div>
        </div>
      </div>

      {isTeacher && (
        <PaperUploadModal
          open={uploadOpen}
          userId={userId}
          categories={visibleCategories}
          defaultSubject={selectedSubject || '数学'}
          onClose={() => setUploadOpen(false)}
          onSuccess={loadPapers}
        />
      )}

      <PaperPreviewModal
        paper={previewPaper}
        onClose={() => setPreviewPaper(null)}
        onDownload={() => previewPaper && handleDownload(previewPaper)}
      />

      <PaperBasketModal
        open={basketOpen}
        items={basket}
        onClose={() => setBasketOpen(false)}
        onRemove={async (id) => {
          await togglePaperCollect(userId, id, false)
          loadBasket()
          loadPapers()
        }}
        onDownloadAll={handleDownloadAll}
      />
    </div>
  )
}
