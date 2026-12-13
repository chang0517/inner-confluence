import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ConfluenceApiSource } from '../../../tools/migrator/src/confluence/api';
import { Migrator, verify } from '../../../tools/migrator/src/pipeline';
import { TargetClient } from '../../../tools/migrator/src/target';
import { client, setup, type Client } from './helpers';

/** Confluence Cloud REST API v1 을 흉내 내는 가짜 서버 */
function fakeConfluence() {
  const user = (id: string, name: string) => ({ accountId: id, displayName: name, email: `${name}@acme.com` });
  const kim = user('acc-1', 'kim');
  const lee = user('acc-2', 'lee');
  const pages: Record<string, any> = {
    '100': {
      id: '100', title: '개발 홈', ancestors: [], labels: ['home'],
      versions: [
        { number: 1, by: kim, when: '2021-01-01T00:00:00.000Z', message: '최초 작성', body: '<p>초안</p>' },
        { number: 2, by: lee, when: '2021-02-01T00:00:00.000Z', message: '보완',
          body: '<p>환영합니다&nbsp;<ac:link><ri:user ri:account-id="acc-3"/></ac:link></p><ac:image><ri:attachment ri:filename="diagram.png"/></ac:image><ac:structured-macro ac:name="children"/>' },
      ],
    },
    // 자식이 부모보다 먼저 나열되는 경우
    '102': {
      id: '102', title: '비밀 메모', ancestors: [{ id: '100' }, { id: '101' }], labels: [],
      versions: [{ number: 1, by: lee, when: '2021-03-02T00:00:00.000Z', message: '', body: '<p>제한된 내용</p>' }],
      restrictions: { read: [lee] },
    },
    '101': {
      id: '101', title: '온보딩 가이드', ancestors: [{ id: '100' }], labels: ['guide', 'onboarding'],
      versions: [{
        number: 1, by: kim, when: '2021-03-01T00:00:00.000Z', message: '',
        body:
          '<p><ac:link><ri:page ri:content-title="개발 홈"/><ac:plain-text-link-body><![CDATA[홈으로]]></ac:plain-text-link-body></ac:link> ' +
          '<a href="https://acme.atlassian.net/wiki/spaces/DEV/pages/102/Secret">메모</a></p>' +
          '<ac:structured-macro ac:name="warning"><ac:rich-text-body><p>주의</p></ac:rich-text-body></ac:structured-macro>' +
          '<ac:structured-macro ac:name="drawio"><ac:parameter ac:name="diagramName">arch</ac:parameter></ac:structured-macro>',
      }],
      comments: [
        { id: 'c1', parent: null, by: lee, when: '2021-03-03T00:00:00.000Z', body: '<p>좋네요</p>' },
        { id: 'c2', parent: 'c1', by: kim, when: '2021-03-04T00:00:00.000Z', body: '<p>감사합니다</p>' },
      ],
    },
  };
  const files: Record<string, Buffer> = { 'diagram.png': Buffer.from('PNGDATA-v2'), 'diagram.png@1': Buffer.from('PNGDATA-v1') };
  let throttled = false;
  let requests = 0;

  const content = (p: any, v = p.versions[p.versions.length - 1]) => ({
    id: p.id, type: 'page', title: p.title,
    version: { number: v.number, by: v.by, when: v.when, message: v.message, minorEdit: false },
    body: { storage: { value: v.body } },
    ancestors: p.ancestors,
    metadata: { labels: { results: p.labels.map((name: string) => ({ name })) } },
  });

  const server = http.createServer((req, res) => {
    requests++;
    const url = new URL(req.url!, 'http://x');
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Basic ${Buffer.from('bot@acme.com:secret').toString('base64')}`) return send(401, {});
    if (!throttled) {
      throttled = true;
      res.writeHead(429, { 'retry-after': '0' });
      return res.end();
    }
    const p = url.pathname.replace(/^\/wiki/, '');
    let m: RegExpExecArray | null;
    if (p === '/rest/api/space/DEV') return send(200, { id: 1, key: 'DEV', name: '개발', type: 'global', status: 'current', description: { plain: { value: '개발 공간' } }, homepage: { id: '100' } });
    if (p === '/rest/api/content' && url.searchParams.get('spaceKey') === 'DEV') {
      const start = Number(url.searchParams.get('start') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 25);
      const all = Object.values(pages);
      const slice = all.slice(start, start + Math.min(limit, 2)); // 페이지네이션 검증을 위해 2개씩
      return send(200, { results: slice.map((x) => content(x)), size: slice.length, _links: start + slice.length < all.length ? { next: 'more' } : {} });
    }
    if ((m = /^\/rest\/api\/content\/(\d+)$/.exec(p))) {
      const pg = pages[m[1]];
      if (!pg) return send(404, {});
      const ver = url.searchParams.get('version');
      const v = ver ? pg.versions.find((x: any) => x.number === Number(ver)) : undefined;
      return send(200, content(pg, v));
    }
    if ((m = /^\/rest\/api\/content\/(\d+)\/child\/attachment$/.exec(p))) {
      const results = m[1] === '100'
        ? [{ id: 'att1', title: 'diagram.png', version: { number: 2, when: '2021-02-01T00:00:00.000Z', by: lee }, metadata: { mediaType: 'image/png' }, extensions: { fileSize: 10 }, _links: { download: '/download/attachments/100/diagram.png?version=2' } }]
        : [];
      return send(200, { results, size: results.length, _links: {} });
    }
    if ((m = /^\/rest\/api\/content\/att1\/version$/.exec(p))) {
      return send(200, { results: [{ number: 2, when: '2021-02-01T00:00:00.000Z', by: lee }, { number: 1, when: '2021-01-15T00:00:00.000Z', by: kim }], size: 2, _links: {} });
    }
    if ((m = /^\/download\/attachments\/100\/diagram.png$/.exec(p))) {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(url.searchParams.get('version') === '1' ? files['diagram.png@1'] : files['diagram.png']);
    }
    if ((m = /^\/rest\/api\/content\/(\d+)\/child\/comment$/.exec(p))) {
      const cs = (pages[m[1]]?.comments ?? []).map((c: any) => ({
        id: c.id, type: 'comment', body: { storage: { value: c.body } }, version: { when: c.when, by: c.by },
        history: { createdBy: c.by, createdDate: c.when }, ancestors: c.parent ? [{ id: c.parent, type: 'comment' }] : [],
      }));
      return send(200, { results: cs, size: cs.length, _links: {} });
    }
    if ((m = /^\/rest\/api\/content\/(\d+)\/restriction\/byOperation\/(read|update)$/.exec(p))) {
      const users = m[2] === 'read' ? pages[m[1]]?.restrictions?.read ?? [] : [];
      return send(200, { restrictions: { user: { results: users }, group: { results: [] } } });
    }
    if (p === '/rest/api/user' && url.searchParams.get('accountId') === 'acc-3') return send(200, user('acc-3', 'park'));
    return send(404, { message: `not mocked: ${p}` });
  });
  return { server, pages, stats: () => requests };
}

let app: FastifyInstance;
let admin: Client;
let target: TargetClient;
let confluence: ReturnType<typeof fakeConfluence>;
let source: ConfluenceApiSource;
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-mig-'));
const logs: string[] = [];

beforeAll(async () => {
  ({ app } = await setup());
  await app.listen({ port: 0, host: '127.0.0.1' });
  admin = client(app);
  await admin.login('admin@test.local', 'admin-password');
  const tok = (await admin.post('/api/auth/tokens', { name: 'migrator' })).body.token;
  target = new TargetClient(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, tok);
  confluence = fakeConfluence();
  await new Promise<void>((r) => confluence.server.listen(0, '127.0.0.1', r));
  source = new ConfluenceApiSource({
    baseUrl: `http://127.0.0.1:${(confluence.server.address() as AddressInfo).port}/wiki`,
    auth: { type: 'basic', username: 'bot@acme.com', password: 'secret' },
    log: (m) => logs.push(m),
  });
});
afterAll(async () => {
  confluence.server.close();
  await app.close();
});

