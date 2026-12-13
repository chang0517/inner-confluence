import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmtDate, pagePath } from '../api';

export function HistoryPage() {
  const { key, id } = useParams();
  const [versions, setVersions] = useState<any[]>([]);
  const [page, setPage] = useState<any>(null);
  const [sel, setSel] = useState<number[]>([]);
  const [diff, setDiff] = useState<any>(null);
  const [view, setView] = useState<'text' | 'source'>('text');
  const [preview, setPreview] = useState<any>(null);
  const load = () => {
    api.get(`/api/pages/${id}/versions`).then((v) => {
      setVersions(v);
      if (v.length >= 2) setSel([v[1].version, v[0].version]);
    });
    api.get(`/api/pages/${id}`).then(setPage);
  };
  useEffect(load, [id]);
  useEffect(() => {
    if (sel.length !== 2) return setDiff(null);
    const [a, b] = [...sel].sort((x, y) => x - y);
    api.get(`/api/pages/${id}/diff?from=${a}&to=${b}`).then(setDiff);
  }, [sel, id]);

  const toggle = (v: number) => setSel((s) => (s.includes(v) ? s.filter((x) => x !== v) : [...s, v].slice(-2)));

  return (
    <main className="content wide">
      <div className="breadcrumbs">
        <Link to={pagePath(key!, id!)}>← {page?.title}</Link>
      </div>
      <h1>페이지 기록</h1>
      <p className="muted small">두 버전을 선택하면 비교합니다. 복원하면 과거 내용으로 새 버전이 만들어지며 이력은 삭제되지 않습니다.</p>
      <table className="table">
        <thead>
          <tr><th>비교</th><th>버전</th><th>제목</th><th>작성자</th><th>일시</th><th>설명</th><th /></tr>
        </thead>
        <tbody>
          {versions.map((v, i) => (
            <tr key={v.version} className={sel.includes(v.version) ? 'selected' : ''}>
              <td><input type="checkbox" checked={sel.includes(v.version)} onChange={() => toggle(v.version)} /></td>
              <td>
                v{v.version}
                {i === 0 && <span className="tag">현재</span>}
                {v.minor_edit && <span className="tag muted">사소</span>}
              </td>
              <td>{v.title}</td>
              <td>{v.author_name ?? '-'}</td>
              <td>{fmtDate(v.created_at)}</td>
              <td>
                {v.message}
                {v.restored_from && <span className="muted small"> (v{v.restored_from}에서 복원)</span>}
              </td>
              <td>
                <button className="link small" onClick={async () => setPreview(await api.get(`/api/pages/${id}/versions/${v.version}?render=true`))}>보기</button>
                {i > 0 && page?.permissions?.canEdit && (
                  <button
                    className="link small"
                    onClick={async () => {
                      if (!confirm(`v${v.version} 내용으로 복원할까요?`)) return;
                      await api.post(`/api/pages/${id}/versions/${v.version}/restore`);
                      load();
                    }}
                  >
                    복원
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {preview && (
        <section className="card">
          <div className="page-header">
            <h2>v{preview.version}: {preview.title}</h2>
            <button className="btn small ghost" onClick={() => setPreview(null)}>닫기</button>
          </div>
          <article className="page-body" dangerouslySetInnerHTML={{ __html: preview.rendered }} />
        </section>
      )}
      {diff && (
        <section className="card diff">
          <div className="page-header">
            <h2>
              v{diff.from} → v{diff.to} 비교
            </h2>
            <div>
              <span className="muted small">
                +{diff.stats.addedWords}단어 / -{diff.stats.removedWords}단어 · 블록 +{diff.stats.addedLines}/-{diff.stats.removedLines}
              </span>{' '}
              <button className={`btn small ${view === 'text' ? 'primary' : 'ghost'}`} onClick={() => setView('text')}>텍스트</button>
              <button className={`btn small ${view === 'source' ? 'primary' : 'ghost'}`} onClick={() => setView('source')}>소스</button>
            </div>
          </div>
          {diff.titleChanged && (
            <p>
              제목: <del>{diff.fromTitle}</del> → <ins>{diff.toTitle}</ins>
            </p>
          )}
          {view === 'text' ? (
            <div className="diff-text">
              {diff.text.map((w: any, i: number) =>
                w.type === 'added' ? <ins key={i}>{w.value}</ins> : w.type === 'removed' ? <del key={i}>{w.value}</del> : <span key={i}>{w.value}</span>,
              )}
            </div>
          ) : (
            <pre className="diff-source">
              {diff.source.flatMap((c: any, i: number) =>
                c.lines.map((l: string, j: number) => (
                  <div key={`${i}-${j}`} className={`dl ${c.type}`}>
                    {c.type === 'added' ? '+ ' : c.type === 'removed' ? '- ' : '  '}
                    {l}
                  </div>
                )),
              )}
            </pre>
          )}
        </section>
      )}
    </main>
  );
}
