import { Link } from 'react-router-dom'

/**
 * 前端功能验收地图
 * 目的：把所有"真入口"列成一张可点的地图，供老板按图索骥逐个点。
 * 原则：只登记真实可用的路由；标注该入口的关键动作与依赖。
 */

type Item = { to: string; name: string; desc: string; tag?: string }
type Group = { title: string; hint: string; items: Item[] }

const GROUPS: Group[] = [
  {
    title: '教师 · 组卷与排版（主链路）',
    hint: '从找题到出 PDF / Word 的完整闭环',
    items: [
      { to: '/teacher/exam-builder', name: '智能组卷', desc: '按知识点/难度选题、加入试题篮、生成试卷', tag: '核心' },
      { to: '/teacher/paper-resources', name: '试题试卷库', desc: '浏览公共试卷与真题，支持预览与取用' },
      { to: '/teacher/exam-layout', name: '组卷排版', desc: '把选中的题排成 A4/A3、单双栏、配色、答题留白', tag: '核心' },
      { to: '/teacher/paper-tools', name: '试卷工具箱', desc: '上传烂卷 → AI 结构化 → 预览新版式 → 导出干净 PDF/Word；PDF Tab 开「重建模式」走 IR 重手写卷', tag: '核心' },
      { to: '/teacher/proofread-studio', name: '重建卷校对台', desc: '左原图右重建、差异高亮、逐条确认/修改、一键重出 PDF', tag: '新' },
      { to: '/teacher/paper-diagnosis-report', name: '诊断报告 · 教师版', desc: '接真实诊断输出，三维雷达、讲评重点、导出 PDF', tag: '新' },
      { to: '/teacher/handout-builder', name: '讲义制作', desc: '讲义结构化编排与导出' },
      { to: '/teacher/handout-studio', name: '教辅讲义工作台', desc: 'Tiptap 编辑器 + 数海漫游样式 + 公式插入 + 导出 PDF', tag: '核心' },
      { to: '/teacher/textbook-workshop', name: '教辅书工坊', desc: '整本书解析 → 待核对区 → 补答案/公式 → 导出', tag: '核心' },
      { to: '/teacher/book-builder', name: '辅导书构建', desc: '按章节组织辅导书内容' },
      { to: '/teacher/lesson-prep', name: '智能备课', desc: '按课题生成备课材料' },
      { to: '/teacher/exam', name: 'AI 出题', desc: '按知识点与难度生成新题' },
    ],
  },
  {
    title: '教师 · 题库与学情',
    hint: '数据侧的检索、批处理与诊断',
    items: [
      { to: '/teacher/question-bank', name: '我的题库', desc: '个人题目检索、编辑、组卷引用' },
      { to: '/teacher/question-library', name: '题库总览', desc: '公共题库浏览与筛选' },
      { to: '/teacher/batch-upload', name: '批量上传', desc: '整卷上传、OCR 拆题入库' },
      { to: '/teacher/batch-decompose', name: '批量拆题', desc: 'DOCX/PDF 批量结构化' },
      { to: '/teacher/student-analytics', name: '学情看板', desc: '班级/学生薄弱点与红灯预警' },
      { to: '/teacher/analytics', name: '错题统计', desc: '错题分布与高频失分点' },
      { to: '/teacher/student-progress', name: '学生进度', desc: '规划节点完成度跟踪' },
      { to: '/teacher/classes', name: '我的班级', desc: '班级成员与作业分发' },
      { to: '/teacher/planning', name: '教育规划', desc: '生成学业规划与路线图' },
    ],
  },
  {
    title: '教师 · 智能体（自检与自愈）',
    hint: '看得见思考、看得见修复',
    items: [
      { to: '/teacher/agent-tasks', name: '任务调度台', desc: '后台任务队列、节点状态、产物下载', tag: '核心' },
      { to: '/teacher/selfcheck', name: '自检与自愈控制台', desc: '一键跑「执行→QA→Fixer→复审」，实时看修复过程', tag: '新' },
      { to: '/teacher/agent-board', name: '任务看板', desc: 'GET agent-board：运行中/24h 失败/成功率/最近活动', tag: '新' },
      { to: '/teacher/tasks', name: '我的待办', desc: '待批改、待审核、待分发' },
    ],
  },
  {
    title: '学生端',
    hint: '自助建档、诊断、错题与讲义',
    items: [
      { to: '/student/dashboard', name: '学习中心', desc: '今日任务、规划进度、快捷入口' },
      { to: '/student/diagnosis', name: 'AI 学习诊断', desc: '答题卡/试卷诊断，输出薄弱点' },
      { to: '/student/planning', name: 'AI 教育规划', desc: '生成个性化学习路线' },
      { to: '/student/photo-search', name: '拍照搜题', desc: '拍照识别题目并给出解析' },
      { to: '/student/my-plan', name: '我的规划', desc: '查看/执行规划节点' },
      { to: '/student/assignments', name: '我的作业', desc: '作业列表与提交' },
      { to: '/student/my-textbooks', name: '我的讲义', desc: '老师分发的讲义与微卷' },
      { to: '/student/exam-review', name: '考试复盘', desc: '历次考试得分与错因' },
      { to: '/student/paper-analysis', name: '试卷批改', desc: '上传试卷 → 批改与讲解' },
      { to: '/student/paper-diagnosis-report', name: '诊断报告 · 学生版', desc: '三维雷达 + 过程习惯 + 可执行练习建议', tag: '新' },
      { to: '/student/profile', name: '学生档案', desc: '自助建档、生成家长绑定码' },
      { to: '/student/parent-bind', name: '家长绑定', desc: '输入家长码完成绑定' },
    ],
  },
  {
    title: '家长端',
    hint: '看路线、看红灯、要补救',
    items: [
      { to: '/parent/login', name: '家长登录', desc: '家长码/账号登录' },
      { to: '/parent/dashboard', name: '家长工作台', desc: '孩子概览与待办' },
      { to: '/parent/roadmap', name: '学涯路线图', desc: '多孩子甘特图、红灯预警、审核老师方案', tag: '核心' },
      { to: '/parent/paper-diagnosis-report', name: '诊断报告 · 家长版', desc: '只看可执行的家庭配合动作，不做二次诊断', tag: '新' },
    ],
  },
  {
    title: '管理与质量',
    hint: '老板视角的系统体检',
    items: [
      { to: '/admin/dashboard', name: '管理后台', desc: '用户、资源风控、智能体状态' },
      { to: '/admin/quality-dashboard', name: '质量看板', desc: '今日自动修复次数、交付达标率、CRITICAL、任务总线', tag: '核心' },
    ],
  },
]

