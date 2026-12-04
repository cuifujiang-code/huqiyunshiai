import { NavLink } from 'react-router-dom'

interface Props {
  role: 'teacher' | 'student'
}

const teacherLinks = [
  { to: '/teacher/dashboard', label: '工作台' },
  { to: '/teacher/exam', label: 'AI出题' },
  { to: '/teacher/paper-resources', label: '试题试卷' },
  { to: '/teacher/question-bank', label: '我的题库' },
  { to: '/teacher/student-analytics', label: '学情看板' },
  { to: '/teacher/analytics', label: '错题统计' },
  { to: '/teacher/batch-upload', label: '批量拆题' },
  { to: '/teacher/paper-tools', label: '试卷工具箱' },
  { to: '/teacher/lesson-prep', label: '智能备课' },
  { to: '/teacher/exam-builder', label: '智能组卷' },
  { to: '/teacher/exam-layout', label: '组卷排版' },
  { to: '/teacher/handout-builder', label: '讲义制作' },
  { to: '/teacher/book-builder', label: '辅导书' },
  { to: '/teacher/textbook-workshop', label: '教辅书工坊' },
  { to: '/teacher/planning', label: '教育规划' },
  { to: '/teacher/student-progress', label: '学生进度' },
  { to: '/teacher/classes', label: '我的班级' },
]

const studentLinks = [
  { to: '/student/paper-resources', label: '试题试卷' },
  { to: '/student/dashboard', label: '学习中心' },
  { to: '/student/exam-review', label: '考试复盘' },
  { to: '/student/paper-analysis', label: '试卷批改' },
  { to: '/student/diagnosis', label: 'AI学习诊断' },
  { to: '/student/planning', label: 'AI教育规划' },
  { to: '/student/photo-search', label: '拍照搜题' },
  { to: '/student/my-textbooks', label: '我的讲义' },
  { to: '/student/classes', label: '我的班级' },
]

export default function FeatureNav({ role }: Props) {
  const links = role === 'teacher' ? teacherLinks : studentLinks

  return (
    <nav className="border-b border-blue-500/15 bg-slate-900/40">
      <div className="mx-auto flex max-w-[1600px] gap-1 overflow-x-auto px-4 py-2 sm:px-6">
        {links.map((link) => (
          <NavLink
            key={link.to}
            to={link.to}
            className={({ isActive }) =>
              `shrink-0 rounded-lg px-3 py-1.5 text-sm transition ${
                isActive
                  ? 'bg-blue-500/20 font-medium text-cyan-300'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-blue-200'
              }`
            }
          >
            {link.label}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}
