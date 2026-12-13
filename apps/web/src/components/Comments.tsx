import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api';
import { useSession } from '../App';

interface C {
  id: string;
  parent_id: string | null;
  body: string;
  author_id: string;
  author_name: string;
  created_at: string;
  deleted: boolean;
  resolved: boolean;
  inline_text: string | null;
}

const toHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`)
    .join('');

export function Comments({ pageId, canComment }: { pageId: string; canComment: boolean }) {
  const [items, setItems] = useState<C[]>([]);
  const load = () => api.get<C[]>(`/api/pages/${pageId}/comments`).then(setItems);
  useEffect(() => {
    void load();
  }, [pageId]);
  const roots = items.filter((c) => !c.parent_id);
  return (
    <section className="section comments">
      <h3>댓글 {items.filter((c) => !c.deleted).length}</h3>
      {roots.map((c) => (
        <Thread key={c.id} c={c} all={items} pageId={pageId} canComment={canComment} reload={load} />
      ))}
      {canComment && <Composer pageId={pageId} onDone={load} />}
    </section>
  );
}

function Thread({ c, all, pageId, canComment, reload }: { c: C; all: C[]; pageId: string; canComment: boolean; reload: () => void }) {
  const { me } = useSession();
  const [replying, setReplying] = useState(false);
  const kids = all.filter((x) => x.parent_id === c.id);
  return (
    <div className={`comment${c.resolved ? ' resolved' : ''}`}>
      <div className="comment-head">
        <strong>{c.author_name ?? '알 수 없음'}</strong> <span className="muted small">{fmtDate(c.created_at)}</span>
        {c.inline_text && <span className="inline-quote">“{c.inline_text}”</span>}
      </div>
      {c.deleted ? <div className="muted">삭제된 댓글입니다.</div> : <div className="comment-body" dangerouslySetInnerHTML={{ __html: c.body }} />}
      {!c.deleted && (
        <div className="comment-actions">
          {canComment && <button className="link small" onClick={() => setReplying(!replying)}>답글</button>}
          {canComment && !c.parent_id && (
            <button className="link small" onClick={async () => { await api.post(`/api/comments/${c.id}/resolve`, { resolved: !c.resolved }); reload(); }}>
              {c.resolved ? '다시 열기' : '해결'}
            </button>
          )}
          {(me?.id === c.author_id || me?.isAdmin) && (
            <button className="link small danger" onClick={async () => { if (confirm('댓글을 삭제할까요?')) { await api.del(`/api/comments/${c.id}`); reload(); } }}>삭제</button>
          )}
        </div>
      )}
      <div className="replies">
        {kids.map((k) => (
          <Thread key={k.id} c={k} all={all} pageId={pageId} canComment={canComment} reload={reload} />
        ))}
        {replying && <Composer pageId={pageId} parentId={c.id} onDone={() => { setReplying(false); reload(); }} />}
      </div>
    </div>
  );
}

function Composer({ pageId, parentId, onDone }: { pageId: string; parentId?: string; onDone: () => void }) {
  const [text, setText] = useState('');
  return (
    <form
      className="composer"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        await api.post(`/api/pages/${pageId}/comments`, { body: toHtml(text.trim()), parentId });
        setText('');
        onDone();
      }}
    >
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={parentId ? '답글 작성…' : '댓글 작성…'} />
      <button className="btn small primary">등록</button>
    </form>
  );
}
