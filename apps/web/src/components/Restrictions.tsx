import { useEffect, useState } from 'react';
import { api } from '../api';

interface Entry {
  principalType: 'user' | 'group';
  principalId: string;
  name: string;
}

export function Restrictions({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const [view, setView] = useState<Entry[]>([]);
  const [edit, setEdit] = useState<Entry[]>([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Entry[]>([]);
  useEffect(() => {
    api.get(`/api/pages/${pageId}/restrictions`).then((rows: any[]) => {
      const map = (r: any): Entry => ({ principalType: r.principal_type, principalId: r.principal_id, name: r.principal_name });
      setView(rows.filter((r) => r.kind === 'view').map(map));
      setEdit(rows.filter((r) => r.kind === 'edit').map(map));
    });
  }, [pageId]);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    const t = setTimeout(async () => {
      const [users, groups] = await Promise.all([api.get(`/api/users?q=${encodeURIComponent(q)}`), api.get('/api/groups')]);
      setFound([
        ...users.map((u: any) => ({ principalType: 'user' as const, principalId: u.id, name: `${u.display_name} (${u.email})` })),
        ...groups.filter((g: any) => g.name.includes(q)).map((g: any) => ({ principalType: 'group' as const, principalId: g.id, name: `👥 ${g.name}` })),
      ]);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const list = (title: string, items: Entry[], set: (e: Entry[]) => void) => (
    <div>
      <h4>{title}</h4>
      {items.length === 0 && <div className="muted small">제한 없음 (공간 권한을 따름)</div>}
      {items.map((e) => (
        <div key={e.principalType + e.principalId} className="chip">
          {e.name} <button className="link" onClick={() => set(items.filter((x) => x !== e))}>✕</button>
        </div>
      ))}
    </div>
  );
  return (
    <div className="card form">
      <h3>페이지 제한</h3>
      <p className="muted small">보기 제한은 하위 페이지에도 상속됩니다. 제한을 설정하면 본인은 자동으로 포함됩니다.</p>
      {list('볼 수 있는 사람', view, setView)}
      {list('편집할 수 있는 사람', edit, setEdit)}
      <input placeholder="사용자/그룹 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      {found.map((f) => (
        <div key={f.principalType + f.principalId} className="search-hit">
          {f.name}{' '}
          <button className="link small" onClick={() => setView([...view, f])}>보기에 추가</button>{' '}
          <button className="link small" onClick={() => setEdit([...edit, f])}>편집에 추가</button>
        </div>
      ))}
      <div className="row">
        <button
          className="btn primary"
          onClick={async () => {
            const strip = (l: Entry[]) => l.map(({ principalType, principalId }) => ({ principalType, principalId }));
            await api.put(`/api/pages/${pageId}/restrictions`, { view: strip(view), edit: strip(edit) });
            onClose();
          }}
        >
          저장
        </button>
        <button className="btn ghost" onClick={onClose}>취소</button>
      </div>
    </div>
  );
}
