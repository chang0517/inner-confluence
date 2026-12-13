import { PLAIN_BODY_MACROS } from './extensions';

/**
 * 저장 포맷 ↔ 에디터(TipTap) HTML 변환. 두 표현이 다른 부분(작업 목록, plain 매크로, 첨부 이미지 미리보기)만 처리한다.
 */
export function storageToEditor(storage: string, attachmentUrls: Record<string, string>): string {
  const doc = new DOMParser().parseFromString(`<body>${storage}</body>`, 'text/html');
  doc.querySelectorAll('ul[data-ic-tasklist]').forEach((ul) => {
    ul.removeAttribute('data-ic-tasklist');
    ul.setAttribute('data-type', 'taskList');
  });
  doc.querySelectorAll('li[data-ic-task]').forEach((li) => {
    li.setAttribute('data-type', 'taskItem');
    li.setAttribute('data-checked', String(li.getAttribute('data-ic-task') === 'complete'));
    li.removeAttribute('data-ic-task');
  });
  doc.querySelectorAll('ic-macro').forEach((m) => {
    const name = (m.getAttribute('data-name') ?? '').toLowerCase();
    if (PLAIN_BODY_MACROS.has(name)) {
      m.setAttribute('data-body-text', m.textContent ?? '');
      m.innerHTML = '';
    }
  });
  doc.querySelectorAll('img[data-ic-attachment]').forEach((img) => {
    const url = attachmentUrls[(img.getAttribute('data-ic-attachment') ?? '').toLowerCase()];
    if (url && !img.getAttribute('data-ic-attachment-page')) img.setAttribute('src', url);
  });
  return doc.body.innerHTML;
}

export function editorToStorage(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  doc.querySelectorAll('ul[data-type="taskList"]').forEach((ul) => {
    ul.removeAttribute('data-type');
    ul.setAttribute('data-ic-tasklist', '');
  });
  doc.querySelectorAll('li[data-type="taskItem"]').forEach((li) => {
    const done = li.getAttribute('data-checked') === 'true';
    const content = li.querySelector(':scope > div');
    const out = doc.createElement('li');
    out.setAttribute('data-ic-task', done ? 'complete' : 'incomplete');
    out.innerHTML = content ? content.innerHTML : li.innerHTML;
    li.replaceWith(out);
  });
  doc.querySelectorAll('ic-macro[data-body-text]').forEach((m) => {
    m.textContent = m.getAttribute('data-body-text');
    m.removeAttribute('data-body-text');
  });
  doc.querySelectorAll('ic-macro').forEach((m) => m.removeAttribute('class'));
  doc.querySelectorAll('img[data-ic-attachment]').forEach((img) => img.removeAttribute('src'));
  doc.querySelectorAll('span[data-ic-user]').forEach((s) => {
    s.textContent = '';
    s.removeAttribute('data-label');
    s.removeAttribute('class');
  });
  doc.querySelectorAll('a').forEach((a) => {
    if (a.getAttribute('data-ic-page') || a.getAttribute('data-ic-attachment')) a.removeAttribute('href');
    if (a.getAttribute('rel') === 'noopener noreferrer nofollow') a.removeAttribute('rel');
    if (!a.getAttribute('target')) a.removeAttribute('target');
  });
  // 편집기가 추가하는 불필요한 구조 정리: 표 colgroup, 셀/목록 항목의 단일 문단, 마지막 빈 문단
  doc.querySelectorAll('colgroup').forEach((c) => c.remove());
  doc.querySelectorAll('td, th, li').forEach((cell) => {
    const kids = Array.from(cell.childNodes).filter((n) => !(n.nodeType === 3 && !n.textContent?.trim()));
    if (kids.length === 1 && kids[0].nodeName === 'P' && !(kids[0] as Element).attributes.length) {
      (kids[0] as Element).replaceWith(...Array.from(kids[0].childNodes));
    }
  });
  doc.querySelectorAll('td, th').forEach((cell) => {
    if (cell.getAttribute('colspan') === '1') cell.removeAttribute('colspan');
    if (cell.getAttribute('rowspan') === '1') cell.removeAttribute('rowspan');
  });
  while (doc.body.lastElementChild?.nodeName === 'P' && !doc.body.lastElementChild.textContent && !doc.body.lastElementChild.children.length) {
    doc.body.lastElementChild.remove();
  }
  return doc.body.innerHTML;
}
