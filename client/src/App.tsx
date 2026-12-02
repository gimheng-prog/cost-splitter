import type { ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { TripPage } from './pages/TripPage';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="center muted">Loading…</div>;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  return <>{children}</>;
}

function Header() {
  const { user, logout } = useAuth();
  async function handleLogout() {
    try {
      await logout();
    } catch {
      alert('Could not log out. Please try again.');
    }
  }
  return (
    <header className="app-header">
      <Link to="/" className="brand">
        TripSplit
      </Link>
      {user && (
        <div className="header-user">
          <span className="avatar" aria-hidden>
            {user.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="header-name">{user.name}</span>
          <button className="link-btn" onClick={handleLogout}>
            Log out
          </button>
        </div>
      )}
    </header>
  );
}

export function App() {
  return (
    <>
      <Header />
      <main className="container">
        <Routes>
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/register" element={<AuthPage mode="register" />} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <DashboardPage />
              </RequireAuth>
            }
          />
          <Route
            path="/trips/:id/*"
            element={
              <RequireAuth>
                <TripPage />
              </RequireAuth>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}
