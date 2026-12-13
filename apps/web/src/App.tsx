import { createContext, lazy, Suspense, useContext, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, type Me } from './api';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/Login';
import { HomePage } from './pages/Home';
import { SpacePage } from './pages/Space';
import { PageViewPage } from './pages/PageView';
import { HistoryPage } from './pages/History';
import { SearchPage } from './pages/Search';
import { SpaceSettingsPage } from './pages/SpaceSettings';
import { AdminPage } from './pages/Admin';
import { NotificationsPage } from './pages/Notifications';

// 편집기(TipTap)는 용량이 커서 편집 화면에서만 불러온다
const PageEditPage = lazy(() => import('./pages/PageEdit').then((m) => ({ default: m.PageEditPage })));
const Edit = () => (
  <Suspense fallback={<div className="loading">편집기 불러오는 중…</div>}>
    <PageEditPage />
  </Suspense>
);

interface Session {
  me: Me | null;
  unread: number;
  refresh(): Promise<void>;
}

const SessionContext = createContext<Session>({ me: null, unread: 0, refresh: async () => {} });
export const useSession = () => useContext(SessionContext);

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [unread, setUnread] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const refresh = async () => {
    const r = await api.get('/api/auth/me').catch(() => ({ user: null }));
    setMe(r.user);
    setUnread(r.unreadNotifications ?? 0);
    setLoaded(true);
  };
  useEffect(() => {
    void refresh();
  }, []);
  if (!loaded) return <div className="loading">불러오는 중…</div>;
  return (
    <SessionContext.Provider value={{ me, unread, refresh }}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={me ? <Layout /> : <Navigate to="/login" replace />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/spaces/:key" element={<SpacePage />} />
          <Route path="/spaces/:key/settings" element={<SpaceSettingsPage />} />
          <Route path="/spaces/:key/new" element={<Edit />} />
          <Route path="/spaces/:key/pages/:id" element={<PageViewPage />} />
          <Route path="/spaces/:key/pages/:id/edit" element={<Edit />} />
          <Route path="/spaces/:key/pages/:id/history" element={<HistoryPage />} />
          <Route path="*" element={<div className="empty">페이지를 찾을 수 없습니다.</div>} />
        </Route>
      </Routes>
    </SessionContext.Provider>
  );
}
