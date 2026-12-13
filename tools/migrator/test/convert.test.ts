import { describe, expect, it } from 'vitest';
import { convertStorage, legacyPageIdFromUrl, newStats } from '../src/convert/storage';

const ctx = {
  spaceKey: 'DEV',
  legacyHosts: ['acme.atlassian.net'],
  resolveUser: (id: string) => (id === 'acc-1' ? 'u-new-1' : null),
};

describe('Confluence storage → IC storage 변환', () => {
  it('구조화 매크로와 파라미터, rich/plain 본문', () => {
    const src =
      '<ac:structured-macro ac:name="info" ac:schema-version="1"><ac:parameter ac:name="title">참고</ac:parameter><ac:rich-text-body><p>내용&nbsp;입니다</p></ac:rich-text-body></ac:structured-macro>' +
      '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">java</ac:parameter><ac:plain-text-body><![CDATA[if (a < b && c) { }]]></ac:plain-text-body></ac:structured-macro>';
    const stats = newStats();
    const out = convertStorage(src, ctx, stats);
    expect(out).toContain('<ic-macro data-name="info" data-params="{&quot;title&quot;:&quot;참고&quot;}"><p>내용 입니다</p></ic-macro>');
    expect(out).toContain('<ic-macro data-name="code" data-params="{&quot;language&quot;:&quot;java&quot;}">if (a &lt; b &amp;&amp; c) { }</ic-macro>');
    expect(stats.macros).toEqual({ info: 1, code: 1 });
  });

  it('페이지/첨부/사용자/앵커 링크', () => {
    const src =
      '<p><ac:link><ri:page ri:content-title="설치 가이드" ri:space-key="OPS"/><ac:plain-text-link-body><![CDATA[가이드]]></ac:plain-text-link-body></ac:link>' +
      '<ac:link><ri:page ri:content-title="같은 공간"/></ac:link>' +
      '<ac:link><ri:attachment ri:filename="spec.pdf"/></ac:link>' +
      '<ac:link><ri:user ri:account-id="acc-1"/></ac:link>' +
      '<ac:link><ri:user ri:account-id="acc-unknown"/></ac:link>' +
      '<ac:link ac:anchor="section-1"><ac:link-body><strong>앵커</strong></ac:link-body></ac:link></p>';
    const stats = newStats();
    const out = convertStorage(src, ctx, stats);
    expect(out).toContain('<a data-ic-space="OPS" data-ic-title="설치 가이드">가이드</a>');
    expect(out).toContain('<a data-ic-space="DEV" data-ic-title="같은 공간">같은 공간</a>');
    expect(out).toContain('<a data-ic-attachment="spec.pdf">spec.pdf</a>');
    expect(out).toContain('<span data-ic-user="u-new-1"></span>');
    expect(out).toContain('<span data-ic-user="unresolved:acc-unknown"></span>');
    expect(out).toContain('<a data-ic-anchor="section-1" href="#section-1"><strong>앵커</strong></a>');
    expect(stats.userMentionsUnresolved).toBe(1);
  });

  it('이미지, 이모티콘, 작업 목록, 레이아웃', () => {
    const src =
      '<ac:image ac:width="300"><ri:attachment ri:filename="diagram.png"/></ac:image>' +
      '<ac:image><ri:url ri:value="https://example.com/a.png"/></ac:image>' +
      '<ac:emoticon ac:name="tick"/>' +
      '<ac:task-list><ac:task><ac:task-id>1</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body>끝</ac:task-body></ac:task>' +
      '<ac:task><ac:task-status>incomplete</ac:task-status><ac:task-body>할 일</ac:task-body></ac:task></ac:task-list>' +
      '<ac:layout><ac:layout-section ac:type="two_equal"><ac:layout-cell><p>왼쪽</p></ac:layout-cell><ac:layout-cell><p>오른쪽</p></ac:layout-cell></ac:layout-section></ac:layout>';
    const out = convertStorage(src, ctx);
    expect(out).toContain('<img data-ic-attachment="diagram.png" width="300">');
    expect(out).toContain('<img src="https://example.com/a.png">');
    expect(out).toContain('data-name="emoticon"');
    expect(out).toContain('<ul data-ic-tasklist=""><li data-ic-task="complete">끝</li><li data-ic-task="incomplete">할 일</li></ul>');
    expect(out).toContain('<ic-macro data-name="layout-section" data-params="{&quot;type&quot;:&quot;two_equal&quot;}"><ic-macro data-name="layout-cell"><p>왼쪽</p></ic-macro>');
  });

  it('include 매크로의 페이지 파라미터와 구 URL 링크', () => {
    const src =
      '<ac:structured-macro ac:name="include"><ac:parameter ac:name=""><ac:link><ri:page ri:content-title="공통 안내" ri:space-key="HR"/></ac:link></ac:parameter></ac:structured-macro>' +
      '<a href="https://acme.atlassian.net/wiki/spaces/DEV/pages/123456/Title#top">구 링크</a>' +
      '<a href="https://other.com/x">외부</a>';
    const out = convertStorage(src, ctx);
    expect(out).toContain('data-params="{&quot;page&quot;:&quot;HR:공통 안내&quot;}"');
    expect(out).toContain('<a data-ic-legacy-page="123456" data-ic-anchor="top">구 링크</a>');
    expect(out).toContain('<a href="https://other.com/x">외부</a>');
  });

  it('Cloud ADF 패널과 알 수 없는 요소 처리', () => {
    const src =
      '<ac:adf-extension><ac:adf-node type="panel"><ac:adf-attribute key="panel-type">note</ac:adf-attribute><ac:adf-content><p>메모</p></ac:adf-content></ac:adf-node><ac:adf-fallback><div>fb</div></ac:adf-fallback></ac:adf-extension>' +
      '<ac:adf-extension><ac:adf-node type="decision-list"></ac:adf-node><ac:adf-fallback><ul><li>결정</li></ul></ac:adf-fallback></ac:adf-extension>' +
      '<p><ac:inline-comment-marker ac:ref="abc">표시된 텍스트</ac:inline-comment-marker></p>';
    const stats = newStats();
    const out = convertStorage(src, ctx, stats);
    expect(out).toContain('<ic-macro data-name="note"><p>메모</p></ic-macro>');
    expect(out).toContain('<ul><li>결정</li></ul>');
    expect(out).toContain('<p>표시된 텍스트</p>');
    expect(stats.unknownElements['adf:decision-list']).toBe(1);
  });

  it('URL 파서', () => {
    expect(legacyPageIdFromUrl('https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=42', ['acme.atlassian.net'])).toEqual({ pageId: '42', anchor: undefined });
    expect(legacyPageIdFromUrl('https://evil.com/wiki/spaces/A/pages/1', ['acme.atlassian.net'])).toBeNull();
  });
});
