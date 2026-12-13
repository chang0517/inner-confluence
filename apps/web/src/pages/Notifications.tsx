import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api';
import { useSession } from '../App';

export function NotificationsPage() {
  const [items, setItems] = useState<any[]>([]);
  const { refresh } = useSession();
  useEffect(() => {
    api.get('/api/notifications').then(setItems);
  }, []);
  return (
    <main className="content wide">
      <div className="page-header">
        <h1>알림</h1>
        <button className="btn ghost" onClick={async () => { await api.post('/api/notifications/read', {}); await refresh(); setItems(items.map((i) => ({ ...i, read_at: new Date() }))); }}>
          모두 읽음
        </button>
      </div>
      <ul className="results">
        {items.map((n) => (
          <li key={n.id} className={n.read_at ? 'muted' : ''}>
            <a href={n.link ? new URL(n.link, location.origin).pathname : '#'}>{n.title}</a>
            {n.body && <div className="small">{n.body}</div>}
            <div className="muted small">{fmtDate(n.created_at)}</div>
          </li>
        ))}
        {!items.length && <li className="muted">알림이 없습니다.</li>}
      </ul>
    </main>
  );
}
