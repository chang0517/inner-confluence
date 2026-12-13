import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConfluenceXmlSource } from '../src/confluence/xml-export';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'xml-export');

describe('Confluence XML 내보내기 어댑터', () => {
  const src = new ConfluenceXmlSource(dir);

  it('공간과 페이지(계층/레이블)를 읽는다', async () => {
    const [space] = await src.listSpaces(['OPS']);
    expect(space).toMatchObject({ key: 'OPS', name: '운영', description: '운영팀 공간', homepageLegacyId: '200' });
    const pages = [];
    for await (const p of src.listPages('OPS')) pages.push(p);
    expect(pages.map((p) => [p.title, p.depth, p.parentLegacyId])).toEqual([
      ['운영 홈', 0, null],
      ['장애 대응', 1, '200'],
    ]);
    expect(pages[1].labels).toEqual(['runbook']);
  });

  it('버전 이력(originalVersion)과 작성자', async () => {
    const pages = [];
    for await (const p of src.listPages('OPS')) pages.push(p);
    const versions = await src.getVersions(pages[0], true);
    expect(versions.map((v) => [v.version, v.body.slice(0, 14)])).toEqual([
      [1, '<p>첫 버전</p>'],
      [2, '<p>현재 버전&nbsp;'],
    ]);
    expect(versions[1]).toMatchObject({ message: '둘째', createdAt: '2020-02-01T09:00:00.000Z', author: { legacyId: 'u-kim', email: 'kim@acme.com' } });
  });

  it('첨부와 댓글', async () => {
    const pages = [];
    for await (const p of src.listPages('OPS')) pages.push(p);
    const atts = await src.listAttachments(pages[0], false);
    expect(atts).toMatchObject([{ fileName: 'logo.png', mediaType: 'image/png', version: 1 }]);
    expect((await src.downloadAttachment(pages[0], atts[0])).toString()).toBe('IMG-V1');
    const comments = await src.listComments(pages[1]);
    expect(comments).toMatchObject([{ legacyId: '500', body: '<p>확인했습니다</p>', author: { legacyId: 'u-kim' } }]);
  });
});
