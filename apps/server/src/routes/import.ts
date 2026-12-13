import type { FastifyInstance } from 'fastify';
import { findAll, parse as parseHtml, serialize, sanitizeStorage } from '@ic/storage-format';
import type { AppCtx } from '../context';
import { audit } from '../audit';
import { badRequest, notFound } from '../errors';
import { createPage, loadPage, normalizeLabels, spaceByKey, updatePage } from '../services/pages';
import { mapGet, mapPut } from '../services/legacy';
import { storeAttachment } from './attachments';
import { createSpace } from './spaces';
import { requireAdmin } from './users';
import { parse, z } from './util';

/**
 * 이관 전용 API (시스템 관리자 전용). 모든 엔드포인트는 멱등적이며 legacy_map 으로 원본 ID와 신규 ID를 연결한다.
 * 재실행 시 이미 들어간 항목은 건너뛰거나(버전) 갱신한다. → 증분(delta) 이관과 중단 후 재개가 가능하다.
 */
export function importRoutes(app: FastifyInstance, ctx: AppCtx) {
  const SOURCE = z.string().min(1).max(50).default('confluence');

  const userIdOf = async (source: string, legacyUserId?: string | null) => {
    if (!legacyUserId) return null;
    return (await mapGet(ctx.db.pool, source, 'user', legacyUserId))?.new_id ?? null;
  };

  app.post('/api/admin/import/user', async (req) => {
    requireAdmin(req.actor);
    const b = parse(
      z.object({ source: SOURCE, legacyId: z.string(), email: z.string().optional(), displayName: z.string(), active: z.boolean().default(true) }),
      req.body,
    );
    const email = b.email && b.email.includes('@') ? b.email : `${b.legacyId.replace(/[^a-zA-Z0-9._-]/g, '_')}@migrated.invalid`;
    const u = await ctx.db.one(
      `insert into users(email, display_name, is_active) values ($1,$2,$3)
       on conflict (lower(email)) do update set display_name = case when users.password_hash is null then excluded.display_name else users.display_name end
       returning id`,
      [email, b.displayName, b.active],
    );
    await mapPut(ctx.db.pool, b.source, 'user', b.legacyId, u.id, { email });
    return { id: u.id };
  });

  app.post('/api/admin/import/group', async (req) => {
    requireAdmin(req.actor);
    const b = parse(z.object({ source: SOURCE, name: z.string(), memberLegacyIds: z.array(z.string()).default([]) }), req.body);
    const g = await ctx.db.one(`insert into groups(name) values ($1) on conflict (lower(name)) do update set name = excluded.name returning id`, [b.name]);
    for (const m of b.memberLegacyIds) {
      const uid = await userIdOf(b.source, m);
      if (uid) await ctx.db.query('insert into group_members(group_id, user_id) values ($1,$2) on conflict do nothing', [g.id, uid]);
    }
    await mapPut(ctx.db.pool, b.source, 'group', b.name.toLowerCase(), g.id);
    return { id: g.id };
  });

  app.post('/api/admin/import/space', async (req) => {
    requireAdmin(req.actor);
    const perm = z.object({
      principalType: z.enum(['user', 'group', 'all_users', 'anonymous']),
      principalLegacyId: z.string().optional(),
      role: z.enum(['viewer', 'commenter', 'editor', 'admin']),
    });
    const b = parse(
      z.object({
        source: SOURCE,
        legacyId: z.string(),
        key: z.string().min(1).max(64),
        name: z.string(),
        description: z.string().default(''),
        isPersonal: z.boolean().default(false),
        archived: z.boolean().default(false),
        permissions: z.array(perm).optional(),
      }),
      req.body,
    );
    let space = await spaceByKey(ctx.db.pool, b.key);
    if (!space) {
      space = await createSpace(ctx, null, { key: b.key, name: b.name, description: b.description, isPersonal: b.isPersonal, defaultAccess: b.permissions ? 'private' : 'all_users' });
    } else {
      await ctx.db.query('update spaces set name = $2, description = $3 where id = $1', [space.id, b.name, b.description]);
    }
    await ctx.db.query('update spaces set archived = $2 where id = $1', [space.id, b.archived]);
    if (b.permissions) {
      await ctx.db.query('delete from space_permissions where space_id = $1', [space.id]);
      for (const p of b.permissions) {
        let pid: string | null = null;
        if (p.principalType === 'user') pid = await userIdOf(b.source, p.principalLegacyId);
        if (p.principalType === 'group') pid = (await mapGet(ctx.db.pool, b.source, 'group', (p.principalLegacyId ?? '').toLowerCase()))?.new_id ?? null;
        if ((p.principalType === 'user' || p.principalType === 'group') && !pid) continue;
        await ctx.db.query(
          `insert into space_permissions(space_id, principal_type, principal_id, role) values ($1,$2,$3,$4)
           on conflict (space_id, principal_type, coalesce(principal_id, '00000000-0000-0000-0000-000000000000'::uuid))
           do update set role = case when ic_role_rank(excluded.role) > ic_role_rank(space_permissions.role) then excluded.role else space_permissions.role end`,
          [space.id, p.principalType, pid, p.role],
        );
      }
    }
    await mapPut(ctx.db.pool, b.source, 'space', b.legacyId, space.id, { key: space.key });
    return { id: space.id, key: space.key };
  });

  const version = z.object({
    version: z.number().int().positive(),
    title: z.string(),
    body: z.string(),
    authorLegacyId: z.string().nullable().optional(),
    createdAt: z.string(),
    message: z.string().default(''),
    minorEdit: z.boolean().default(false),
  });

  app.post('/api/admin/import/page', async (req) => {
    requireAdmin(req.actor);
    const b = parse(
      z.object({
        source: SOURCE,
        legacyId: z.string(),
        spaceKey: z.string(),
        legacyParentId: z.string().nullable().optional(),
        position: z.number().int().optional(),
        labels: z.array(z.string()).default([]),
        isHomepage: z.boolean().default(false),
        /** 오래된 순서로 정렬된 버전 목록. 이미 반영된 버전은 건너뛴다. */
        versions: z.array(version).min(1),
        restrictions: z
          .array(z.object({ kind: z.enum(['view', 'edit']), principalType: z.enum(['user', 'group']), principalLegacyId: z.string() }))
          .optional(),
      }),
      req.body,
    );
    const space = await spaceByKey(ctx.db.pool, b.spaceKey);
    if (!space) throw notFound(`공간 ${b.spaceKey} 이 없습니다. 공간을 먼저 이관하세요.`);
    const parentMap = b.legacyParentId ? await mapGet(ctx.db.pool, b.source, 'page', b.legacyParentId) : null;
    const parentId = parentMap?.new_id ?? null;
    const versions = [...b.versions].sort((x, y) => x.version - y.version);
    const existing = await mapGet(ctx.db.pool, b.source, 'page', b.legacyId);
    let pageId = existing?.new_id ?? null;
    let lastLegacy = Number(existing?.extra?.lastLegacyVersion ?? 0);
    if (pageId && !(await loadPage(ctx.db.pool, pageId))) {
      pageId = null; // 삭제된 경우 재생성
      lastLegacy = 0;
    }

    const uniqueTitle = async (title: string, selfId: string | null) => {
      let t = title;
      for (let i = 2; i < 100; i++) {
        const clash = await ctx.db.one(`select id from pages where space_id = $1 and lower(title) = lower($2) and status = 'current' and id is distinct from $3`, [
          space.id,
          t,
          selfId,
        ]);
        if (!clash) return t;
        t = `${title} (${i})`;
      }
      return `${title} (${Date.now()})`;
    };

    let created = 0;
    for (const v of versions) {
      if (v.version <= lastLegacy) continue;
      const authorId = await userIdOf(b.source, v.authorLegacyId);
      if (!pageId) {
        const p = await createPage(
          ctx,
          req.actor,
          { spaceKey: space.key, parentId, title: await uniqueTitle(v.title, null), body: v.body, message: v.message, position: b.position },
          { authorId, createdAt: v.createdAt, skipPermission: true, skipEvents: true },
        );
        pageId = p.id;
      } else {
        const cur = await loadPage(ctx.db.pool, pageId);
        await updatePage(
          ctx,
          req.actor,
          pageId,
          { title: await uniqueTitle(v.title, pageId), body: v.body, baseVersion: cur!.current_version, message: v.message, minorEdit: v.minorEdit },
          { authorId, createdAt: v.createdAt, skipPermission: true, skipEvents: true },
        );
      }
      lastLegacy = v.version;
      created++;
      await mapPut(ctx.db.pool, b.source, 'page', b.legacyId, pageId!, {
        lastLegacyVersion: lastLegacy,
        spaceKey: space.key,
        pendingParent: b.legacyParentId && !parentId ? b.legacyParentId : null,
      });
    }
    // 메타데이터는 매번 최신으로 동기화
    await ctx.db.tx(async (c) => {
      if (parentId) await c.query('update pages set parent_id = $2 where id = $1', [pageId, parentId]);
      if (b.position !== undefined) await c.query('update pages set position = $2 where id = $1', [pageId, b.position]);
      await c.query('delete from labels where page_id = $1', [pageId]);
      for (const l of normalizeLabels(b.labels)) await c.query('insert into labels(page_id, name) values ($1,$2) on conflict do nothing', [pageId, l]);
      if (b.isHomepage) await c.query('update spaces set homepage_id = $1 where id = $2', [pageId, space.id]);
      if (b.restrictions) {
        await c.query('delete from page_restrictions where page_id = $1', [pageId]);
        for (const r of b.restrictions) {
          const pid =
            r.principalType === 'user'
              ? (await mapGet(c, b.source, 'user', r.principalLegacyId))?.new_id
              : (await mapGet(c, b.source, 'group', r.principalLegacyId.toLowerCase()))?.new_id;
          if (pid) {
            await c.query('insert into page_restrictions(page_id, kind, principal_type, principal_id) values ($1,$2,$3,$4) on conflict do nothing', [
              pageId,
              r.kind,
              r.principalType,
              pid,
            ]);
          }
        }
      }
    });
    return { id: pageId, versionsImported: created, skipped: versions.length - created };
  });

  app.post('/api/admin/import/comment', async (req) => {
    requireAdmin(req.actor);
    const b = parse(
      z.object({
        source: SOURCE,
        legacyId: z.string(),
        legacyPageId: z.string(),
        legacyParentId: z.string().nullable().optional(),
        body: z.string(),
        authorLegacyId: z.string().nullable().optional(),
        createdAt: z.string(),
        updatedAt: z.string().optional(),
        inlineText: z.string().nullable().optional(),
        resolved: z.boolean().default(false),
      }),
      req.body,
    );
    const page = await mapGet(ctx.db.pool, b.source, 'page', b.legacyPageId);
    if (!page) throw badRequest(`원본 페이지 ${b.legacyPageId} 가 아직 이관되지 않았습니다.`);
    const parent = b.legacyParentId ? await mapGet(ctx.db.pool, b.source, 'comment', b.legacyParentId) : null;
    const existing = await mapGet(ctx.db.pool, b.source, 'comment', b.legacyId);
    const authorId = await userIdOf(b.source, b.authorLegacyId);
    if (existing) {
      await ctx.db.query('update comments set body = $2, resolved = $3, updated_at = $4 where id = $1', [existing.new_id, sanitizeStorage(b.body), b.resolved, b.updatedAt ?? b.createdAt]);
      return { id: existing.new_id, updated: true };
    }
    const c = await ctx.db.one(
      `insert into comments(page_id, parent_id, body, author_id, created_at, updated_at, inline_text, resolved) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [page.new_id, parent?.new_id ?? null, sanitizeStorage(b.body), authorId, b.createdAt, b.updatedAt ?? b.createdAt, b.inlineText ?? null, b.resolved],
    );
    await mapPut(ctx.db.pool, b.source, 'comment', b.legacyId, c.id);
    return { id: c.id, updated: false };
  });

  /** multipart: 필드(meta JSON 문자열) + file */
  app.post('/api/admin/import/attachment', async (req) => {
    requireAdmin(req.actor);
    let meta: any = null;
    let data: Buffer | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'field' && part.fieldname === 'meta') meta = JSON.parse(String(part.value));
      else if (part.type === 'file') data = await part.toBuffer();
    }
    const b = parse(
      z.object({
        source: SOURCE,
        legacyId: z.string(),
        legacyPageId: z.string(),
        fileName: z.string(),
        mediaType: z.string().default('application/octet-stream'),
        version: z.number().int().positive().default(1),
        createdAt: z.string(),
        authorLegacyId: z.string().nullable().optional(),
        comment: z.string().default(''),
      }),
      meta,
    );
    if (!data) throw badRequest('파일이 없습니다.');
    const page = await mapGet(ctx.db.pool, b.source, 'page', b.legacyPageId);
    if (!page) throw badRequest(`원본 페이지 ${b.legacyPageId} 가 아직 이관되지 않았습니다.`);
    const key = `${b.legacyId}@${b.version}`;
    const done = await mapGet(ctx.db.pool, b.source, 'attachment_version', key);
    if (done) return { id: done.new_id, skipped: true };
    const att = await storeAttachment(
      ctx,
      req.actor,
      page.new_id,
      { fileName: b.fileName, mediaType: b.mediaType, data, comment: b.comment },
      { authorId: await userIdOf(b.source, b.authorLegacyId), createdAt: b.createdAt, skipEvents: true },
    );
    await mapPut(ctx.db.pool, b.source, 'attachment', b.legacyId, att.id);
    await mapPut(ctx.db.pool, b.source, 'attachment_version', key, att.id, { sha256: att.sha256 });
    return { id: att.id, skipped: false, sha256: att.sha256 };
  });

  /**
   * 공간 단위 후처리:
   *  1) 부모가 늦게 들어온 페이지의 계층 복원
   *  2) 원본 ID 링크(data-ic-legacy-page) 및 제목 링크(data-ic-title) → data-ic-page 로 치환 (모든 버전)
   *  3) 결과 리포트 (미해결 링크, 누락 부모)
   */
  app.post('/api/admin/import/finalize', async (req) => {
    requireAdmin(req.actor);
    const b = parse(z.object({ source: SOURCE, spaceKey: z.string() }), req.body);
    const space = await spaceByKey(ctx.db.pool, b.spaceKey);
    if (!space) throw notFound();

    let parentsFixed = 0;
    const pending = await ctx.db.query(
      `select legacy_id, new_id, extra from legacy_map where source = $1 and entity = 'page' and extra->>'spaceKey' = $2 and extra->>'pendingParent' is not null`,
      [b.source, space.key],
    );
    for (const row of pending) {
      const parent = await mapGet(ctx.db.pool, b.source, 'page', row.extra.pendingParent);
      if (parent) {
        await ctx.db.query('update pages set parent_id = $2 where id = $1', [row.new_id, parent.new_id]);
        await mapPut(ctx.db.pool, b.source, 'page', row.legacy_id, row.new_id, { pendingParent: null });
        parentsFixed++;
      }
    }

    const legacyIndex = new Map<string, string>(
      (await ctx.db.query(`select legacy_id, new_id from legacy_map where source = $1 and entity = 'page'`, [b.source])).map((r: any) => [r.legacy_id, r.new_id]),
    );
    const titleIndex = new Map<string, string>(
      (await ctx.db.query(`select upper(s.key) || ':' || lower(p.title) as k, p.id from pages p join spaces s on s.id = p.space_id where p.status = 'current'`)).map(
        (r: any) => [r.k, r.id],
      ),
    );
    const unresolved: { pageId: string; target: string }[] = [];
    const rewrite = (pageId: string, html: string): string | null => {
      if (!html.includes('data-ic-legacy-page') && !html.includes('data-ic-title') && !html.includes('data-ic-attachment-')) return null;
      const doc = parseHtml(html);
      let changed = false;
      for (const el of findAll(doc, (e) => e.name === 'a' || e.name === 'img')) {
        const a = el.attribs;
        let target: string | undefined;
        if (a['data-ic-legacy-page']) {
          target = legacyIndex.get(a['data-ic-legacy-page']);
          if (target) {
            delete a['data-ic-legacy-page'];
          } else unresolved.push({ pageId, target: `legacy:${a['data-ic-legacy-page']}` });
        } else if (a['data-ic-title']) {
          target = titleIndex.get(`${(a['data-ic-space'] || space.key).toUpperCase()}:${a['data-ic-title'].toLowerCase()}`);
          if (target) {
            delete a['data-ic-title'];
            delete a['data-ic-space'];
          } else unresolved.push({ pageId, target: `${a['data-ic-space'] || space.key}:${a['data-ic-title']}` });
        }
        if (target) {
          a['data-ic-page'] = target;
          changed = true;
        }
        if (a['data-ic-attachment-title']) {
          const owner = titleIndex.get(`${(a['data-ic-space'] || space.key).toUpperCase()}:${a['data-ic-attachment-title'].toLowerCase()}`);
          if (owner) {
            a['data-ic-attachment-page'] = owner;
            delete a['data-ic-attachment-title'];
            delete a['data-ic-space'];
            changed = true;
          } else unresolved.push({ pageId, target: `attachment:${a['data-ic-attachment-title']}/${a['data-ic-attachment']}` });
        }
        if (a['data-ic-attachment-page'] && legacyIndex.has(a['data-ic-attachment-page'])) {
          a['data-ic-attachment-page'] = legacyIndex.get(a['data-ic-attachment-page'])!;
          changed = true;
        }
      }
      return changed ? serialize(doc) : null;
    };

    let linksRewritten = 0;
    const pages = await ctx.db.query(`select id from pages where space_id = $1`, [space.id]);
    for (const { id } of pages) {
      await ctx.db.tx(async (c) => {
        const versions = (await c.query('select version, body from page_versions where page_id = $1', [id])).rows;
        for (const v of versions) {
          const nb = rewrite(id, v.body);
          if (nb !== null) {
            await c.query('update page_versions set body = $3 where page_id = $1 and version = $2', [id, v.version, nb]);
            linksRewritten++;
          }
        }
        const cur = (await c.query('select body from pages where id = $1', [id])).rows[0];
        const nb = rewrite(id, cur.body);
        if (nb !== null) {
          await c.query('update pages set body = $2 where id = $1', [id, nb]);
          const targets = findAll(parseHtml(nb), (e) => !!e.attribs['data-ic-page']).map((e) => e.attribs['data-ic-page']);
          if (targets.length) {
            await c.query(`insert into page_links(from_page_id, to_page_id) select $1, id from pages where id = any($2::uuid[]) and id <> $1 on conflict do nothing`, [
              id,
              targets,
            ]);
          }
        }
      });
    }
    // 이관 결과 리포트
    const stats = await ctx.db.one(
      `select (select count(*)::int from pages where space_id = $1 and status = 'current') as pages,
              (select count(*)::int from page_versions v join pages p on p.id = v.page_id where p.space_id = $1) as versions,
              (select count(*)::int from attachments a join pages p on p.id = a.page_id where p.space_id = $1 and not a.deleted) as attachments,
              (select count(*)::int from comments c join pages p on p.id = c.page_id where p.space_id = $1) as comments`,
      [space.id],
    );
    const uniqueUnresolved = [...new Map(unresolved.map((u) => [`${u.pageId}|${u.target}`, u])).values()];
    await audit(ctx.db, req.actor, 'import.finalize', { type: 'space', id: space.id }, { parentsFixed, linksRewritten, unresolved: uniqueUnresolved.length });
    return { space: space.key, parentsFixed, linksRewritten, unresolvedLinks: uniqueUnresolved.slice(0, 1000), unresolvedCount: uniqueUnresolved.length, stats };
  });

  app.get('/api/admin/import/map', async (req) => {
    requireAdmin(req.actor);
    const q = parse(z.object({ source: SOURCE, entity: z.string(), legacyId: z.string() }), req.query);
    const r = await mapGet(ctx.db.pool, q.source, q.entity, q.legacyId);
    if (!r) throw notFound();
    return r;
  });
}
