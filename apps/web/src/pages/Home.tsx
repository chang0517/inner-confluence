import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtDate, pagePath } from '../api';

export function HomePage() {
  const [spaces, setSpaces] = useState<any[]>([]);
  const [recent, setRecent] = useState<any[]>([]);
  const [favs, setFavs] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ key: '', name: '', description: '', defaultAccess: 'all_users' });
  const [error, setError] = useState('');
  const nav = useNavigate();
  useEffect(() => {
    api.get('/api/spaces').then(setSpaces);
    api.get('/api/me/recent').then(setRecent);
    api.get('/api/me/favorites').then(setFavs);
  }, []);
  return (
    <main className="content wide">
      <div className="page-header">
        <h1>공간</h1>
        <button className="btn primary" onClick={() => setCreating(!creating)}>+ 공간 만들기</button>
      </div>
      {creating && (
        <form
          className="card form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const s = await api.post('/api/spaces', form);
              nav(`/spaces/${s.key}`);
            } catch (err: any) {
              setError(err.message);
            }
          }}
        >
          <label>공간 키 (영문/숫자)<input value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toUpperCase() })} required /></label>
          <label>이름<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
          <label>설명<textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label>
            기본 권한
            <select value={form.defaultAccess} onChange={(e) => setForm({ ...form, defaultAccess: e.target.value })}>
              <option value="all_users">사내 전체 편집 가능</option>
              <option value="private">비공개 (나만)</option>
            </select>
          </label>
          {error && <div className="error">{error}</div>}
          <button className="btn primary">만들기</button>
        </form>
      )}
      <div className="grid">
        {spaces.map((s) => (
          <Link key={s.id} to={`/spaces/${s.key}`} className="card space-card">
            <div className="space-key">{s.key}</div>
            <div className="space-title">{s.name}</div>
            <div className="muted">{s.description}</div>
            <div className="muted small">페이지 {s.page_count}개{s.archived ? ' · 보관됨' : ''}</div>
          </Link>
        ))}
        {!spaces.length && <div className="empty">접근 가능한 공간이 없습니다.</div>}
      </div>
      <div className="two-col">
        <section>
          <h2>즐겨찾기</h2>
          <ul className="list">
            {favs.map((p) => (
              <li key={p.id}><Link to={pagePath(p.space_key, p.id)}>{p.title}</Link> <span className="muted small">{p.space_key}</span></li>
            ))}
            {!favs.length && <li className="muted">즐겨찾기한 페이지가 없습니다.</li>}
          </ul>
        </section>
        <section>
          <h2>최근 작업</h2>
          <ul className="list">
            {recent.map((p) => (
              <li key={p.id}><Link to={pagePath(p.space_key, p.id)}>{p.title}</Link> <span className="muted small">{fmtDate(p.created_at)}</span></li>
            ))}
            {!recent.length && <li className="muted">최근 작업이 없습니다.</li>}
          </ul>
        </section>
      </div>
    </main>
  );
}
