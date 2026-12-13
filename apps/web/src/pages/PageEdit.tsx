import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { api, ApiError, pagePath } from '../api';
import { extensions } from '../editor/extensions';
import { editorToStorage, storageToEditor } from '../editor/convert';

interface MacroInfo {
  name: string;
  title: string;
  bodyType: 'none' | 'rich' | 'plain';
  category?: string;
}

export function PageEditPage() {
  const { key, id } = useParams();
  const [search] = useSearchParams();
  const nav = useNavigate();
  const isNew = !id;
  const [title, setTitle] = useState('');
  const [baseVersion, setBaseVersion] = useState(0);
  const [mode, setMode] = useState<'wysiwyg' | 'source'>('wysiwyg');
  const [source, setSource] = useState('');
  const [message, setMessage] = useState('');
  const [minor, setMinor] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [draftInfo, setDraftInfo] = useState('');
  const [macros, setMacros] = useState<MacroInfo[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [ready, setReady] = useState(false);
  const attachmentUrls = useRef<Record<string, string>>({});
  const dirty = useRef(false);
  const original = useRef({ title: '', body: '' });

  const editor = useEditor({
    extensions,
    content: '',
    immediatelyRender: true,
    onUpdate: ({ transaction }) => {
      if (transaction.docChanged && !transaction.getMeta('preventUpdate')) dirty.current = true;
    },
  });

  useEffect(() => {
    api.get('/api/macros').then(setMacros);
    if (isNew) api.get(`/api/spaces/${key}/templates`).then(setTemplates).catch(() => {});
  }, [key, isNew]);

  useEffect(() => {
    if (!editor || isNew) {
      setReady(true);
      return;
    }
    (async () => {
      const [page, atts, draft] = await Promise.all([api.get(`/api/pages/${id}`), api.get(`/api/pages/${id}/attachments`), api.get(`/api/pages/${id}/draft`).catch(() => null)]);
      attachmentUrls.current = Object.fromEntries(atts.map((a: any) => [a.file_name.toLowerCase(), `/api/attachments/${a.id}/download`]));
      let body = page.body;
      let t = page.title;
      if (draft && draft.base_version === page.version && (draft.body !== page.body || draft.title !== page.title) && confirm('저장하지 않은 초안이 있습니다. 이어서 편집할까요?')) {
        body = draft.body;
        t = draft.title;
      }
      setTitle(t);
      setBaseVersion(page.version);
      setSource(body);
      original.current = { title: page.title, body };
      editor.commands.setContent(storageToEditor(body, attachmentUrls.current), { emitUpdate: false });
      dirty.current = body !== page.body;
      setReady(true);
    })().catch((e) => setError(e.message));
  }, [editor, id, isNew]);

  // 편집기에서 변경이 없으면 원본 저장 포맷을 그대로 사용 (정규화 손실 방지)
  const currentBody = (): string => (mode === 'source' ? source : dirty.current || isNew ? editorToStorage(editor?.getHTML() ?? '') : source);

  // 자동 저장 (초안): 15초 간격
  useEffect(() => {
    if (isNew || !ready) return;
    const t = setInterval(async () => {
      try {
        await api.put(`/api/pages/${id}/draft`, { title, body: currentBody(), baseVersion });
        setDraftInfo(`초안 저장됨 ${new Date().toLocaleTimeString('ko-KR')}`);
      } catch {
        /* 무시 */
      }
    }, 15000);
    return () => clearInterval(t);
  });

  const switchMode = (m: 'wysiwyg' | 'source') => {
    if (m === mode || !editor) return;
    if (m === 'source') setSource(dirty.current ? editorToStorage(editor.getHTML()) : source);
    else {
      editor.commands.setContent(storageToEditor(source, attachmentUrls.current), { emitUpdate: false });
      if (source !== original.current.body) dirty.current = true;
    }
    setMode(m);
  };

  const save = async () => {
    setError('');
    setSaving(true);
    try {
      const body = currentBody();
      let page;
      if (isNew) {
        page = await api.post('/api/pages', { spaceKey: key, parentId: search.get('parentId') || null, title, body, message });
      } else if (!dirty.current && title === original.current.title && (mode === 'wysiwyg' || source === original.current.body)) {
        // 아무것도 바꾸지 않았으면 새 버전을 만들지 않는다 (편집기 정규화로 인한 불필요한 버전 방지)
        await api.del(`/api/pages/${id}/draft`).catch(() => {});
        nav(pagePath(key!, id!));
        return;
      } else {
        page = await api.put(`/api/pages/${id}`, { title, body, baseVersion, message: message || undefined, minorEdit: minor });
        if (page.merged) alert('다른 사용자의 변경 사항과 자동으로 병합되었습니다.');
      }
      nav(pagePath(page.spaceKey, page.id));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.details) setConflict(e.details);
      else setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const insertMacro = (m: MacroInfo) => {
    if (!editor) return;
    if (mode === 'source') {
      setSource(`${source}\n<ic-macro data-name="${m.name}">${m.bodyType === 'rich' ? '<p></p>' : ''}</ic-macro>`);
      return;
    }
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'icMacro',
        attrs: { name: m.name, params: '{}', bodyText: m.bodyType === 'plain' ? '' : null },
        content: m.bodyType === 'rich' ? [{ type: 'paragraph' }] : [],
      })
      .run();
  };

  const grouped = useMemo(() => {
    const g: Record<string, MacroInfo[]> = {};
    for (const m of macros) (g[m.category ?? 'other'] ??= []).push(m);
    return g;
  }, [macros]);

  return (
    <main className="content editor-page">
      <input className="title-input" placeholder="페이지 제목" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus={isNew} />
      {isNew && templates.length > 0 && (
        <div className="templates">
          템플릿:{' '}
          {templates.map((t) => (
            <button key={t.id} className="btn small ghost" onClick={() => { editor?.commands.setContent(storageToEditor(t.body, {})); setSource(t.body); dirty.current = true; }}>
              {t.name}
            </button>
          ))}
        </div>
      )}
      <div className="toolbar">
        {editor && mode === 'wysiwyg' && <Toolbar editor={editor} />}
        <select
          value=""
          onChange={(e) => {
            const m = macros.find((x) => x.name === e.target.value);
            if (m) insertMacro(m);
          }}
        >
          <option value="">+ 매크로 삽입</option>
          {Object.entries(grouped).map(([cat, ms]) => (
            <optgroup key={cat} label={cat}>
              {ms.map((m) => (
                <option key={m.name} value={m.name}>{m.title} ({m.name})</option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="spacer" />
        <button className={`btn small ${mode === 'wysiwyg' ? 'primary' : 'ghost'}`} onClick={() => switchMode('wysiwyg')}>편집기</button>
        <button className={`btn small ${mode === 'source' ? 'primary' : 'ghost'}`} onClick={() => switchMode('source')}>소스</button>
      </div>
      {mode === 'wysiwyg' ? (
        <EditorContent editor={editor} className="editor" />
      ) : (
        <textarea className="source-editor" value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false} />
      )}
      {conflict && (
        <div className="card conflict">
          <h3>⚠ 편집 충돌</h3>
          <p>
            편집하는 동안 다른 사용자가 같은 부분을 수정해 v{conflict.currentVersion}이 되었습니다. 현재 내용은 아래와 같습니다. 내 변경 내용을 유지한 채
            최신 버전을 기준으로 다시 저장하거나, 최신 버전을 불러오세요.
          </p>
          <div className="page-body conflict-preview" dangerouslySetInnerHTML={{ __html: conflict.currentBody }} />
          <div className="row">
            <button className="btn primary" onClick={() => { setBaseVersion(conflict.currentVersion); setConflict(null); }}>내 내용으로 덮어쓰기 준비</button>
            <button
              className="btn ghost"
              onClick={() => {
                setBaseVersion(conflict.currentVersion);
                setTitle(conflict.currentTitle);
                setSource(conflict.currentBody);
                editor?.commands.setContent(storageToEditor(conflict.currentBody, attachmentUrls.current), { emitUpdate: false });
                original.current = { title: conflict.currentTitle, body: conflict.currentBody };
                dirty.current = false;
                setConflict(null);
              }}
            >
              최신 버전 불러오기 (내 변경 버림)
            </button>
          </div>
        </div>
      )}
      <div className="save-bar">
        <input placeholder="변경 내용 설명 (선택)" value={message} onChange={(e) => setMessage(e.target.value)} />
        {!isNew && (
          <label className="small">
            <input type="checkbox" checked={minor} onChange={(e) => setMinor(e.target.checked)} /> 사소한 수정 (알림 안 보냄)
          </label>
        )}
        <span className="muted small">{draftInfo}</span>
        {error && <span className="error">{error}</span>}
        <button className="btn ghost" onClick={() => (isNew ? nav(-1) : nav(pagePath(key!, id!)))}>취소</button>
        <button className="btn primary" disabled={saving || !title.trim()} onClick={save}>{saving ? '저장 중…' : isNew ? '게시' : '업데이트'}</button>
      </div>
    </main>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const b = (label: string, active: boolean, run: () => void, titleText?: string) => (
    <button type="button" className={`tb${active ? ' on' : ''}`} onMouseDown={(e) => { e.preventDefault(); run(); }} title={titleText ?? label}>
      {label}
    </button>
  );
  const c = () => editor.chain().focus();
  return (
    <div className="tb-group">
      <select
        value={[1, 2, 3, 4].find((l) => editor.isActive('heading', { level: l })) ?? 0}
        onChange={(e) => {
          const l = Number(e.target.value);
          if (l === 0) c().setParagraph().run();
          else c().toggleHeading({ level: l as 1 | 2 | 3 | 4 }).run();
        }}
      >
        <option value={0}>본문</option>
        <option value={1}>제목 1</option>
        <option value={2}>제목 2</option>
        <option value={3}>제목 3</option>
        <option value={4}>제목 4</option>
      </select>
      {b('B', editor.isActive('bold'), () => c().toggleBold().run(), '굵게')}
      {b('I', editor.isActive('italic'), () => c().toggleItalic().run(), '기울임')}
      {b('U', editor.isActive('underline'), () => c().toggleUnderline().run(), '밑줄')}
      {b('S', editor.isActive('strike'), () => c().toggleStrike().run(), '취소선')}
      {b('</>', editor.isActive('code'), () => c().toggleCode().run(), '인라인 코드')}
      {b('• 목록', editor.isActive('bulletList'), () => c().toggleBulletList().run())}
      {b('1. 목록', editor.isActive('orderedList'), () => c().toggleOrderedList().run())}
      {b('☑ 할 일', editor.isActive('taskList'), () => c().toggleTaskList().run())}
      {b('❝', editor.isActive('blockquote'), () => c().toggleBlockquote().run(), '인용')}
      {b('―', false, () => c().setHorizontalRule().run(), '구분선')}
      {b('표', false, () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), '표 삽입')}
      {editor.isActive('table') && (
        <>
          {b('+행', false, () => c().addRowAfter().run())}
          {b('+열', false, () => c().addColumnAfter().run())}
          {b('-행', false, () => c().deleteRow().run())}
          {b('-열', false, () => c().deleteColumn().run())}
        </>
      )}
      {b('🔗', editor.isActive('link'), () => {
        const prev = editor.getAttributes('link').href ?? '';
        const url = prompt('링크 URL (비우면 제거)', prev);
        if (url === null) return;
        if (!url) c().unsetLink().run();
        else c().setLink({ href: url }).run();
      }, '링크')}
      {b('↶', false, () => c().undo().run(), '실행 취소')}
      {b('↷', false, () => c().redo().run(), '다시 실행')}
    </div>
  );
}
