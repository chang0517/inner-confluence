import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, pagePath } from '../api';
import { SpaceSidebar } from '../components/PageTree';
import { Comments } from '../components/Comments';
import { Attachments } from '../components/Attachments';
import { Restrictions } from '../components/Restrictions';

export function PageViewPage() {
  const { key, id } = useParams();
  const [page, setPage] = useState<any>(null);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<'' | 'restrictions' | 'move'>('');
  const nav = useNavigate();

  const load = useCallback(() => {
    setError('');
    api
      .get(`/api/pages/${id}?render=true`)
      .then((p) => {
        setPage(p);
        document.title = `${p.title} - Inner Confluence`;
      })
      .catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  if (error) return <div className="empty">{error}</div>;
  if (!page) return <div className="loading">불러오는 중…</div>;

  const toggle = async (what: 'watch' | 'favorite') => {
    const value = what === 'watch' ? !page.watching : !page.favorite;
    await api.post(`/api/pages/${id}/${what}`, { [what]: value });
    setPage({ ...page, [what === 'watch' ? 'watching' : 'favorite']: value });
  };

  return (
    <div className="with-sidebar">
      <SpaceSidebar spaceKey={key!} ancestors={page.ancestors.map((a: any) => a.id)} />
      <main className="content">
        <div className="breadcrumbs">
          <Link to={`/spaces/${page.spaceKey}`}>{page.spaceKey}</Link>
          {page.ancestors.map((a: any) => (
            <span key={a.id}>
              {' / '}
              <Link to={pagePath(page.spaceKey, a.id)}>{a.title}</Link>
            </span>
          ))}
        </div>
        <div className="page-header">
          <h1>
            {page.restricted.view && <span title="보기 제한" className="lock">🔒</span>}
            {page.title}
          </h1>
          <div className="actions">
            {page.permissions.canEdit && <Link className="btn primary" to={`${pagePath(page.spaceKey, page.id)}/edit`}>편집</Link>}
            <button className="btn ghost" onClick={() => toggle('favorite')}>{page.favorite ? '★ 즐겨찾기됨' : '☆ 즐겨찾기'}</button>
            <button className="btn ghost" onClick={() => toggle('watch')}>{page.watching ? '👁 감시 중' : '👁 감시'}</button>
            <Link className="btn ghost" to={`${pagePath(page.spaceKey, page.id)}/history`}>기록</Link>
            {page.permissions.canEdit && (
              <>
                <button className="btn ghost" onClick={() => setPanel(panel === 'restrictions' ? '' : 'restrictions')}>제한</button>
                <button className="btn ghost" onClick={() => setPanel(panel === 'move' ? '' : 'move')}>이동/복사</button>
                <Link className="btn ghost" to={`/spaces/${page.spaceKey}/new?parentId=${page.id}`}>+ 하위 페이지</Link>
                <button
                  className="btn danger ghost"
                  onClick={async () => {
                    if (!confirm('이 페이지를 휴지통으로 이동할까요? 하위 페이지는 상위로 올라갑니다.')) return;
                    await api.del(`/api/pages/${page.id}`);
                    nav(`/spaces/${page.spaceKey}`);
                  }}
                >
                  삭제
                </button>
              </>
            )}
          </div>
        </div>
        <div className="meta muted small">
          v{page.version} · {page.updatedByName ?? '알 수 없음'} 님이 {fmtDate(page.updatedAt)}에 수정 · 작성 {page.createdByName ?? '-'} ({fmtDate(page.createdAt)})
        </div>
        {panel === 'restrictions' && <Restrictions pageId={page.id} onClose={() => { setPanel(''); load(); }} />}
        {panel === 'move' && <MovePanel page={page} onDone={(np) => { setPanel(''); np ? nav(pagePath(np.spaceKey, np.id)) : load(); }} />}
        {page.unknownMacros?.length > 0 && (
          <div className="notice">지원하지 않는 매크로가 포함되어 있습니다: {page.unknownMacros.join(', ')}</div>
        )}
        <article className="page-body" dangerouslySetInnerHTML={{ __html: page.rendered }} />
        <div className="labels">
          {page.labels.map((l: string) => (
            <Link key={l} to={`/search?q=${encodeURIComponent('*')}&labels=${encodeURIComponent(l)}`} className="label">{l}</Link>
          ))}
          {page.permissions.canEdit && <LabelEditor pageId={page.id} labels={page.labels} onSaved={load} />}
        </div>
        <Attachments pageId={page.id} canEdit={page.permissions.canEdit} />
        <Backlinks pageId={page.id} />
        <Comments pageId={page.id} canComment={page.permissions.canComment} />
      </main>
    </div>
  );
}

function LabelEditor({ pageId, labels, onSaved }: { pageId: string; labels: string[]; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(labels.join(', '));
  if (!editing) return <button className="link small" onClick={() => setEditing(true)}>레이블 편집</button>;
  return (
    <form
      className="inline-form"
      onSubmit={async (e) => {
        e.preventDefault();
        await api.put(`/api/pages/${pageId}/labels`, { labels: value.split(',').map((s) => s.trim()).filter(Boolean) });
        setEditing(false);
        onSaved();
      }}
    >
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="쉼표로 구분" />
      <button className="btn small">저장</button>
    </form>
  );
}

function Backlinks({ pageId }: { pageId: string }) {
  const [links, setLinks] = useState<any[]>([]);
  useEffect(() => {
    api.get(`/api/pages/${pageId}/backlinks`).then(setLinks).catch(() => {});
  }, [pageId]);
  if (!links.length) return null;
  return (
    <section className="section">
      <h3>이 페이지를 참조하는 페이지</h3>
      <ul className="list">
        {links.map((l) => (
          <li key={l.id}><Link to={pagePath(l.space_key, l.id)}>{l.title}</Link></li>
        ))}
      </ul>
    </section>
  );
}

function MovePanel({ page, onDone }: { page: any; onDone: (newPage?: any) => void }) {
  const [parentTitle, setParentTitle] = useState('');
  const [copyTitle, setCopyTitle] = useState(`${page.title} 사본`);
  const [error, setError] = useState('');
  return (
    <div className="card form">
      <h3>이동</h3>
      <label>
        새 상위 페이지 제목 (비우면 최상위)
        <input value={parentTitle} onChange={(e) => setParentTitle(e.target.value)} />
      </label>
      <button
        className="btn"
        onClick={async () => {
          try {
            let parentId: string | null = null;
            if (parentTitle.trim()) parentId = (await api.get(`/api/spaces/${page.spaceKey}/pages/by-title?title=${encodeURIComponent(parentTitle.trim())}`)).id;
            await api.post(`/api/pages/${page.id}/move`, { parentId });
            onDone();
          } catch (e: any) {
            setError(e.message);
          }
        }}
      >
        이동
      </button>
      <h3>복사</h3>
      <label>
        새 제목
        <input value={copyTitle} onChange={(e) => setCopyTitle(e.target.value)} />
      </label>
      <button
        className="btn"
        onClick={async () => {
          try {
            onDone(await api.post(`/api/pages/${page.id}/copy`, { title: copyTitle }));
          } catch (e: any) {
            setError(e.message);
          }
        }}
      >
        복사
      </button>
      {error && <div className="error">{error}</div>}
    </div>
  );
}
