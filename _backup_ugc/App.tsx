import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import ProtectedRoute from './components/ProtectedRoute'
import ProtectedRouteAuth from './components/ProtectedRouteAuth'
import { AuthProvider } from './context/AuthContext'
import { FormulaEditorProvider } from './context/FormulaEditorContext'
import { MembershipProvider } from './context/MembershipContext'
import { WalletProvider } from './context/WalletContext'
import { QuestionBasketProvider } from './context/QuestionBasketContext'
import LoginPage from './pages/LoginPage'
import HomePage from './pages/HomePage'
import MemberCenterPage from './pages/MemberCenterPage'
import WalletCenterPage from './pages/WalletCenterPage'
import StudentDashboard from './pages/StudentDashboard'
import StudentDiagnosisPage from './pages/StudentDiagnosisPage'
import StudentPlanningPage from './pages/StudentPlanningPage'
import StudentPhotoSearchPage from './pages/StudentPhotoSearchPage'
import StudentMyTextbooksPage from './pages/student/StudentMyTextbooksPage'
import StudentTextbookDetailPage from './pages/student/StudentTextbookDetailPage'
import StudentClassesPage from './pages/student/StudentClassesPage'
import StudentClassJoinPage from './pages/student/StudentClassJoinPage'
import StudentHandoutClaimPage from './pages/student/StudentHandoutClaimPage'
import VolunteerFilling from './pages/student/VolunteerFilling'
import TeacherBookBuilderPage from './pages/TeacherBookBuilderPage'
import TeacherDashboard from './pages/TeacherDashboard'
import TeacherExamBuilderPage from './pages/TeacherExamBuilderPage'
import TeacherExamPage from './pages/TeacherExamPage'
import TeacherHandoutBuilderPage from './pages/TeacherHandoutBuilderPage'
import TeacherLessonPrepPage from './pages/TeacherLessonPrepPage'
import TeacherPlanningPage from './pages/TeacherPlanningPage'
import TeacherStudentProgressPage from './pages/TeacherStudentProgressPage'
import TeacherQuestionBankPage from './pages/TeacherQuestionBankPage'
import TeacherAnalyticsPage from './pages/TeacherAnalyticsPage'
import TeacherStudentAnalyticsPage from './pages/TeacherStudentAnalyticsPage'
import TeacherTaskCenterPage from './pages/TeacherTaskCenterPage'
import TeacherBatchDecomposePage from './pages/TeacherBatchDecomposePage'
import TeacherPaperToolsPage from './pages/TeacherPaperToolsPage'
import BatchUploadPage from './pages/teacher/BatchUploadPage'
import QuestionLibraryPage from './pages/teacher/QuestionLibraryPage'
import ExamLayoutPage from './pages/teacher/ExamLayoutPage'
import TeacherTextbookWorkshopPage from './pages/teacher/TeacherTextbookWorkshopPage'
import TeacherClassesPage from './pages/teacher/TeacherClassesPage'
import AdminDashboardPage from './pages/admin/AdminDashboardPage'
import ParentDashboardPage from './pages/ParentDashboardPage'
import StudentParentBindPage from './pages/StudentParentBindPage'
import ProtectedRouteAdmin from './components/ProtectedRouteAdmin'
import PaperResourcePage from './pages/PaperResourcePage'
import ExamReviewPage from './pages/ExamReviewPage'
import StudentPaperAnalysisPage from './pages/StudentPaperAnalysisPage'
import FloatingActionButton from './components/common/FloatingActionButton'
import AiCopilot from './components/common/AiCopilot'
import SiteFooter from './components/layout/SiteFooter'
import UserAgreementPage from './pages/legal/UserAgreementPage'
import PrivacyPolicyPage from './pages/legal/PrivacyPolicyPage'
import UploadDisclaimerPage from './pages/legal/UploadDisclaimerPage'
import ErrorBoundary from './components/ErrorBoundary'

