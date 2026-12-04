import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import ProtectedRoute from './components/ProtectedRoute'
import ProtectedRouteAuth from './components/ProtectedRouteAuth'
import { AuthProvider } from './context/AuthContext'
import { FormulaEditorProvider } from './context/FormulaEditorContext'
import { MembershipProvider } from './context/MembershipContext'
import { WalletProvider } from './context/WalletContext'
import { QuestionBasketProvider } from './context/QuestionBasketContext'
import { getRebuildModeMarker } from './lib/rebuildModeMarker'
const LoginPage = lazy(() => import('./pages/LoginPage'))
const AgentTaskDemoPage = lazy(() => import('./pages/teacher/AgentTaskDemoPage'))
const HomePage = lazy(() => import('./pages/HomePage'))
const MemberCenterPage = lazy(() => import('./pages/MemberCenterPage'))
const WalletCenterPage = lazy(() => import('./pages/WalletCenterPage'))
const StudentDashboard = lazy(() => import('./pages/StudentDashboard'))
const StudentDiagnosisPage = lazy(() => import('./pages/StudentDiagnosisPage'))
const StudentPlanningPage = lazy(() => import('./pages/StudentPlanningPage'))
const StudentPhotoSearchPage = lazy(() => import('./pages/StudentPhotoSearchPage'))
const StudentMyTextbooksPage = lazy(() => import('./pages/student/StudentMyTextbooksPage'))
const StudentTextbookDetailPage = lazy(() => import('./pages/student/StudentTextbookDetailPage'))
const StudentClassesPage = lazy(() => import('./pages/student/StudentClassesPage'))
const StudentClassJoinPage = lazy(() => import('./pages/student/StudentClassJoinPage'))
const StudentHandoutClaimPage = lazy(() => import('./pages/student/StudentHandoutClaimPage'))
const VolunteerFilling = lazy(() => import('./pages/student/VolunteerFilling'))
const TeacherBookBuilderPage = lazy(() => import('./pages/TeacherBookBuilderPage'))
const TeacherDashboard = lazy(() => import('./pages/TeacherDashboard'))
const TeacherExamBuilderPage = lazy(() => import('./pages/TeacherExamBuilderPage'))
const TeacherExamPage = lazy(() => import('./pages/TeacherExamPage'))
const TeacherHandoutBuilderPage = lazy(() => import('./pages/TeacherHandoutBuilderPage'))
const TeacherLessonPrepPage = lazy(() => import('./pages/TeacherLessonPrepPage'))
const TeacherPlanningPage = lazy(() => import('./pages/TeacherPlanningPage'))
const TeacherStudentProgressPage = lazy(() => import('./pages/TeacherStudentProgressPage'))
const TeacherQuestionBankPage = lazy(() => import('./pages/TeacherQuestionBankPage'))
const TeacherAnalyticsPage = lazy(() => import('./pages/TeacherAnalyticsPage'))
const TeacherStudentAnalyticsPage = lazy(() => import('./pages/TeacherStudentAnalyticsPage'))
const TeacherTaskCenterPage = lazy(() => import('./pages/TeacherTaskCenterPage'))
const TeacherBatchDecomposePage = lazy(() => import('./pages/TeacherBatchDecomposePage'))
const TeacherPaperToolsPage = lazy(() => import('./pages/TeacherPaperToolsPage'))
const ProofreadStudioPage = lazy(() => import('./pages/teacher/ProofreadStudioPage'))
const PaperDiagnosisReportPage = lazy(() => import('./pages/paperDiagnosis/PaperDiagnosisReportPage'))
const AgentBoardPage = lazy(() => import('./pages/teacher/AgentBoardPage'))
const BatchUploadPage = lazy(() => import('./pages/teacher/BatchUploadPage'))
const QuestionLibraryPage = lazy(() => import('./pages/teacher/QuestionLibraryPage'))
const ExamLayoutPage = lazy(() => import('./pages/teacher/ExamLayoutPage'))
const TeacherTextbookWorkshopPage = lazy(() => import('./pages/teacher/TeacherTextbookWorkshopPage'))
const TeacherHandoutStudioPage = lazy(() => import('./pages/teacher/TeacherHandoutStudioPage'))
const TeacherHandoutListPage = lazy(() => import('./pages/teacher/TeacherHandoutListPage'))
const TeacherMyResourcesPage = lazy(() => import('./pages/teacher/TeacherResourcesPage'))
const ParentRoadmapPage = lazy(() => import('./pages/parent/ParentRoadmapPage'))
const ParentLoginPage = lazy(() => import('./pages/parent/ParentLoginPage'))
const TeacherTasksPage = lazy(() => import('./pages/teacher/TeacherTasksPage'))
const StudentSelfProfilePage = lazy(() => import('./pages/student/StudentSelfProfilePage'))
const StudentAssignmentsPage = lazy(() => import('./pages/student/StudentAssignmentsPage'))
const StudentMyPlanPage = lazy(() => import('./pages/student/StudentMyPlanPage'))
const TeacherStudentDetailPage = lazy(() => import('./pages/teacher/TeacherStudentDetailPage'))
const TeacherClassesPage = lazy(() => import('./pages/teacher/TeacherClassesPage'))
const AdminDashboardPage = lazy(() => import('./pages/admin/AdminDashboardPage'))
const QualityDashboardPage = lazy(() => import('./pages/admin/QualityDashboardPage'))
const AgentSelfCheckPage = lazy(() => import('./pages/teacher/AgentSelfCheckPage'))
const AcceptanceMapPage = lazy(() => import('./pages/help/AcceptanceMapPage'))
const ParentDashboardPage = lazy(() => import('./pages/ParentDashboardPage'))
const StudentParentBindPage = lazy(() => import('./pages/StudentParentBindPage'))
import ProtectedRouteAdmin from './components/ProtectedRouteAdmin'
const PaperResourcePage = lazy(() => import('./pages/PaperResourcePage'))
const PaperDetailPage = lazy(() => import('./pages/PaperDetailPage'))
const ResourceLibraryPage = lazy(() => import('./pages/ResourceLibraryPage'))
const CreatorSpacePage = lazy(() => import('./pages/CreatorSpacePage'))
const ExamReviewPage = lazy(() => import('./pages/ExamReviewPage'))
const StudentPaperAnalysisPage = lazy(() => import('./pages/StudentPaperAnalysisPage'))
import FloatingActionButton from './components/common/FloatingActionButton'
import AiCopilot from './components/common/AiCopilot'
import AgentTaskCenter from './components/common/AgentTaskCenter'
import SiteFooter from './components/layout/SiteFooter'
const UserAgreementPage = lazy(() => import('./pages/legal/UserAgreementPage'))
const PrivacyPolicyPage = lazy(() => import('./pages/legal/PrivacyPolicyPage'))
const UploadDisclaimerPage = lazy(() => import('./pages/legal/UploadDisclaimerPage'))
import ErrorBoundary from './components/ErrorBoundary'
import { useBusyFeedback } from './hooks/useBusyFeedback'

