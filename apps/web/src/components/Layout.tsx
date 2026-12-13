import { useState } from 'react';
import { Link, Outlet, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useSession } from '../App';

export function Layout() {
  const { me, unread, refresh } = useSession();
  const [q, setQ] = useState('');
  const nav = useNavigate();
  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand">📘 Inner Confluence</Link>
        <nav>
          <Link to="/">공간</Link>
          {me?.isAdmin && <Link to="/admin">관리</Link>}
        </nav>
        <form
          className="search-box"
          onSubmit={(e) => {
            e.preventDefault();
            if (q.trim()) nav(`/search?q=${encodeURIComponent(q.trim())}`);
          }}
        >
          <input placeholder="검색 (페이지, 첨부파일)" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <div className="user">
          <Link to="/notifications" className="bell" title="알림">
            🔔{unread > 0 && <span className="badge">{unread}</span>}
          </Link>
          <span>{me?.displayName}</span>
          <button
            className="link"
            onClick={async () => {
              await api.post('/api/auth/logout');
              await refresh();
              nav('/login');
            }}
          >
            로그아웃
          </button>
        </div>
      </header>
      <Outlet />
    </div>
  );
}
