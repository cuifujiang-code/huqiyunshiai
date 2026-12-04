/**
 * PaperDetailPage —— 试题试卷·纯净原卷预览页（对标学科网）
 * ------------------------------------------------------------------
 * 布局：顶部标签（精品解析版 / 文字版 / 图片版）
 *       左侧主预览（PDF 高清 canvas / Word→HTML / 图片）
 *       右侧下载设置（答案位置 / 纸张 / 视频二维码）+ 加入备课/资源篮
 *       底部同源试卷推荐
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import PaperPdfPreviewCanvas from '../components/paper/PaperPdfPreviewCanvas'
import PaperDocxPreview from '../components/paper/PaperDocxPreview'
import { useAuth } from '../context/AuthContext'
import {
  fetchPaperDetail,
  fetchPapers,
  togglePaperCollect,
} from '../lib/paperApi'
import type { PaperItem } from '../types/paper'

type ViewTab = 'analysis' | 'text' | 'image'

const TABS: { id: ViewTab; label: string; desc: string }[] = [
  { id: 'analysis', label: '精品解析版', desc: '含答案解析' },
  { id: 'text', label: '文字版', desc: '可编辑文字' },
  { id: 'image', label: '图片版', desc: '原卷高清图' },
]

const ANSWER_POSITIONS = [
  { id: 'after', label: '每题后' },
  { id: 'end', label: '卷尾' },
  { id: 'none', label: '无答案' },
]
const PAPER_SIZES = [
  { id: 'A4', label: 'A4' },
  { id: 'A3', label: 'A3' },
]

interface DownloadSettings {
  answerPosition: 'after' | 'end' | 'none'
  paperSize: 'A4' | 'A3'
  includeVideoQr: boolean
  includeAnalysis: boolean
  format: 'pdf' | 'docx'
}

export default function PaperDetailPage({ mode }: { mode: 'teacher' | 'student' }) {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const { profile } = useAuth()
  const userId = profile?.id ?? ''

  const [paper, setPaper] = useState<PaperItem | null>(null)
  const [tab, setTab] = useState<ViewTab>('analysis')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [related, setRelated] = useState<PaperItem[]>([])
  const [collected, setCollected] = useState(false)
  const [settings, setSettings] = useState<DownloadSettings>({
    answerPosition: 'after', paperSize: 'A4', includeVideoQr: false, includeAnalysis: true, format: 'pdf',
  })
  const [generating, setGenerating] = useState(false)

  const load = useCallback(async () => {
    if (!id || !userId) return
    setLoading(true)
    setError('')
    try {
      const p = await fetchPaperDetail(userId, id)
      setPaper(p)
      setCollected(Boolean(p.collected))
      // 同源推荐：同学科同年级，排除自身
      try {
        const r = await fetchPapers(userId, {
          subject: p.subject, grade: p.grade, page: 1, pageSize: 7,
        })
        setRelated((r.items || []).filter((x) => x.id !== p.id).slice(0, 6))
      } catch { setRelated([]) }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载试卷失败')
    } finally {
      setLoading(false)
    }
  }, [id, userId])

  useEffect(() => { void load() }, [load])

  const isPdf = paper?.file_type === 'pdf'
  const isImage = paper ? ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(paper.file_type) : false
  const isDoc = paper ? ['doc', 'docx'].includes(paper.file_type) : false

  const previewSrc = useMemo(() => {
    if (!paper?.file_url) return ''
    const sep = paper.file_url.includes('?') ? '&' : '?'
    // 图片版走原卷；文字/解析版都走重生的干净 PDF
    return tab === 'image' ? paper.file_url : `${paper.file_url}${sep}view=${tab}`
  }, [paper, tab])

  const handleDownload = async () => {
    if (!paper || !userId) return
    setGenerating(true)
    try {
      // ★ 权威扣费在服务端（paper_custom_export，每次 5 学币）；
      //   前端不再 guard/settle，否则会与后端 enforceCredits 叠加重复扣费。
      const res = await fetch(`/api/papers/${encodeURIComponent(paper.id)}/export-custom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          answerPosition: settings.answerPosition,
          paperSize: settings.paperSize,
          includeAnalysis: settings.includeAnalysis,
          includeQrcode: settings.includeVideoQr,
          format: settings.format,
        }),
      })
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}))
        alert(detail?.message || (res.status === 402 ? '学币不足，定制导出需要 5 学币' : '定制导出失败'))
        return
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const suffix = settings.format === 'docx' ? 'docx' : 'pdf'
      a.download = `${paper.title.replace(/[\\/:*?"<>|]/g, '_')}_${settings.answerPosition}_${settings.paperSize}.${suffix}`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      alert(e instanceof Error ? e.message : '下载失败')
    } finally {
      setGenerating(false)
    }
  }

  const handleCollect = async () => {
    if (!paper || !userId) return
    try {
      await togglePaperCollect(userId, paper.id, !collected)
      setCollected(!collected)
    } catch { /* ignore */ }
  }

  if (loading) return <div className="p-8 text-sm text-[#86909C]">加载中…</div>
  if (error) return <div className="p-8 text-sm text-[#F53F3F]">{error}</div>
  if (!paper) return null

  return (
    <div className="min-h-screen bg-[#F5F7FA]">
      <DashboardHeader />
      <main className="mx-auto max-w-[1500px] px-4 py-5 lg:px-6">
        {/* 面包屑 */}
        <div className="mb-3 flex items-center gap-2 text-xs text-[#86909C]">
          <button type="button" className="hover:text-[#165DFF]" onClick={() => navigate(mode === 'teacher' ? '/teacher/paper-resources' : '/student/paper-resources')}>
            试题试卷
          </button>
          <span>/</span><span>{paper.subject}</span><span>/</span>
          <span className="truncate text-[#1D2129]">{paper.title}</span>
        </div>

        {/* 顶部标签 */}
        <div className="mb-4 flex flex-wrap items-center gap-1 rounded-lg border border-[#E5E6EB] bg-white p-1">
          {TABS.map((t) => (
            <button key={t.id} type="button" onClick={() => setTab(t.id)}
              className={`rounded-md px-4 py-2 text-sm transition ${tab === t.id
                ? 'bg-[#165DFF] text-white shadow-sm'
                : 'text-[#4E5969] hover:bg-[#F2F3F5]'}`}>
              <span>{t.label}</span>
              <span className={`ml-2 text-[11px] ${tab === t.id ? 'text-white/70' : 'text-[#A9AEB8]'}`}>{t.desc}</span>
            </button>
          ))}
          <div className="ml-auto pr-3 text-xs text-[#86909C]">
            {paper.exam_year}年 · {paper.area} · {paper.grade} · 共{paper.page_count || '—'}页
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_310px]">
          {/* 左侧主预览区 */}
          <section className="overflow-hidden rounded-lg border border-[#E5E6EB] bg-white">
            <div className="flex items-center justify-between border-b border-[#E5E6EB] px-4 py-3">
              <h1 className="truncate text-base font-semibold text-[#1D2129]">{paper.title}</h1>
              <span className="ml-3 shrink-0 rounded bg-[#F2F3F5] px-2 py-1 text-[11px] text-[#4E5969]">
                纯净重生卷 · 无第三方 Logo
              </span>
            </div>
            <div className="min-h-[640px] bg-[#F2F3F5] p-3">
              {tab === 'text' && (
                <div className="mx-auto max-w-[820px] rounded bg-white p-8 text-sm leading-7 text-[#1D2129] shadow-sm">
                  <p className="mb-4 text-center text-lg font-bold">{(paper as any).text_content || paper.title}</p>
                  <p className="text-[#86909C]">文字版内容由结构化提取生成，公式与图形请在「精品解析版」查看。</p>
                </div>
              )}
              {tab !== 'text' && isPdf && (
                <PaperPdfPreviewCanvas src={previewSrc} className="mx-auto w-full max-w-[900px]" />
              )}
              {tab !== 'text' && isImage && (
                <img src={previewSrc} alt={paper.title} className="mx-auto max-w-full rounded shadow" />
              )}
              {tab !== 'text' && isDoc && (
                <PaperDocxPreview paper={paper} userId={userId} />
              )}
            </div>
          </section>

          {/* 右侧交互面板 */}
          <aside className="space-y-4">
            <div className="rounded-lg border border-[#E5E6EB] bg-white p-4">
              <h2 className="mb-4 text-sm font-semibold text-[#1D2129]">下载设置</h2>

              <div className="mb-4">
                <label className="mb-2 block text-xs text-[#4E5969]">答案位置</label>
                <div className="grid grid-cols-3 gap-1 rounded-md bg-[#F2F3F5] p-1">
                  {ANSWER_POSITIONS.map((o) => (
                    <button key={o.id} type="button"
                      onClick={() => setSettings({ ...settings, answerPosition: o.id as any })}
                      className={`rounded py-1.5 text-xs ${settings.answerPosition === o.id
                        ? 'bg-white font-medium text-[#165DFF] shadow-sm' : 'text-[#4E5969]'}`}>
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mb-4">
                <label className="mb-2 block text-xs text-[#4E5969]">纸张大小</label>
                <div className="grid grid-cols-2 gap-1 rounded-md bg-[#F2F3F5] p-1">
                  {PAPER_SIZES.map((o) => (
                    <button key={o.id} type="button"
                      onClick={() => setSettings({ ...settings, paperSize: o.id as any })}
                      className={`rounded py-1.5 text-xs ${settings.paperSize === o.id
                        ? 'bg-white font-medium text-[#165DFF] shadow-sm' : 'text-[#4E5969]'}`}>
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mb-4">
                <label className="mb-2 block text-xs text-[#4E5969]">文件格式</label>
                <div className="grid grid-cols-2 gap-1 rounded-md bg-[#F2F3F5] p-1">
                  {([['pdf', 'PDF（高清印刷）'], ['docx', 'Word（可编辑）']] as const).map(([id, label]) => (
                    <button key={id} type="button"
                      onClick={() => setSettings({ ...settings, format: id })}
                      className={`rounded py-1.5 text-xs ${settings.format === id
                        ? 'bg-white font-medium text-[#165DFF] shadow-sm' : 'text-[#4E5969]'}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="mb-3 flex cursor-pointer items-center justify-between text-xs text-[#4E5969]">
                <span>包含视频讲题二维码</span>
                <input type="checkbox" className="accent-[#165DFF]"
                  checked={settings.includeVideoQr}
                  onChange={(e) => setSettings({ ...settings, includeVideoQr: e.target.checked })} />
              </label>
              <label className="mb-5 flex cursor-pointer items-center justify-between text-xs text-[#4E5969]">
                <span>包含答案解析</span>
                <input type="checkbox" className="accent-[#165DFF]"
                  checked={settings.includeAnalysis}
                  onChange={(e) => setSettings({ ...settings, includeAnalysis: e.target.checked })} />
              </label>

              <button type="button" disabled={generating} onClick={handleDownload}
                className="mb-2 w-full rounded-md bg-[#165DFF] py-2.5 text-sm font-medium text-white hover:bg-[#0E4FD7] disabled:opacity-50">
                {generating ? '生成中…' : '定制下载（5 学币）'}
              </button>
              <button type="button" onClick={handleCollect}
                className="w-full rounded-md border border-[#165DFF]/30 py-2.5 text-sm text-[#165DFF] hover:bg-[#165DFF]/5">
                {collected ? '✓ 已加入资源篮' : '加入备课 / 资源篮'}
              </button>
              <p className="mt-3 text-[11px] leading-5 text-[#A9AEB8]">
                按所选答案位置 / 纸张 / 解析 / 二维码实时重生成；服务端权威扣 5 学币，生成失败自动全额退回。
              </p>
            </div>

            <div className="rounded-lg border border-[#E5E6EB] bg-white p-4 text-xs text-[#4E5969]">
              <div className="mb-2 font-semibold text-[#1D2129]">试卷信息</div>
              <div className="space-y-1.5">
                <div className="flex justify-between"><span>学科</span><span>{paper.subject}</span></div>
                <div className="flex justify-between"><span>年级</span><span>{paper.grade} {paper.term}</span></div>
                <div className="flex justify-between"><span>地区</span><span>{paper.area || '—'}</span></div>
                <div className="flex justify-between"><span>下载量</span><span>{paper.download_count}</span></div>
              </div>
            </div>
          </aside>
        </div>

        {/* 底部推荐区 */}
        {related.length > 0 && (
          <section className="mt-6">
            <h2 className="mb-3 text-base font-semibold text-[#1D2129]">相关试卷推荐</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              {related.map((r) => (
                <button key={r.id} type="button"
                  onClick={() => navigate(`/${mode}/paper/${r.id}`)}
                  className="overflow-hidden rounded-lg border border-[#E5E6EB] bg-white text-left transition hover:border-[#165DFF] hover:shadow-md">
                  <div className="h-20 bg-gradient-to-br from-[#E8F3FF] to-[#F5F7FA] p-2">
                    <div className="h-full rounded border border-[#C9D8F0] bg-white/70" />
                  </div>
                  <div className="p-2">
                    <p className="line-clamp-2 text-xs leading-5 text-[#1D2129]">{r.title}</p>
                    <p className="mt-1 text-[11px] text-[#86909C]">{r.exam_year || ''} {r.area}</p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
