/** 上传新资源弹窗：文件 + 定价 + 标签，默认 pending 审核 */
import { useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { uploadResourceFile, prepareUploadBlob, type UploadPhase } from '../../lib/resourceApi'

interface Props {
  open: boolean
  onClose: () => void
  onSuccess: () => void
}

const SUBJECTS = ['数学', '物理', '化学', '语文', '英语', '生物', '历史', '政治', '地理']
const GRADES = ['高一', '高二', '高三', '初中', '其他']
const PRICE_PRESETS = [0, 2, 5]
const BADGES = ['', '精编', '独家']
/** 与后端 resourceRoute.js LICENSE_TEXT 逐字一致，勾选状态会传回后端留痕 */
const LICENSE_TEXT = '本人保证对该资料拥有完整版权，且资料中无水印及第三方商业 Logo。若因侵权引发纠纷，由本人承担全部法律责任。'

export default function ResourceUploadModal({ open, onClose, onSuccess }: Props) {
  const { profile } = useAuth()
  const userId = profile?.id || ''
  const [title, setTitle] = useState('')
  const [titleEdited, setTitleEdited] = useState(false) // 用户是否手动改过标题，改过则不再自动覆盖
  const [subject, setSubject] = useState('数学')
  const [grade, setGrade] = useState('高三')
  const [school, setSchool] = useState('')
  const [tags, setTags] = useState('')
  const [badge, setBadge] = useState('')
  const [price, setPrice] = useState(2)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [licenseAccepted, setLicenseAccepted] = useState(false)
  // ★ 极速上传：真实进度 + 阶段 + 完成提示
  const [progress, setProgress] = useState(0)
  const [phase, setPhase] = useState<UploadPhase | 'idle'>('idle')
  const [compressNote, setCompressNote] = useState('')

  if (!open) return null

  /** 选文件后立刻用 file.name 去后缀自动填标题；高压图片后台压缩并提示节省量 */
  const onPickFile = async (picked: File | undefined) => {
    if (!picked) return
    setFile(picked)
    setError('')
    setProgress(0); setPhase('idle'); setCompressNote('')
    if (!titleEdited) {
      setTitle(picked.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim())
    }
    try {
      const { blob, compressed } = await prepareUploadBlob(picked)
      if (compressed && blob.size < picked.size) {
        const saved = Math.round((1 - blob.size / picked.size) * 100)
        setCompressNote(`图片已智能压缩，体积减少约 ${saved}%（上传更快）`)
      }
    } catch { /* 压缩失败不影响上传，prepareUploadBlob 内部已兜底 */ }
  }

  const submit = async () => {
    setError('')
    if (!title.trim()) { setError('请填写资源标题'); return }
    if (!file) { setError('请选择要上传的文件'); return }
    if (!userId) { setError('请先登录'); return }
    if (!licenseAccepted) { setError('请先阅读并勾选版权免责协议'); return }
    setBusy(true)
    setProgress(0); setPhase('reading')
    try {
      await uploadResourceFile(userId, file, {
        title: title.trim(), subject, grade, school,
        tags: tags.split(/[,，\s]+/).filter(Boolean),
        badge, price,
        licenseAccepted: true,
        licenseText: LICENSE_TEXT,
      }, (pct, ph) => { setProgress(pct); setPhase(ph) })
      // 成功：弹窗停留片刻展示「文件已就绪，正在 AI 审核…」再关闭
      setTimeout(() => {
        setTitle(''); setTitleEdited(false); setTags(''); setFile(null); setPrice(2); setBadge('')
        setLicenseAccepted(false); setProgress(0); setPhase('idle'); setCompressNote('')
        onSuccess(); onClose()
      }, 1100)
    } catch (e) {
      setError((e as Error).message || '上传失败')
      setPhase('idle'); setProgress(0)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-[9998] flex items-center justify-center bg-white/80 px-4 backdrop-blur-sm" onClick={onClose}>
      <div className="modal-panel w-full max-w-lg rounded-2xl border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-7 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-5 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#1D2129]">➕ 上传新资源</h2>
            <p className="mt-1 text-xs text-[#4E5969]">上传后 AI 自动安检（无需人工排队），通过即可被全站老师下载</p>
          </div>
          <button className="text-[#86909C] transition hover:text-[#1D2129]" onClick={onClose}>✕</button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 flex items-center justify-between text-xs text-[#4E5969]">
              <span>资源标题 *</span>
              {title && !titleEdited && <span className="text-[10px] text-[#165DFF]">✨ 已根据文件名自动填入，可修改</span>}
            </label>
            <input className="input-dark" value={title} onChange={(e) => { setTitle(e.target.value); setTitleEdited(true) }} placeholder="选择文件后自动填入，也可手动输入" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs text-[#4E5969]">学科</label>
              <select className="input-dark" value={subject} onChange={(e) => setSubject(e.target.value)}>
                {SUBJECTS.map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs text-[#4E5969]">年级</label>
              <select className="input-dark" value={grade} onChange={(e) => setGrade(e.target.value)}>
                {GRADES.map((g) => <option key={g}>{g}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-[#4E5969]">学校（可选，便于按学校搜索）</label>
            <input className="input-dark" value={school} onChange={(e) => setSchool(e.target.value)} placeholder="如：金华一中" />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-[#4E5969]">标签（逗号分隔）</label>
            <input className="input-dark" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="高考真题, 含解析, 压轴题" />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-[#4E5969]">标记</label>
            <div className="flex gap-2">
              {BADGES.map((b) => (
                <button key={b || 'none'} className={`chip ${badge === b ? 'chip-on' : ''}`} onClick={() => setBadge(b)}>{b || '无'}</button>
              ))}
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-[#4E5969]">下载所需积分</label>
            <div className="flex items-center gap-2">
              {PRICE_PRESETS.map((p) => (
                <button key={p} className={`chip ${price === p ? 'chip-on' : ''}`} onClick={() => setPrice(p)}>{p === 0 ? '免费' : `${p} 分`}</button>
              ))}
              <input type="number" min={0} max={99} className="input-dark w-20" value={price} onChange={(e) => setPrice(Math.max(0, Math.min(99, +e.target.value || 0)))} />
              <span className="text-[11px] text-[#86909C]">你可得 80%</span>
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-[#4E5969]">文件（PDF / Word / PPT / 压缩包，≤50MB）*</label>
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[#1D2129]/[0.15] bg-[#1D2129]/[0.02] px-4 py-5 transition hover:border-[#165DFF]/50 hover:bg-[#165DFF]/[0.04]">
              <span className="text-2xl">{file ? '📎' : '⬆️'}</span>
              <span className="truncate text-sm text-[#4E5969]">{file ? file.name : '点击选择文件（标题自动填入）'}</span>
              <input type="file" className="hidden" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.zip,.rar,.png,.jpg,.jpeg" onChange={(e) => void onPickFile(e.target.files?.[0])} />
            </label>
            {compressNote && <p className="mt-1.5 text-[11px] text-[#00A870]">⚡ {compressNote}</p>}
          </div>

          {/* ★ 极速上传进度条：读文件 → 上传 → AI 审核就绪 */}
          {phase !== 'idle' && (
            <div className="rounded-xl border border-[#165DFF]/25 bg-[#165DFF]/[0.05] p-3.5">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className={phase === 'done' ? 'font-medium text-[#00A870]' : 'text-[#4E5969]'}>
                  {phase === 'reading' ? '⚙️ 正在处理文件…' : phase === 'uploading' ? '⬆️ 正在上传…' : '✅ 文件已就绪，正在 AI 审核…'}
                </span>
                <span className="font-mono text-[#4E5969]">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#F5F7FA]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#165DFF] to-[#165DFF] transition-[width] duration-200 ease-out"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* ★ 版权免责协议：强制勾选，勾选状态传回后端留痕 */}
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-400/20 bg-amber-400/[0.04] p-3 text-[11px] leading-relaxed text-[#4E5969]">
          <input
            type="checkbox"
            checked={licenseAccepted}
            onChange={(e) => setLicenseAccepted(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[#165DFF]"
          />
          <span>{LICENSE_TEXT}</span>
        </label>

        {error && <p className="mt-4 text-xs text-[#F53F3F]">{error}</p>}

        <div className="mt-6 flex justify-end gap-3">
          <button className="rounded-xl border border-[#1D2129]/[0.1] px-5 py-2.5 text-sm text-[#4E5969] transition hover:text-[#1D2129]" onClick={onClose}>取消</button>
          <button
            className="btn-brand text-sm disabled:cursor-not-allowed disabled:opacity-40"
            onClick={submit}
            disabled={busy || !licenseAccepted}
            title={!licenseAccepted ? '请先勾选版权免责协议' : ''}
          >
            {phase === 'done' ? '✅ 已提交，AI 审核中…' : busy ? `上传中 ${progress}%` : '极速上传 · AI 审核'}
          </button>
        </div>
      </div>
    </div>
  )
}
