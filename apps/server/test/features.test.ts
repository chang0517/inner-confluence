import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { definePlugin, defineMacro } from '@ic/plugin-sdk';
import { decodeTinyLink, encodeTinyLink } from '../src/services/legacy';
import { sign } from '@ic/plugin-webhooks';
import { client, makeUser, type Client, resetDb, TEST_DB } from './helpers';
import { buildApp } from '../src/app';
import { LocalBlobStorage } from '../src/storage/blob';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const events: string[] = [];
const customPlugin = definePlugin({
  id: 'test-plugin',
  name: '테스트 플러그인',
  version: '1.0.0',
  macros: [defineMacro({ name: 'hello', title: '인사', bodyType: 'none', params: [{ name: 'to', type: 'string' }], render: ({ params, escape }) => `<b>안녕 ${escape(params.to ?? '')}</b>` })],
  on: { 'page.created': (e) => void events.push(`created:${e.page.title}`), 'page.updated': (e) => void events.push(`updated:${e.page.version}`) },
  routes: [{ method: 'GET', path: '/ping', access: 'public', handler: (req, rt) => ({ pong: true, plugin: rt.pluginId, q: req.query.x }) }],
});

let app: FastifyInstance;
let admin: Client;

beforeAll(async () => {
  await resetDb();
  ({ app } = await buildApp({
    logger: false,
    plugins: [customPlugin],
    config: { databaseUrl: TEST_DB, bootstrapAdmin: { email: 'admin@test.local', password: 'admin-password' }, webDistDir: '/nonexistent', publicBaseUrl: 'http://wiki.test' },
    blobs: new LocalBlobStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'ic-feat-'))),
  }));
  await app.ready();
  admin = client(app);
  await admin.login('admin@test.local', 'admin-password');
  await admin.post('/api/spaces', { key: 'FEAT', name: '기능' });
});
afterAll(() => app.close());

describe('플러그인', () => {
  it('사용자 정의 매크로/이벤트/라우트', async () => {
    const p = (await admin.post('/api/pages', { spaceKey: 'FEAT', title: '플러그인 페이지', body: `<ic-macro data-name="hello" data-params='{"to":"세계"}'></ic-macro>` })).body;
    const r = await admin.get(`/api/pages/${p.id}?render=true`);
    expect(r.body.rendered).toContain('<b>안녕 세계</b>');
    expect(events).toContain('created:플러그인 페이지');
    const ping = await app.inject({ method: 'GET', url: '/api/plugins/test-plugin/ping?x=1' });
    expect(ping.json()).toEqual({ pong: true, plugin: 'test-plugin', q: '1' });
    const macros = await admin.get('/api/macros');
    expect(macros.body.map((m: any) => m.name)).toEqual(expect.arrayContaining(['hello', 'info', 'code', 'toc', 'jira']));
  });

  it('비활성화하면 매크로/라우트가 동작하지 않는다', async () => {
    await admin.put('/api/admin/plugins/test-plugin', { enabled: false });
    const p = (await admin.post('/api/pages', { spaceKey: 'FEAT', title: '비활성', body: '<ic-macro data-name="hello"></ic-macro>' })).body;
    const r = await admin.get(`/api/pages/${p.id}?render=true`);
    expect(r.body.unknownMacros).toEqual(['hello']);
    expect((await app.inject({ method: 'GET', url: '/api/plugins/test-plugin/ping' })).statusCode).toBe(404);
    await admin.put('/api/admin/plugins/test-plugin', { enabled: true });
  });

  it('웹훅: 구독 관리(관리자 전용)와 서명된 전송', async () => {
    const received: any[] = [];
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        received.push({ sig: req.headers['x-ic-signature'], body: b });
        res.end('ok');
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/hook`;
    const bob = await makeUser(admin, app, 'hookuser@test.local');
    expect((await bob.c.post('/api/plugins/webhooks/subscriptions', { url })).status).toBe(403);
    const sub = await admin.post('/api/plugins/webhooks/subscriptions', { url, events: ['page.created'], secret: 's3cret' });
    expect(sub.status).toBe(200);
    await admin.post('/api/pages', { spaceKey: 'FEAT', title: '웹훅 대상' });
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(received.length).toBe(1);
    expect(JSON.parse(received[0].body).payload.page.title).toBe('웹훅 대상');
    expect(received[0].sig).toBe(sign('s3cret', received[0].body));
    srv.close();
  });

  it('감시자 알림', async () => {
    const watcher = await makeUser(admin, app, 'watcher@test.local');
    const p = (await admin.post('/api/pages', { spaceKey: 'FEAT', title: '감시 대상' })).body;
    await watcher.c.post(`/api/pages/${p.id}/watch`, { watch: true });
    await admin.put(`/api/pages/${p.id}`, { body: '<p>변경</p>', baseVersion: 1, message: '내용 추가' });
    const n = await watcher.c.get('/api/notifications');
    expect(n.body[0].title).toContain('감시 대상');
    expect(n.body[0].link).toBe(`http://wiki.test/spaces/FEAT/pages/${p.id}`);
    // 사소한 수정은 알림 없음
    await admin.put(`/api/pages/${p.id}`, { body: '<p>변경2</p>', baseVersion: 2, minorEdit: true });
    expect((await watcher.c.get('/api/notifications')).body.length).toBe(1);
  });
});

