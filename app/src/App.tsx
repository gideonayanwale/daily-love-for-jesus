import { Routes, Route, Navigate } from 'react-router'
import { lazy, Suspense } from 'react'
import AppLayout from './components/AppLayout'
import AdminRoute from './components/AdminRoute'
import AdminGroupRoute from './components/AdminGroupRoute'
import PrivateRoute from './components/PrivateRoute'
import AppErrorBoundary from './components/AppErrorBoundary'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Home = lazy(() => import('./pages/Home'))
const Bible = lazy(() => import('./pages/Bible'))
const BibleChapter = lazy(() => import('./pages/BibleChapter'))
const BibleReader = lazy(() => import('./pages/BibleReader'))
const Hymns = lazy(() => import('./pages/Hymns'))
const HymnDetail = lazy(() => import('./pages/HymnDetail'))
const Devotionals = lazy(() => import('./pages/Devotionals'))
const DevotionalDetail = lazy(() => import('./pages/DevotionalDetail'))
const Settings = lazy(() => import('./pages/Settings'))
const Community = lazy(() => import('./pages/Community'))
const TheGathering = lazy(() => import('./pages/TheGathering'))
const ReadingJourney = lazy(() => import('./pages/ReadingJourney'))
const Login = lazy(() => import('./pages/Login'))
const PersonalStudySpace = lazy(() => import('./pages/PersonalStudySpace'))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'))
const DevotionalAdmin = lazy(() => import('./pages/admin/DevotionalAdmin'))
const CommunityOwnerAdmin = lazy(() => import('./pages/admin/CommunityOwnerAdmin'))
const SuperAdminDashboard = lazy(() => import('./pages/admin/SuperAdminDashboard'))
const TeacherAssignmentAdmin = lazy(() => import('./pages/admin/TeacherAssignmentAdmin'))
const AdminGroupManagement = lazy(() => import('./pages/admin/AdminGroupManagement'))

function App() {
  return (
    <AppErrorBoundary>
      <Routes>
        <Route path="/" element={<AppLayout />}>
          <Route index element={<Suspense fallback={<Loading />}><Home /></Suspense>} />
          <Route
            path="dashboard"
            element={
              <PrivateRoute>
                <Suspense fallback={<Loading />}>
                  <Dashboard />
                </Suspense>
              </PrivateRoute>
            }
          />
          {/* Bible, hymns, and published devotionals intentionally remain public. */}
          <Route path="bible" element={<Suspense fallback={<Loading />}><Bible /></Suspense>} />
          <Route path="bible/:bookNumber" element={<Suspense fallback={<Loading />}><BibleChapter /></Suspense>} />
          <Route path="bible/:bookNumber/:chapter" element={<Suspense fallback={<Loading />}><BibleReader /></Suspense>} />
          <Route path="hymns" element={<Suspense fallback={<Loading />}><Hymns /></Suspense>} />
          <Route path="hymns/:id" element={<Suspense fallback={<Loading />}><HymnDetail /></Suspense>} />
          <Route path="devotionals" element={<Suspense fallback={<Loading />}><Devotionals /></Suspense>} />
          <Route path="devotionals/:id" element={<Suspense fallback={<Loading />}><DevotionalDetail /></Suspense>} />
          <Route
            path="community"
            element={
              <PrivateRoute>
                <Suspense fallback={<Loading />}><Community /></Suspense>
              </PrivateRoute>
            }
          />
          <Route path="gathering" element={<PrivateRoute><Suspense fallback={<Loading />}><TheGathering /></Suspense></PrivateRoute>} />
          <Route path="reading-journey" element={<PrivateRoute><Suspense fallback={<Loading />}><ReadingJourney /></Suspense></PrivateRoute>} />
          <Route path="settings" element={<PrivateRoute><Suspense fallback={<Loading />}><Settings /></Suspense></PrivateRoute>} />
          <Route path="study-space" element={<PrivateRoute><Suspense fallback={<Loading />}><PersonalStudySpace /></Suspense></PrivateRoute>} />
          <Route path="notifications" element={<PrivateRoute><Suspense fallback={<Loading />}><NotificationsPage /></Suspense></PrivateRoute>} />
          <Route
            path="admin/overview"
            element={
              <AdminRoute>
                <Suspense fallback={<Loading />}>
                  <SuperAdminDashboard />
                </Suspense>
              </AdminRoute>
            }
          />
          <Route
            path="admin/devotionals"
            element={
              <AdminRoute>
                <Suspense fallback={<Loading />}>
                  <DevotionalAdmin />
                </Suspense>
              </AdminRoute>
            }
          />
          <Route
            path="admin/roles"
            element={
              <AdminRoute>
                <Suspense fallback={<Loading />}>
                  <CommunityOwnerAdmin />
                </Suspense>
              </AdminRoute>
            }
          />
          <Route
            path="admin/groups"
            element={
              <AdminGroupRoute>
                <Suspense fallback={<Loading />}>
                  <AdminGroupManagement />
                </Suspense>
              </AdminGroupRoute>
            }
          />
          <Route
            path="admin/teachers"
            element={
              <PrivateRoute>
                <Suspense fallback={<Loading />}>
                  <TeacherAssignmentAdmin />
                </Suspense>
              </PrivateRoute>
            }
          />
        </Route>
        <Route path="/login" element={<Suspense fallback={<Loading />}><Login /></Suspense>} />
        {/* Unknown URLs return visitors to the homepage. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppErrorBoundary>
  )
}

function Loading() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-amber-50 to-white">
      <div className="flex flex-col items-center gap-3">
        <div className="w-10 h-10 border-4 border-amber-400 border-t-transparent rounded-full animate-spin" />
        <p className="text-amber-700 text-sm">Loading...</p>
      </div>
    </div>
  )
}

export default App
