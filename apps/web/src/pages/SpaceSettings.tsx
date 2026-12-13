import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmtDate } from '../api';

const ROLES = { viewer: '보기', commenter: '댓글', editor: '편집', admin: '관리' } as const;

export function SpaceSettingsPage() {
  const { key } = useParams();
  const [space, setSpace] = useState<any>(null);
  const [perms, setPerms] = useState<any[]>([]);
  const [trash, setTrash] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => {
    api.get(`/api/spaces/${key}`).then(setSpace);
    api.get(`/api/spaces/${key}/permissions`).then(setPerms);
    api.get(`/api/spaces/${key}/trash`).then(setTrash).catch(() => {});
  };
  useEffect(load, [key]);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    const t = setTimeout(async () => {
      const [users, groups] = await Promise.all([api.get(`/api/users?q=${encodeURIComponent(q)}`), api.get('/api/groups')]);
      setFound([
        ...users.map((u: any) => ({ principal_type: 'user', principal_id: u.id, principal_name: u.display_name, role: 'viewer' })),
        ...groups.filter((g: any) => g.name.includes(q)).map((g: any) => ({ principal_type: 'group', principal_id: g.id, principal_name: g.name, role: 'viewer' })),
      ]);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  if (!space) return <div className="loading">불러오는 중…</div>;
  const hasSpecial = (t: string) => perms.some((p) => p.principal_type === t);
  return (
    <main className="content wide">
      <div className="breadcrumbs"><Link to={`/spaces/${key}`}>← {space.name}</Link></div>
      <h1>공간 설정</h1>
      <section className="card form">
        <h2>기본 정보</h2>
        <label>이름<input defaultValue={space.name} onBlur={(e) => api.patch(`/api/spaces/${key}`, { name: e.target.value })} /></label>
        <label>설명<textarea defaultValue={space.description} onBlur={(e) => api.patch(`/api/spaces/${key}`, { description: e.target.value })} /></label>
        <label>
          <input type="checkbox" defaultChecked={space.archived} onChange={(e) => api.patch(`/api/spaces/${key}`, { archived: e.target.checked })} /> 보관 (검색/목록에서 숨김)
        </label>
      </section>
      <section className="card">
        <h2>권한</h2>
        <table className="table">
          <thead><tr><th>대상</th><th>역할</th><th /></tr></thead>
          <tbody>
            {perms.map((p, i) => (
              <tr key={i}>
                <td>{p.principal_type === 'group' ? '👥 ' : ''}{p.principal_name}</td>
                <td>
                  <select value={p.role} onChange={(e) => setPerms(perms.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>
                    {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </td>
                <td><button className="link small danger" onClick={() => setPerms(perms.filter((_, j) => j !== i))}>제거</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          {!hasSpecial('all_users') && <button className="btn small ghost" onClick={() => setPerms([...perms, { principal_type: 'all_users', principal_id: null, principal_name: '로그인한 모든 사용자', role: 'viewer' }])}>+ 로그인 사용자 전체</button>}
          {!hasSpecial('anonymous') && <button className="btn small ghost" onClick={() => setPerms([...perms, { principal_type: 'anonymous', principal_id: null, principal_name: '익명', role: 'viewer' }])}>+ 익명 공개</button>}
        </div>
        <input placeholder="사용자/그룹 추가" value={q} onChange={(e) => setQ(e.target.value)} />
        {found.map((f) => (
          <div key={f.principal_type + f.principal_id} className="search-hit">
            {f.principal_name} <button className="link small" onClick={() => { setPerms([...perms, f]); setQ(''); }}>추가</button>
          </div>
        ))}
        <div className="row">
          <button
            className="btn primary"
            onClick={async () => {
              await api.put(`/api/spaces/${key}/permissions`, {
                permissions: perms.map((p) => ({ principalType: p.principal_type, principalId: p.principal_id, role: p.role })),
              });
              setMsg('저장되었습니다.');
              load();
            }}
          >
            권한 저장
          </button>
          <span className="muted">{msg}</span>
        </div>
      </section>
      <section className="card">
        <h2>휴지통</h2>
        {!trash.length && <div className="muted">비어 있습니다.</div>}
        <ul className="list">
          {trash.map((t) => (
            <li key={t.id}>
              {t.title} <span className="muted small">{fmtDate(t.trashed_at)} · {t.trashed_by}</span>{' '}
              <button className="link small" onClick={async () => { await api.post(`/api/pages/${t.id}/restore`); load(); }}>복원</button>{' '}
              <button className="link small danger" onClick={async () => { if (confirm('영구 삭제하면 모든 버전과 첨부가 삭제됩니다. 계속할까요?')) { await api.del(`/api/pages/${t.id}/purge`); load(); } }}>
                영구 삭제
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
