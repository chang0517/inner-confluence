import { useEffect, useRef, useState } from 'react';
import { api, fmtDate } from '../api';

const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`);

export function Attachments({ pageId, canEdit }: { pageId: string; canEdit: boolean }) {
  const [items, setItems] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = () => api.get(`/api/pages/${pageId}/attachments`).then(setItems);
  useEffect(() => {
    void load();
  }, [pageId]);
  if (!items.length && !canEdit) return null;
  return (
    <section className="section">
      <h3>첨부파일 {items.length}</h3>
      {items.length > 0 && (
        <table className="table">
          <thead>
            <tr><th>이름</th><th>크기</th><th>버전</th><th>수정</th><th /></tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id}>
                <td><a href={`/api/attachments/${a.id}/download`} target="_blank" rel="noreferrer">{a.file_name}</a></td>
                <td>{size(Number(a.size))}</td>
                <td>v{a.version}</td>
                <td>{fmtDate(a.updated_at)}</td>
                <td>
                  {canEdit && (
                    <button className="link small danger" onClick={async () => { if (confirm(`${a.file_name} 을(를) 삭제할까요?`)) { await api.del(`/api/attachments/${a.id}`); load(); } }}>
                      삭제
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canEdit && (
        <div>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={async (e) => {
              const files = e.target.files;
              if (!files?.length) return;
              const fd = new FormData();
              for (const f of Array.from(files)) fd.append('file', f, f.name);
              setBusy(true);
              try {
                await api.post(`/api/pages/${pageId}/attachments`, fd);
                await load();
              } finally {
                setBusy(false);
                e.target.value = '';
              }
            }}
          />
          <button className="btn small" disabled={busy} onClick={() => input.current?.click()}>{busy ? '업로드 중…' : '파일 첨부'}</button>
          <span className="muted small"> 같은 이름으로 올리면 새 버전으로 저장됩니다.</span>
        </div>
      )}
    </section>
  );
}