describe('첨부와 댓글', () => {
  it('업로드/버전/다운로드/삭제', async () => {
    const p = (await admin.post('/api/pages', { spaceKey: 'FEAT', title: '첨부 페이지', body: '<p><img data-ic-attachment="logo.png"></p>' })).body;
    const upload = async (content: string) => {
      const boundary = '----ic';
      const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n${content}\r\n--${boundary}--\r\n`;
      return admin.call('POST', `/api/pages/${p.id}/attachments`, payload, { 'content-type': `multipart/form-data; boundary=${boundary}` });
    };
    const u1 = await upload('v1');
    expect(u1.status).toBe(200);
    expect(u1.body[0].version).toBe(1);
    const u2 = await upload('v2-data');
    expect(u2.body[0].version).toBe(2);
    expect(u2.body[0].id).toBe(u1.body[0].id);
    const versions = await admin.get(`/api/attachments/${u1.body[0].id}/versions`);
    expect(versions.body.map((v: any) => v.version)).toEqual([2, 1]);
    expect((await admin.call('GET', `/api/attachments/${u1.body[0].id}/download`)).raw.body).toBe('v2-data');
    expect((await admin.call('GET', `/api/attachments/${u1.body[0].id}/download?version=1`)).raw.body).toBe('v1');
    const r = await admin.get(`/api/pages/${p.id}?render=true`);
    expect(r.body.rendered).toContain(`src="/api/attachments/${u1.body[0].id}/download"`);
    const s = await admin.get('/api/search?q=logo&type=attachment');
    expect(s.body.results[0].title).toBe('logo.png');
    expect((await admin.del(`/api/attachments/${u1.body[0].id}`)).status).toBe(200);
    expect((await admin.get(`/api/pages/${p.id}/attachments`)).body).toEqual([]);
  });

  it('댓글 스레드, 해결, 소프트 삭제, 타인 댓글 삭제 금지', async () => {
    const p = (await admin.post('/api/pages', { spaceKey: 'FEAT', title: '댓글 페이지' })).body;
    const c1 = (await admin.post(`/api/pages/${p.id}/comments`, { body: '<p>첫 댓글<script>x</script></p>' })).body;
    expect(c1.body).toBe('<p>첫 댓글</p>');
    const other = await makeUser(admin, app, 'commenter@test.local');
    const c2 = (await other.c.post(`/api/pages/${p.id}/comments`, { body: '<p>답글</p>', parentId: c1.id })).body;
    expect((await other.c.del(`/api/comments/${c1.id}`)).status).toBe(403);
    await admin.post(`/api/comments/${c1.id}/resolve`, { resolved: true });
    await other.c.del(`/api/comments/${c2.id}`);
    const list = (await admin.get(`/api/pages/${p.id}/comments`)).body;
    expect(list.find((c: any) => c.id === c1.id).resolved).toBe(true);
    expect(list.find((c: any) => c.id === c2.id)).toMatchObject({ deleted: true, body: '' });
  });
});

describe('기타', () => {
  it('Confluence tiny link 인코딩/디코딩', () => {
    for (const id of ['98309', '1234567890', '65537']) expect(decodeTinyLink(encodeTinyLink(id))).toBe(id);
  });

  it('감사 로그와 통계는 관리자만', async () => {
    const u = await makeUser(admin, app, 'normal@test.local');
    expect((await u.c.get('/api/admin/audit')).status).toBe(403);
    const audit = await admin.get('/api/admin/audit?action=page.');
    expect(audit.body.length).toBeGreaterThan(0);
    const stats = await admin.get('/api/admin/stats');
    expect(stats.body.pages).toBeGreaterThan(0);
  });

  it('템플릿으로 페이지 생성', async () => {
    const t = (await admin.post('/api/spaces/FEAT/templates', { name: '회의록', body: '<h2>참석자</h2><h2>결정 사항</h2>' })).body;
    const p = (await admin.post('/api/pages', { spaceKey: 'FEAT', title: '2026-12-13 회의', templateId: t.id })).body;
    expect(p.body).toBe('<h2>참석자</h2><h2>결정 사항</h2>');
  });
});