export default function AcceptanceMapPage() {
  return (
    <div className="min-h-screen bg-[#F7F8FA] px-6 py-6">
      <div className="mx-auto max-w-6xl">
        <div className="mb-5">
          <h1 className="text-xl font-semibold text-[#1D2129]">前端功能验收地图</h1>
          <p className="mt-1 text-sm text-[#4E5969]">
            下面每个入口都是真实可点的路由，点进去就能操作；标「核心」的是主链路，建议优先验。
          </p>
        </div>

        <div className="mb-5 rounded-2xl border border-[#E5E6EB] bg-white p-4">
          <div className="text-sm font-medium text-[#1D2129]">验收建议顺序（30 分钟跑完）</div>
          <ol className="mt-2 space-y-1 text-sm text-[#4E5969]">
            <li>1. 智能组卷 → 试题篮 → 组卷排版 → 导出 PDF</li>
            <li>2. 试卷工具箱：传一份烂卷 → 结构化 → 预览新版式 → 导出干净 Word</li>
            <li>3. 教辅书工坊 → 待核对区 → 插公式 → 导出 PDF</li>
            <li>4. 自检与自愈控制台：点「开始自检」，看 QA 打回与 Fixer 修复</li>
            <li>5. 质量看板：核对「自动修复次数 / 达标率 / CRITICAL」是否同步变化</li>
            <li>6. 学生端诊断 → 错题本；家长端路线图 → 红灯 → 微卷</li>
          </ol>
        </div>

        <div className="space-y-4">
          {GROUPS.map((g) => (
            <section key={g.title} className="rounded-2xl border border-[#E5E6EB] bg-white p-4">
              <div className="mb-3 flex flex-wrap items-baseline gap-2">
                <h2 className="text-base font-semibold text-[#1D2129]">{g.title}</h2>
                <span className="text-xs text-[#86909C]">{g.hint}</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {g.items.map((it) => (
                  <Link
                    key={it.to}
                    to={it.to}
                    className="group rounded-xl border border-[#E5E6EB] bg-[#FCFCFD] px-3 py-2.5 transition hover:border-[#165DFF] hover:bg-white"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-[#1D2129] group-hover:text-[#165DFF]">{it.name}</span>
                      {it.tag && (
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${it.tag === '核心' ? 'bg-blue-50 text-[#165DFF]' : 'bg-emerald-50 text-[#00A870]'}`}>
                          {it.tag}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[#86909C]">{it.to}</div>
                    <div className="mt-1 line-clamp-2 text-xs text-[#4E5969]">{it.desc}</div>
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>

        <p className="mt-4 text-xs text-[#86909C]">
          说明：本页只登记真实路由。若某个入口点开是空白或报错，请直接告诉我具体 URL，我按 URL 修。
        </p>
      </div>
    </div>
  )
}
