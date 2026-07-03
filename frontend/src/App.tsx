import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Layout from './components/Layout'
import Dashboard from './pages/Dashboard'
import Activities from './pages/Activities'
import RunDebrief from './pages/RunDebrief'
import TrainingPlan from './pages/TrainingPlan'
import CoachChat from './pages/CoachChat'
import Settings from './pages/Settings'
import Profile from './pages/Profile'
import ActivityDetail from './pages/ActivityDetail'
import Login from './pages/Login'
import Register from './pages/Register'
import { CoachProvider } from './context/coach'
import { AuthProvider, useAuth } from './context/auth'

function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const { token } = useAuth()
  if (!token) return <Navigate to="/login" replace />
  return <Layout>{children}</Layout>
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/" element={<ProtectedLayout><Dashboard /></ProtectedLayout>} />
      <Route path="/activities" element={<ProtectedLayout><Activities /></ProtectedLayout>} />
      <Route path="/activities/:id" element={<ProtectedLayout><ActivityDetail /></ProtectedLayout>} />
      <Route path="/debrief/:id" element={<ProtectedLayout><RunDebrief /></ProtectedLayout>} />
      <Route path="/plan" element={<ProtectedLayout><TrainingPlan /></ProtectedLayout>} />
      <Route path="/chat" element={<ProtectedLayout><CoachChat /></ProtectedLayout>} />
      <Route path="/profile" element={<ProtectedLayout><Profile /></ProtectedLayout>} />
      <Route path="/settings" element={<ProtectedLayout><Settings /></ProtectedLayout>} />
    </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <CoachProvider>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <AppRoutes />
        </BrowserRouter>
      </CoachProvider>
    </AuthProvider>
  )
}
