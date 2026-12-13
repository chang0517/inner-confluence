import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, fmtDate, pagePath } from '../api';

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const space = params.get('space') ?? '';
  const labels = params.get('labels') ?? '';
  const type = params.get('type') ?? 'all';
  const [res, setRes] = useState<any>(null);
  const [spaces, setSpaces] = useState<any[]>([]);
  useEffect(() => {
    api.get('/api/spaces').then(setSpaces);
  }, []);
  useEffect(() => {
    const qs = new URLSearchParams({ q: q === '*' ? '' : q, type });
    if (space) qs.set('space', space);
    if (labels) qs.set('labels', labels);
    if (!q && !labels) return setRes(null);
    // 레이블만으로 검색: 해당 레이블 페이지 나열
    if ((q === '*' || !q) && labels) {
      qs.set('q', ' ');
    }
    api.get(`/api/search?${qs}`).then(setRes);
  }, [q, space, labels, type]);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n);
  };
  return (
    <main className="content wide">
      <h1>검색</h1>
      <div className="filters">
        <input defaultValue={q} placeholder="검색어" onKeyDown={(e) => e.key === 'Enter' && set('q', (e.target as HTMLInputElement).value)} />
        <select value={space} onChange={(e) => set('space', e.target.value)}>
          <option value="">모든 공간</option>
          {spaces.map((s) => (
            <option key={s.key} value={s.key}>{s.name}</option>
          ))}
        </select>
        <select value={type} onChange={(e) => set('type', e.target.value)}>
          <option value="all">전체</option>
          <option value="page">페이지</option>
          <option value="attachment">첨부파일</option>
        </select>
        <input defaultValue={labels} placeholder="레이블 (쉼표)" onKeyDown={(e) => e.key === 'Enter' && set('labels', (e.target as HTMLInputElement).value)} />
      </div>
      {res && <p className="muted">{res.total}건</p>}
      <ul className="results">
        {res?.results.map((r: any) => (
          <li key={r.type + r.id}>
            {r.type === 'page' ? (
              <Link to={pagePath(r.space_key, r.id)} className="result-title">📄 {r.title}</Link>
            ) : (
              <a href={`/api/attachments/${r.id}/download`} className="result-title">📎 {r.title}</a>
            )}
            <div className="muted small">
              {r.space_name} · {fmtDate(r.updated_at)}
            </div>
            {r.snippet && <div className="snippet">{r.snippet}</div>}
          </li>
        ))}
      </ul>
    </main>
  );
}
