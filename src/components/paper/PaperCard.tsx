import type { PaperItem } from '../../types/paper'

interface Props {
  paper: PaperItem
  isTeacher: boolean
  onPreview: () => void
  onDownload: () => void
  onCollect: () => void
  onEdit?: () => void
  onDelete?: () => void
}

export default function PaperCard({
  paper: p,
  isTeacher,
  onPreview,
  onDownload,
  onCollect,
  onEdit,
  onDelete,
}: Props) {
  const levelColor: Record<string, string> = {
    精品: 'bg-amber-500/15 text-[#D97706] border-amber-500/25',
    免费: 'bg-emerald-500/15 text-[#00A870] border-emerald-500/25',
    特供: 'bg-violet-500/15 text-[#722ED1] border-violet-500/25',
    教辅: 'bg-cyan-500/15 text-[#0A9FCF] border-cyan-500/25',
  }

  return (
    <div className="rounded-[10px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-4 transition hover:border-[#165DFF]/30">
      <div className="flex gap-4 flex-wrap">
        <div className="flex flex-col gap-1.5 shrink-0 w-20">
          <span className={`rounded px-2 py-0.5 text-[10px] border text-center ${levelColor[p.level] || 'bg-[#1D2129]/[0.04] text-[#4E5969] border-[#1D2129]/[0.06]'}`}>
            {p.level || '普通'}
          </span>
          <span className="rounded px-2 py-0.5 text-[10px] bg-[#1D2129]/[0.04] text-[#4E5969] border border-[#1D2129]/[0.06] text-center uppercase">
            {p.file_type}
          </span>
          {p.set_type === 'set' && (
            <span className="rounded px-2 py-0.5 text-[10px] bg-[#165DFF]/10 text-[#165DFF] border border-[#165DFF]/20 text-center">成套</span>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-medium text-[#1D2129] leading-snug mb-1 line-clamp-2">{p.title}</h3>
          <div className="flex flex-wrap gap-2 text-[11px] text-[#4E5969] mb-2">
            {p.subject && <span className="text-[#165DFF]">{p.subject}</span>}
            {p.exam_year && <span>{p.exam_year}年</span>}
            {p.term && p.term !== '无' && <span>{p.term}</span>}
            {p.grade && <span>{p.grade}</span>}
            {p.area && <span>{p.area}</span>}
            {p.page_count > 0 && <span>{p.page_count}页</span>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {p.has_answer && <span className="rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/10 text-[#00A870]">含答案</span>}
            {p.has_analysis && <span className="rounded px-1.5 py-0.5 text-[10px] bg-sky-500/10 text-[#0A9FCF]">含解析</span>}
            <span className="text-[10px] text-[#86909C]">浏览 {p.view_count} · 下载 {p.download_count}</span>
          </div>
        </div>

        <div className="flex flex-col gap-2 shrink-0 justify-center">
          <button type="button" className="rounded-[6px] bg-[#165DFF] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#165DFF]" onClick={onPreview}>
            查看
          </button>
          <button
            type="button"
            className={`rounded-[6px] border px-3 py-1.5 text-xs transition ${p.collected ? 'border-emerald-500/30 bg-emerald-500/10 text-[#00A870]' : 'border-[#1D2129]/[0.08] text-[#4E5969] hover:bg-[#1D2129]/[0.04]'}`}
            onClick={onCollect}
          >
            {p.collected ? '已收藏' : '+ 加入资源篮'}
          </button>
          <button type="button" className="rounded-[6px] border border-[#1D2129]/[0.08] px-3 py-1 text-[11px] text-[#4E5969] hover:text-[#1D2129]" onClick={onDownload}>
            下载
          </button>
          {isTeacher && p.upload_user_id && (
            <div className="flex gap-1">
              {onEdit && (
                <button type="button" className="text-[11px] text-[#4E5969] hover:text-[#165DFF]" onClick={onEdit}>编辑</button>
              )}
              {onDelete && (
                <button type="button" className="text-[11px] text-[#F53F3F]/80 hover:text-[#F53F3F]" onClick={onDelete}>删除</button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
