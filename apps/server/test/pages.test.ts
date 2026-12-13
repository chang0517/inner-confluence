import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { client, makeUser, setup, type Client } from './helpers';

let app: FastifyInstance;
let admin: Client;

beforeAll(async () => {
  ({ app } = await setup());
  admin = client(app);
  await admin.login('admin@test.local', 'admin-password');
});
afterAll(async () => {
  await app.close();
});

describe('공간과 페이지', () => {
  let pageId: string;

  it('공간을 만들고 페이지를 생성한다', async () => {
    const s = await admin.post('/api/spaces', { key: 'dev', name: '개발팀' });
    expect(s.status).toBe(200);
    expect(s.body.key).toBe('DEV');
    const p = await admin.post('/api/pages', { spaceKey: 'DEV', title: '홈', body: '<h1>환영</h1><p>개발팀 위키</p>', labels: ['Team Home'] });
    expect(p.status).toBe(200);
    pageId = p.body.id;
    expect(p.body.version).toBe(1);
    const sp = await admin.get('/api/spaces/DEV');
    expect(sp.body.homepage_id).toBe(pageId);
    const got = await admin.get(`/api/pages/${pageId}`);
    expect(got.body.labels).toEqual(['team-home']);
  });

  it('같은 공간의 중복 제목은 409', async () => {
    const r = await admin.post('/api/pages', { spaceKey: 'DEV', title: '홈' });
    expect(r.status).toBe(409);
  });

  it('XSS 를 저장 단계에서 제거한다', async () => {
    const r = await admin.post('/api/pages', { spaceKey: 'DEV', title: 'xss', body: '<p>a<script>alert(1)</script><img src="x" onerror="alert(1)"></p>' });
    expect(r.body.body).toBe('<p>a<img src="x" /></p>'.replace(' />', ' />'));
  });

  it('형상관리: 수정 → 버전 목록 → diff → 복원', async () => {
    const u1 = await admin.put(`/api/pages/${pageId}`, { body: '<h1>환영</h1><p>개발팀 위키입니다</p>', baseVersion: 1, message: '문구 수정' });
    expect(u1.status).toBe(200);
    expect(u1.body.version).toBe(2);
    const u2 = await admin.put(`/api/pages/${pageId}`, { title: '개발팀 홈', baseVersion: 2 });
    expect(u2.body.version).toBe(3);

    const same = await admin.put(`/api/pages/${pageId}`, { title: '개발팀 홈', baseVersion: 3 });
    expect(same.body.noChange).toBe(true);
    expect(same.body.version).toBe(3);

    const versions = await admin.get(`/api/pages/${pageId}/versions`);
    expect(versions.body.map((v: any) => v.version)).toEqual([3, 2, 1]);
    expect(versions.body[1].message).toBe('문구 수정');

    const diff = await admin.get(`/api/pages/${pageId}/diff?from=1&to=3`);
    expect(diff.body.titleChanged).toBe(true);
    expect(diff.body.stats.addedLines).toBe(1);
    expect(diff.body.text.filter((w: any) => w.type === 'added').map((w: any) => w.value).join('')).toContain('입니다');

    const old = await admin.get(`/api/pages/${pageId}?version=1`);
    expect(old.body.title).toBe('홈');

    const restored = await admin.post(`/api/pages/${pageId}/versions/1/restore`, {});
    expect(restored.body.version).toBe(4);
    expect(restored.body.title).toBe('홈');
    const v4 = await admin.get(`/api/pages/${pageId}/versions/4`);
    expect(v4.body.restored_from).toBe(1);
    expect(v4.body.message).toContain('v1');
  });

  it('동시 편집: 다른 블록은 자동 병합, 같은 블록은 409', async () => {
    const p = await admin.post('/api/pages', { spaceKey: 'DEV', title: '동시편집', body: '<p>A</p><p>B</p><p>C</p>' });
    const id = p.body.id;
    // 사용자 1이 v1 기준으로 A 수정 → v2
    await admin.put(`/api/pages/${id}`, { body: '<p>A1</p><p>B</p><p>C</p>', baseVersion: 1 });
    // 사용자 2가 v1 기준으로 C 수정 → 병합되어 v3
    const merged = await admin.put(`/api/pages/${id}`, { body: '<p>A</p><p>B</p><p>C2</p>', baseVersion: 1 });
    expect(merged.status).toBe(200);
    expect(merged.body.merged).toBe(true);
    expect(merged.body.body.replace(/\n/g, '')).toBe('<p>A1</p><p>B</p><p>C2</p>');
    // 사용자 3이 v1 기준으로 A 수정 → 충돌
    const conflict = await admin.put(`/api/pages/${id}`, { body: '<p>AX</p><p>B</p><p>C</p>', baseVersion: 1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.details.currentVersion).toBe(3);
  });

  it('계층: 하위 페이지, 이동, 순환 방지, 휴지통/복원', async () => {
    const parent = (await admin.post('/api/pages', { spaceKey: 'DEV', title: '가이드' })).body;
    const child = (await admin.post('/api/pages', { spaceKey: 'DEV', title: '설치', parentId: parent.id })).body;
    const grand = (await admin.post('/api/pages', { spaceKey: 'DEV', title: '리눅스 설치', parentId: child.id })).body;

    const tree = await admin.get(`/api/spaces/DEV/tree?parentId=${parent.id}`);
    expect(tree.body.map((t: any) => t.title)).toEqual(['설치']);
    expect(tree.body[0].has_children).toBe(true);

    const cyc = await admin.post(`/api/pages/${parent.id}/move`, { parentId: grand.id });
    expect(cyc.status).toBe(400);

    const mv = await admin.post(`/api/pages/${grand.id}/move`, { parentId: parent.id, position: 0 });
    expect(mv.status).toBe(200);
    const tree2 = await admin.get(`/api/spaces/DEV/tree?parentId=${parent.id}`);
    expect(tree2.body.map((t: any) => t.title)).toEqual(['리눅스 설치', '설치']);

    const page = await admin.get(`/api/pages/${grand.id}`);
    expect(page.body.ancestors.map((a: any) => a.title)).toEqual(['가이드']);

    // 휴지통: 하위 페이지는 상위로 올라간다
    const grandchild = (await admin.post('/api/pages', { spaceKey: 'DEV', title: '설치 하위', parentId: child.id })).body;
    expect((await admin.del(`/api/pages/${child.id}`)).status).toBe(200);
    expect((await admin.get(`/api/pages/${child.id}`)).status).toBe(404);
    expect((await admin.get(`/api/pages/${grandchild.id}`)).body.parentId).toBe(parent.id);
    const trash = await admin.get('/api/spaces/DEV/trash');
    expect(trash.body.map((t: any) => t.title)).toContain('설치');
    expect((await admin.post(`/api/pages/${child.id}/restore`)).status).toBe(200);
    expect((await admin.get(`/api/pages/${child.id}`)).status).toBe(200);
  });

  it('렌더링: 매크로, 페이지 링크, 하위 페이지, 역링크', async () => {
    const target = (await admin.post('/api/pages', { spaceKey: 'DEV', title: '링크 대상', body: '<ic-macro data-name="excerpt"><p>요약입니다</p></ic-macro><p>본문</p>' })).body;
    const src = (
      await admin.post('/api/pages', {
        spaceKey: 'DEV',
        title: '렌더 테스트',
        body:
          '<ic-macro data-name="toc"></ic-macro><h2>소개</h2>' +
          `<ic-macro data-name="info" data-params='{"title":"알림"}'><p>내용 <a data-ic-page="${target.id}">대상</a></p></ic-macro>` +
          `<ic-macro data-name="code" data-params='{"language":"ts"}'>const a = 1 &lt; 2;</ic-macro>` +
          `<ic-macro data-name="excerpt-include" data-params='{"page":"링크 대상"}'></ic-macro>` +
          '<ic-macro data-name="status" data-params=\'{"title":"진행중","colour":"Blue"}\'></ic-macro>' +
          '<ic-macro data-name="children"></ic-macro>',
      })
    ).body;
    await admin.post('/api/pages', { spaceKey: 'DEV', title: '렌더 자식', parentId: src.id });
    const r = await admin.get(`/api/pages/${src.id}?render=true`);
    const html: string = r.body.rendered;
    expect(html).toContain('<nav class="ic-toc"><ul><li><a href="#소개">소개</a></li></ul></nav>');
    expect(html).toContain('ic-panel-info');
    expect(html).toContain(`href="/spaces/DEV/pages/${target.id}"`);
    expect(html).toContain('const a = 1 &lt; 2;');
    expect(html).toContain('요약입니다');
    expect(html).toContain('ic-status-blue');
    expect(html).toContain('렌더 자식');
    const bl = await admin.get(`/api/pages/${target.id}/backlinks`);
    expect(bl.body.map((b: any) => b.title)).toEqual(['렌더 테스트']);
  });

  it('검색: 한국어 부분 일치, 레이블 필터', async () => {
    await admin.post('/api/pages', { spaceKey: 'DEV', title: '배포 절차', body: '<p>쿠버네티스 클러스터에 배포하는 방법</p>', labels: ['ops'] });
    const r = await admin.get(`/api/search?q=${encodeURIComponent('쿠버네티스')}`);
    expect(r.body.results[0].title).toBe('배포 절차');
    const r2 = await admin.get(`/api/search?q=${encodeURIComponent('배포')}&labels=ops`);
    expect(r2.body.total).toBe(1);
    const r3 = await admin.get(`/api/search?q=${encodeURIComponent('배포')}&labels=none`);
    expect(r3.body.total).toBe(0);
  });
});

describe('권한', () => {
  it('비공개 공간, 역할, 페이지 제한', async () => {
    const alice = await makeUser(admin, app, 'alice@test.local');
    const bob = await makeUser(admin, app, 'bob@test.local');
    const s = await alice.c.post('/api/spaces', { key: 'SEC', name: '보안', defaultAccess: 'private' });
    expect(s.status).toBe(200);
    const p = (await alice.c.post('/api/pages', { spaceKey: 'SEC', title: '비밀', body: '<p>기밀 문서</p>' })).body;

    // bob 은 공간 권한이 없어 볼 수 없다 (존재 자체를 숨김)
    expect((await bob.c.get(`/api/pages/${p.id}`)).status).toBe(404);
    expect((await bob.c.get(`/api/search?q=${encodeURIComponent('기밀')}`)).body.total).toBe(0);
    expect((await bob.c.get('/api/spaces')).body.some((x: any) => x.key === 'SEC')).toBe(false);

    // viewer 권한 부여
    await alice.c.put('/api/spaces/SEC/permissions', {
      permissions: [
        { principalType: 'user', principalId: alice.id, role: 'admin' },
        { principalType: 'user', principalId: bob.id, role: 'viewer' },
      ],
    });
    expect((await bob.c.get(`/api/pages/${p.id}`)).status).toBe(200);
    expect((await bob.c.put(`/api/pages/${p.id}`, { body: '<p>x</p>', baseVersion: 1 })).status).toBe(403);
    expect((await bob.c.post(`/api/pages/${p.id}/comments`, { body: '<p>c</p>' })).status).toBe(403);

    // 하위 페이지에 상속되는 보기 제한
    const child = (await alice.c.post('/api/pages', { spaceKey: 'SEC', title: '하위', parentId: p.id })).body;
    expect((await bob.c.get(`/api/pages/${child.id}`)).status).toBe(200);
    await alice.c.put(`/api/pages/${p.id}/restrictions`, { view: [{ principalType: 'user', principalId: alice.id }] });
    expect((await bob.c.get(`/api/pages/${p.id}`)).status).toBe(404);
    expect((await bob.c.get(`/api/pages/${child.id}`)).status).toBe(404);
    expect((await bob.c.get('/api/spaces/SEC/tree')).body.length).toBe(0);
    expect((await alice.c.get(`/api/pages/${child.id}`)).status).toBe(200);

    // 그룹 기반 권한
    const g = (await admin.post('/api/admin/groups', { name: '보안팀' })).body;
    await admin.put(`/api/admin/groups/${g.id}/members`, { add: [bob.id] });
    await alice.c.put(`/api/pages/${p.id}/restrictions`, { view: [{ principalType: 'group', principalId: g.id }] });
    expect((await bob.c.get(`/api/pages/${child.id}`)).status).toBe(200);
  });

  it('익명 사용자는 401, CSRF 헤더 없는 쿠키 요청은 403', async () => {
    const anon = client(app);
    expect((await anon.post('/api/spaces', { key: 'X1', name: 'x' })).status).toBe(401);
    const res = await app.inject({ method: 'POST', url: '/api/spaces', payload: { key: 'X2', name: 'x' }, headers: { cookie: 'ic_session=whatever' } });
    expect(res.statusCode).toBe(403);
  });

  it('API 토큰 인증', async () => {
    const t = await admin.post('/api/auth/tokens', { name: 'migrator' });
    expect(t.body.token).toMatch(/^ic_/);
    const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${t.body.token}` } });
    expect(res.json().user.isAdmin).toBe(true);
    const bad = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: 'Bearer ic_wrong' } });
    expect(bad.statusCode).toBe(401);
  });
});
