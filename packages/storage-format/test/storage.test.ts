import { describe, expect, it } from 'vitest';
import { defineMacro } from '@ic/plugin-sdk';
import { diffStorage, extractRefs, extractText, macroHtml, mergeStorage, renderStorage, sanitizeStorage } from '../src';

const noopLinks = {
  pageHref: async (id: string) => (id === 'p2' ? '/spaces/DEV/pages/p2' : null),
  pageHrefByTitle: async () => null,
  attachmentUrl: async (f: string) => `/files/${f}`,
  userDisplay: async () => ({ name: '홍길동', href: '/users/u1' }),
};
const services: any = { pageUrl: (p: any) => `/p/${p.id}`, config: () => ({}) };
const page = { id: 'p1', spaceKey: 'DEV', title: 'T', parentId: null, version: 1 };

describe('sanitizeStorage', () => {
  it('스크립트와 이벤트 핸들러를 제거한다', () => {
    const out = sanitizeStorage('<p onclick="x()">안녕<script>alert(1)</script><a href="javascript:alert(1)">x</a></p>');
    expect(out).toBe('<p>안녕<a>x</a></p>');
  });
  it('매크로 요소와 ic 속성을 보존한다', () => {
    const html = macroHtml('info', { title: '참고' }, '<p>본문</p>');
    expect(sanitizeStorage(html)).toContain('data-name="info"');
    expect(sanitizeStorage('<a data-ic-page="abc">x</a>')).toBe('<a data-ic-page="abc">x</a>');
  });
});

describe('extract', () => {
  it('텍스트와 참조를 추출한다', () => {
    const html = '<h1>제목</h1><p>첫 줄<a data-ic-page="p2">링크</a></p><img data-ic-attachment="a.png"><span data-ic-user="u1"></span>' + macroHtml('toc');
    expect(extractText(html)).toBe('제목\n첫 줄링크');
    const refs = extractRefs(html);
    expect(refs.pageIds).toEqual(['p2']);
    expect(refs.attachments[0].fileName).toBe('a.png');
    expect(refs.userIds).toEqual(['u1']);
    expect(refs.macros[0].name).toBe('toc');
  });
});

describe('diff/merge', () => {
  it('블록 단위 변경을 계산한다', () => {
    const d = diffStorage('<p>하나</p><p>둘</p>', '<p>하나</p><p>셋</p><p>넷</p>');
    expect(d.stats.addedLines).toBe(2);
    expect(d.stats.removedLines).toBe(1);
    expect(d.text.some((w) => w.type === 'added' && w.value.includes('셋'))).toBe(true);
  });
  it('서로 다른 블록 수정은 자동 병합한다', () => {
    const base = '<p>A</p><p>B</p><p>C</p>';
    const ours = '<p>A1</p><p>B</p><p>C</p>';
    const theirs = '<p>A</p><p>B</p><p>C3</p>';
    const m = mergeStorage(base, ours, theirs);
    expect(m.conflict).toBe(false);
    expect(m.merged.replace(/\n/g, '')).toBe('<p>A1</p><p>B</p><p>C3</p>');
  });
  it('같은 블록 수정은 충돌로 판정한다', () => {
    const m = mergeStorage('<p>A</p><p>B</p>', '<p>X</p><p>B</p>', '<p>Y</p><p>B</p>');
    expect(m.conflict).toBe(true);
  });
  it('한쪽만 수정한 경우 그대로 병합된다', () => {
    const m = mergeStorage('<p>A</p>', '<p>A</p><p>new</p>', '<p>A</p>');
    expect(m.conflict).toBe(false);
    expect(m.merged.replace(/\n/g, '')).toBe('<p>A</p><p>new</p>');
  });
});

describe('renderStorage', () => {
  const macros = new Map([
    ['info', defineMacro({ name: 'info', title: 'i', bodyType: 'rich', render: ({ body }) => `<div class="info">${body}</div>` })],
    ['toc', defineMacro({ name: 'toc', title: 't', bodyType: 'none', render: ({ headings }) => `<nav>${headings.map((h) => h.anchor).join(',')}</nav>` })],
    ['boom', defineMacro({ name: 'boom', title: 'b', bodyType: 'none', render: () => { throw new Error('터짐'); } })],
  ]);
  it('매크로, 링크, 앵커, 작업 목록을 렌더링한다', async () => {
    const html =
      macroHtml('toc') +
      '<h2>개요</h2><h2>개요</h2>' +
      macroHtml('info', {}, '<p>안내 <a data-ic-page="p2">p2</a></p>') +
      '<a data-ic-page="nope">깨진 링크</a><ul data-ic-tasklist><li data-ic-task="complete">완료</li></ul>' +
      macroHtml('unknown-x', {}, '<p>본문 유지</p>') +
      macroHtml('boom');
    const r = await renderStorage(html, { page, macros, services, links: noopLinks });
    expect(r.html).toContain('<nav>개요,개요-1</nav>');
    expect(r.html).toContain('<div class="info"><p>안내 <a data-ic-page="p2" href="/spaces/DEV/pages/p2">p2</a></p></div>');
    expect(r.html).toContain('ic-broken-link');
    expect(r.html).toContain('<input type="checkbox" disabled checked');
    expect(r.html).toContain('지원하지 않는 매크로: unknown-x');
    expect(r.html).toContain('본문 유지');
    expect(r.html).toContain('터짐');
    expect(r.unknownMacros).toEqual(['unknown-x']);
  });
  it('매크로 출력도 최종 정리(sanitize)된다', async () => {
    const evil = new Map([['x', defineMacro({ name: 'x', title: 'x', bodyType: 'none', render: () => '<img src=x onerror="alert(1)"><script>1</script>' })]]);
    const r = await renderStorage(macroHtml('x'), { page, macros: evil, services, links: noopLinks });
    expect(r.html).not.toContain('onerror');
    expect(r.html).not.toContain('<script');
  });
});
