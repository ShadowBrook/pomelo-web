import { lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router'
import { useAuthStore } from '@/stores/useAuthStore'

const LoginPage = lazy(() => import('@/pages/Login'))
const ChatPage = lazy(() => import('@/pages/Chat'))
const AdminPage = lazy(() => import('@/pages/Admin'))

function ProtectedRoute({ children }: { children: ReactNode }) {
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  if (!isLoggedIn) {
    return <Navigate to="/login" replace />
  }
  return <>{children}</>
}

function AdminRoute({ children }: { children: ReactNode }) {
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const isAdmin = useAuthStore((s) => Boolean(s.user?.isAdmin))
  if (!isLoggedIn) {
    return <Navigate to="/login" replace />
  }
  if (!isAdmin) {
    return <Navigate to="/chat" replace />
  }
  return <>{children}</>
}

function App() {
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)

  return (
    <BrowserRouter>
      <Suspense fallback={<div className="flex items-center justify-center h-dvh">Loading...</div>}>
        <Routes>
          <Route path="/" element={<Navigate to={isLoggedIn ? '/chat' : '/login'} replace />} />
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/chat"
            element={
              <ProtectedRoute>
                <ChatPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <AdminPage />
              </AdminRoute>
            }
          />
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}

export default App