/** BrowserRouter 内壳：首页不叠加全局页脚 */
function AppShell() {
  const location = useLocation()
  const isHome = location.pathname === '/'
  return (
    <>
      <AuthProvider>
        <FormulaEditorProvider>
        <MembershipProvider>
          <WalletProvider>
          <QuestionBasketProvider>
          <ErrorBoundary>
          {/* ★ V2 路由过渡：pathname 作 key，切页触发淡入上浮 */}
          <div key={location.pathname} className="page-enter">
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<HomePage />} />
            {/* 合规公示（免登录） */}
            <Route path="/legal/user-agreement" element={<UserAgreementPage />} />
            <Route path="/legal/privacy" element={<PrivacyPolicyPage />} />
            <Route path="/legal/upload-disclaimer" element={<UploadDisclaimerPage />} />
            <Route
              path="/member-center"
              element={
                <ProtectedRouteAuth>
                  <MemberCenterPage />
                </ProtectedRouteAuth>
              }
            />
            <Route
              path="/wallet-center"
              element={
                <ProtectedRouteAuth>
                  <WalletCenterPage />
                </ProtectedRouteAuth>
              }
            />
            <Route
              path="/teacher/dashboard"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/exam"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherExamPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/question-bank"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherQuestionBankPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/analytics"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherAnalyticsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/student-analytics"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherStudentAnalyticsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/task-center"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherTaskCenterPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/question-library"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <QuestionLibraryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/batch-upload"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <BatchUploadPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/batch-decompose"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherBatchDecomposePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/paper-tools"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherPaperToolsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/lesson-prep"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherLessonPrepPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/exam-builder"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherExamBuilderPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/dashboard"
              element={
                <ProtectedRouteAdmin>
                  <AdminDashboardPage />
                </ProtectedRouteAdmin>
              }
            />
            <Route
              path="/teacher/exam-layout"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <ExamLayoutPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/handout-builder"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherHandoutBuilderPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/book-builder"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherBookBuilderPage />
                </ProtectedRoute>
              }
            />
            <Route path="/teacher/book_builder" element={<Navigate to="/teacher/book-builder" replace />} />
            <Route
              path="/teacher/textbook-workshop"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherTextbookWorkshopPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/planning"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherPlanningPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/paper-resources"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <PaperResourcePage mode="teacher" />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/student-progress"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherStudentProgressPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/classes"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherClassesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/dashboard"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/diagnosis"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentDiagnosisPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/planning"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentPlanningPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/volunteer"
              element={
                <ProtectedRoute requiredRole="student">
                  <VolunteerFilling />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/photo-search"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentPhotoSearchPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/my-textbooks"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentMyTextbooksPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/classes"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentClassesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/class-join/:token"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentClassJoinPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/handout/:shareCode"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentHandoutClaimPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/textbook/:taskId"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentTextbookDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/paper-resources"
              element={
                <ProtectedRoute requiredRole="student">
                  <PaperResourcePage mode="student" />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/exam-review"
              element={
                <ProtectedRoute requiredRole="student">
                  <ExamReviewPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/paper-analysis"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentPaperAnalysisPage />
                </ProtectedRoute>
              }
            />
            {/* 开发调试入口：免登录直开批改页。
                仅在 vite 开发模式注册；生产构建会被完全剔除，不留绕过鉴权的路径。 */}
            {import.meta.env.DEV && (
              <Route path="/dev/paper-analysis" element={<StudentPaperAnalysisPage />} />
            )}
            <Route
              path="/student/parent-bind"
              element={
                <ProtectedRoute requiredRole="student">
                  <StudentParentBindPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/parent/dashboard"
              element={
                <ProtectedRoute requiredRole="parent">
                  <ParentDashboardPage />
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </div>
          </ErrorBoundary>
          <FloatingActionButton />
          <AiCopilot />
          {!isHome && <SiteFooter />}
          </QuestionBasketProvider>
          </WalletProvider>
        </MembershipProvider>
        </FormulaEditorProvider>
      </AuthProvider>
    </>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  )
}