const opts = () => ({
  history: true,
  attachmentHistory: true,
  comments: true,
  restrictions: true,
  concurrency: 2,
  stateDir,
  legacyHosts: ['acme.atlassian.net'],
  force: false,
  userEmailMap: {},
  defaultSpaceAccess: 'all_users' as const,
  log: (m: string) => logs.push(m),
});

describe('Confluence REST → Inner Confluence 이관 (E2E)', () => {
  it('공간/페이지/버전/첨부/댓글/제한/링크를 이관한다', async () => {
    const [space] = await source.listSpaces(['DEV']);
    const report = await new Migrator(source, target, opts()).migrateSpace(space);
    expect(report.failures).toEqual([]);
    expect(report.pages).toMatchObject({ total: 3, migrated: 3, failed: 0 });
    expect(report.versions).toBe(4);
    expect(report.attachments.migrated).toBe(2);
    expect(report.comments.migrated).toBe(2);
    expect(report.convert.macros).toMatchObject({ children: 1 });
    expect(report.finalize.unresolvedCount).toBe(0);
    expect(logs.some((l) => l.includes('HTTP 429'))).toBe(true);

    // 계층과 홈페이지
    const sp = await admin.get('/api/spaces/DEV');
    const home = await admin.get(`/api/pages/${sp.body.homepage_id}?render=true`);
    expect(home.body.title).toBe('개발 홈');
    expect(home.body.version).toBe(2);
    expect(home.body.labels).toEqual(['home']);
    expect(home.body.rendered).toContain('@park');
    expect(home.body.rendered).toMatch(/<img[^>]+src="\/api\/attachments\/[0-9a-f-]+\/download"/);
    expect(home.body.rendered).toContain('온보딩 가이드');

    // 버전 이력: 작성자/시각/메시지 보존
    const versions = await admin.get(`/api/pages/${home.body.id}/versions`);
    expect(versions.body.map((v: any) => [v.version, v.author_name, v.message])).toEqual([
      [2, 'lee', '보완'],
      [1, 'kim', '최초 작성'],
    ]);
    expect(new Date(versions.body[1].created_at).toISOString()).toBe('2021-01-01T00:00:00.000Z');

    // 링크 재작성
    const guideId = await target.lookup('page', '101');
    const secretId = await target.lookup('page', '102');
    const guide = await admin.get(`/api/pages/${guideId}?render=true`);
    expect(guide.body.parentId).toBe(home.body.id);
    expect(guide.body.body).toContain(`data-ic-page="${home.body.id}"`);
    expect(guide.body.body).toContain(`data-ic-page="${secretId}"`);
    expect(guide.body.unknownMacros).toEqual(['drawio']);
    const secret = await admin.get(`/api/pages/${secretId}`);
    expect(secret.body.parentId).toBe(guideId);
    expect(secret.body.restricted.view).toBe(true);

    // 댓글 스레드
    const comments = await admin.get(`/api/pages/${guideId}/comments`);
    expect(comments.body.map((c: any) => c.author_name)).toEqual(['lee', 'kim']);
    expect(comments.body[1].parent_id).toBe(comments.body[0].id);

    // 첨부 이력
    const atts = await admin.get(`/api/pages/${home.body.id}/attachments`);
    expect(atts.body[0].version).toBe(2);
    const dl = await app.inject({ method: 'GET', url: `/api/attachments/${atts.body[0].id}/download?version=1`, headers: { cookie: '' } });
    expect(dl.statusCode).toBe(401); // 익명 차단
    const dl2 = await admin.call('GET', `/api/attachments/${atts.body[0].id}/download?version=1`);
    expect(dl2.raw.body).toBe('PNGDATA-v1');

    // 구 URL 리다이렉트
    const r = await app.inject({ method: 'GET', url: '/wiki/spaces/DEV/pages/101/Onboarding' });
    expect(r.statusCode).toBe(301);
    expect(r.headers.location).toBe(`/spaces/DEV/pages/${guideId}`);
    const r2 = await app.inject({ method: 'GET', url: '/pages/viewpage.action?pageId=100' });
    expect(r2.headers.location).toBe(`/spaces/DEV/pages/${home.body.id}`);
  });

  it('재실행 시 변경된 페이지만 증분 이관한다', async () => {
    confluence.pages['101'].versions.push({
      number: 2, by: confluence.pages['101'].versions[0].by, when: '2022-01-01T00:00:00.000Z', message: '갱신', body: '<p>새 내용</p>',
    });
    const [space] = await source.listSpaces(['DEV']);
    const report = await new Migrator(source, target, opts()).migrateSpace(space);
    expect(report.pages).toMatchObject({ migrated: 1, skippedUnchanged: 2, failed: 0 });
    expect(report.versions).toBe(1);
    expect(report.attachments.migrated).toBe(0);
    const guideId = await target.lookup('page', '101');
    const v = await admin.get(`/api/pages/${guideId}/versions`);
    expect(v.body.length).toBe(2);
  });

  it('검증 명령은 불일치가 없어야 한다', async () => {
    const r = await verify(source, target, 'DEV', ['acme.atlassian.net'], () => {});
    expect(r.checked).toBe(3);
    expect(r.mismatches).toEqual([]);
  });
});
