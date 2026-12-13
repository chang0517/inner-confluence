import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api';

export function AdminPage() {
  const [tab, setTab] = useState<'stats' | 'users' | 'groups' | 'plugins' | 'audit'>('stats');
  return (
    <main className="content wide">
      <h1>시스템 관리</h1>
      <div className="tabs">
        {(
          [
            ['stats', '현황'],
            ['users', '사용자'],
            ['groups', '그룹'],
            ['plugins', '플러그인'],
            ['audit', '감사 로그'],
          ] as const
        ).map(([k, v]) => (
          <button key={k} className={`tab${tab === k ? ' on' : ''}`} onClick={() => setTab(k)}>{v}</button>
        ))}
      </div>
      {tab === 'stats' && <Stats />}
      {tab === 'users' && <Users />}
      {tab === 'groups' && <Groups />}
      {tab === 'plugins' && <Plugins />}
      {tab === 'audit' && <Audit />}
    </main>
  );
}

function Stats() {
  const [s, setS] = useState<any>(null);
  useEffect(() => {
    api.get('/api/admin/stats').then(setS);
  }, []);
  if (!s) return null;
  return (
    <div className="grid stats">
      {[
        ['사용자', s.users],
        ['공간', s.spaces],
        ['페이지', s.pages],
        ['버전', s.versions],
        ['첨부', s.attachments],
        ['첨부 용량', `${(Number(s.attachment_bytes) / 1048576).toFixed(1)} MB`],
        ['댓글', s.comments],
      ].map(([k, v]) => (
        <div key={k} className="card stat"><div className="muted small">{k}</div><div className="stat-value">{v}</div></div>
      ))}
    </div>
  );
}

function Users() {
  const [users, setUsers] = useState<any[]>([]);
  const [form, setForm] = useState({ email: '', displayName: '', password: '', isAdmin: false });
  const [err, setErr] = useState('');
  const load = () => api.get('/api/users?limit=100').then(setUsers);
  useEffect(() => {
    void load();
  }, []);
  return (
    <section>
      <form
        className="card form inline"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.post('/api/admin/users', { ...form, password: form.password || undefined });
            setForm({ email: '', displayName: '', password: '', isAdmin: false });
            setErr('');
            load();
          } catch (e: any) {
            setErr(e.message);
          }
        }}
      >
        <input placeholder="이메일" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <input placeholder="이름" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required />
        <input placeholder="초기 비밀번호(8자+)" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <label className="small"><input type="checkbox" checked={form.isAdmin} onChange={(e) => setForm({ ...form, isAdmin: e.target.checked })} /> 관리자</label>
        <button className="btn primary">사용자 추가</button>
        {err && <span className="error">{err}</span>}
      </form>
      <table className="table">
        <thead><tr><th>이름</th><th>이메일</th><th>관리자</th><th>상태</th></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.display_name}</td>
              <td>{u.email}</td>
              <td><input type="checkbox" checked={u.is_admin} onChange={async (e) => { await api.patch(`/api/admin/users/${u.id}`, { isAdmin: e.target.checked }); load(); }} /></td>
              <td>
                <button className="link small" onClick={async () => { await api.patch(`/api/admin/users/${u.id}`, { isActive: !u.is_active }); load(); }}>
                  {u.is_active ? '활성 (비활성화)' : '비활성 (활성화)'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Groups() {
  const [groups, setGroups] = useState<any[]>([]);
  const [name, setName] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [members, setMembers] = useState<any[]>([]);
  const [email, setEmail] = useState('');
  const load = () => api.get('/api/groups').then(setGroups);
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (open) api.get(`/api/groups/${open}/members`).then(setMembers);
  }, [open]);
  return (
    <section>
      <form className="card form inline" onSubmit={async (e) => { e.preventDefault(); await api.post('/api/admin/groups', { name }); setName(''); load(); }}>
        <input placeholder="그룹 이름" value={name} onChange={(e) => setName(e.target.value)} required />
        <button className="btn primary">그룹 추가</button>
      </form>
      <ul className="list">
        {groups.map((g) => (
          <li key={g.id}>
            <button className="link" onClick={() => setOpen(open === g.id ? null : g.id)}>👥 {g.name}</button> <span className="muted small">{g.members}명</span>
            {open === g.id && (
              <div className="card">
                {members.map((m) => (
                  <div key={m.id}>
                    {m.display_name} ({m.email}){' '}
                    <button className="link small danger" onClick={async () => { await api.put(`/api/admin/groups/${g.id}/members`, { remove: [m.id] }); setMembers(members.filter((x) => x.id !== m.id)); load(); }}>제거</button>
                  </div>
                ))}
                <form
                  className="inline-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const [u] = await api.get(`/api/users?q=${encodeURIComponent(email)}`);
                    if (!u) return alert('사용자를 찾을 수 없습니다.');
                    await api.put(`/api/admin/groups/${g.id}/members`, { add: [u.id] });
                    setEmail('');
                    setMembers(await api.get(`/api/groups/${g.id}/members`));
                    load();
                  }}
                >
                  <input placeholder="이메일/이름으로 추가" value={email} onChange={(e) => setEmail(e.target.value)} />
                  <button className="btn small">추가</button>
                </form>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Plugins() {
  const [plugins, setPlugins] = useState<any[]>([]);
  const load = () => api.get('/api/admin/plugins').then(setPlugins);
  useEffect(() => {
    void load();
  }, []);
  return (
    <section>
      {plugins.map((p) => (
        <div key={p.id} className="card plugin">
          <div className="page-header">
            <div>
              <strong>{p.name}</strong> <span className="muted small">{p.id} v{p.version}{p.builtin ? ' · 기본 제공' : ''}</span>
              <div className="muted small">{p.description}</div>
            </div>
            <label>
              <input type="checkbox" checked={p.enabled} onChange={async (e) => { await api.put(`/api/admin/plugins/${p.id}`, { enabled: e.target.checked }); load(); }} /> 활성
            </label>
          </div>
          {p.macros.length > 0 && <div className="small">매크로: {p.macros.join(', ')}</div>}
          {p.events.length > 0 && <div className="small">이벤트: {p.events.join(', ')}</div>}
          {p.routes.length > 0 && <div className="small">API: {p.routes.join(', ')}</div>}
          <details>
            <summary className="small">설정 (JSON)</summary>
            <textarea
              defaultValue={JSON.stringify(p.config ?? {}, null, 2)}
              rows={4}
              onBlur={async (e) => {
                try {
                  await api.put(`/api/admin/plugins/${p.id}`, { config: JSON.parse(e.target.value) });
                } catch {
                  alert('JSON 형식 오류');
                }
              }}
            />
          </details>
        </div>
      ))}
    </section>
  );
}

function Audit() {
  const [rows, setRows] = useState<any[]>([]);
  const [action, setAction] = useState('');
  useEffect(() => {
    api.get(`/api/admin/audit${action ? `?action=${encodeURIComponent(action)}` : ''}`).then(setRows);
  }, [action]);
  return (
    <section>
      <input placeholder="action 접두어 필터 (예: page.)" value={action} onChange={(e) => setAction(e.target.value)} />
      <table className="table small">
        <thead><tr><th>시각</th><th>사용자</th><th>동작</th><th>대상</th><th>상세</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{fmtDate(r.created_at)}</td>
              <td>{r.actor_name ?? '-'}</td>
              <td>{r.action}</td>
              <td>{r.target_type}:{r.target_id?.slice(0, 8)}</td>
              <td><code>{JSON.stringify(r.details).slice(0, 120)}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