/** BrowserRouter 内壳：首页不叠加全局页脚 */
function AppShell() {
  const location = useLocation()
  const isHome = location.pathname === '/'
  useBusyFeedback()
  const rebuildModeMarker = getRebuildModeMarker()
  return (
    <>
      <AuthProvider>
        <FormulaEditorProvider>
        <MembershipProvider>
          <WalletProvider>
          <QuestionBasketProvider>
          <ErrorBoundary>
          {/* ★ V2 路由过渡：pathname 作 key，切页触发淡入上浮 */}
          <div key={location.pathname} className="page-enter" data-rebuild-feature={rebuildModeMarker}>
          <Suspense fallback={<RouteLoading />}>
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
              path="/teacher/student-detail/:userId"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherStudentDetailPage />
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
              path="/teacher/proofread-studio"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <ProofreadStudioPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/paper-diagnosis-report"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <PaperDiagnosisReportPage audience="teacher" />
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
              path="/admin/quality-dashboard"
              element={
                <ProtectedRouteAdmin>
                  <QualityDashboardPage />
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
              path="/teacher/handout-studio"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherHandoutStudioPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/tasks"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherTasksPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/agent-tasks"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <AgentTaskDemoPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/agent-board"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <AgentBoardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/selfcheck"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <AgentSelfCheckPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/help/acceptance-map"
              element={
                <ProtectedRouteAuth>
                  <AcceptanceMapPage />
                </ProtectedRouteAuth>
              }
            />
            <Route
              path="/teacher/handouts"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherHandoutListPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/parent/login"
              element={<ParentLoginPage />}
            />
            <Route
              path="/parent/roadmap"
              element={
                <ProtectedRouteAuth>
                  <ParentRoadmapPage />
                </ProtectedRouteAuth>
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
              path="/teacher/paper/:id"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <PaperDetailPage mode="teacher" />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/resources"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <ResourceLibraryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/my-resources"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <TeacherMyResourcesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/teacher/my-space"
              element={
                <ProtectedRoute requiredRole="teacher">
                  <CreatorSpacePage />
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
              path="/student/my-plan"
              element={
                <ProtectedRouteAuth>
                  <StudentMyPlanPage />
                </ProtectedRouteAuth>
              }
            />
            <Route
              path="/student/profile"
              element={
                <ProtectedRouteAuth>
                  <StudentSelfProfilePage />
                </ProtectedRouteAuth>
              }
            />
            <Route
              path="/student/assignments"
              element={
                <ProtectedRouteAuth>
                  <StudentAssignmentsPage />
                </ProtectedRouteAuth>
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
              path="/student/paper/:id"
              element={
                <ProtectedRoute requiredRole="student">
                  <PaperDetailPage mode="student" />
                </ProtectedRoute>
              }
            />
            <Route
              path="/student/resources"
              element={
                <ProtectedRoute requiredRole="student">
                  <ResourceLibraryPage />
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
            <Route
              path="/student/paper-diagnosis-report"
              element={
                <ProtectedRoute requiredRole="student">
                  <PaperDiagnosisReportPage audience="student" />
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
            <Route
              path="/parent/paper-diagnosis-report"
              element={
                <ProtectedRoute requiredRole="parent">
                  <PaperDiagnosisReportPage audience="parent" />
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
          </div>
          </ErrorBoundary>
          <FloatingActionButton />
          <AiCopilot />
          <AgentTaskCenter />
          {!isHome && <SiteFooter />}
          </QuestionBasketProvider>
          </WalletProvider>
        </MembershipProvider>
        </FormulaEditorProvider>
      </AuthProvider>
    </>
  )
}

function RouteLoading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center bg-slate-50">
      <span className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  )
}
