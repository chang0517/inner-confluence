import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { requireUser } from '../auth';
import { audit } from '../audit';
import { notFound } from '../errors';
import { pageAccess, requirePage, requireSpaceRole } from '../permissions';
import {
  ancestors,
  backlinks,
  createPage,
  diffVersions,
  getVersion,
  listVersions,
  loadPage,
  movePage,
  normalizeLabels,
  purgePage,
  restoreFromTrash,
  restoreVersion,
  spaceByKey,
  trashPage,
  updatePage,
} from '../services/pages';
import { renderPageBody } from '../services/render';
import { parse, z } from './util';

const idParam = z.object({ id: z.string().uuid() });

export function pageRoutes(app: FastifyInstance, ctx: AppCtx) {
  app.post('/api/pages', async (req) => {
    requireUser(req.actor);
    const b = parse(
      z.object({
        spaceKey: z.string(),
        parentId: z.string().uuid().nullable().optional(),
        title: z.string(),
        body: z.string().max(5_000_000).optional(),
        message: z.string().max(500).optional(),
        labels: z.array(z.string()).optional(),
        templateId: z.string().uuid().optional(),
      }),
      req.body,
    );
    let body = b.body;
    if (b.templateId && body === undefined) body = (await ctx.db.one('select body from templates where id = $1', [b.templateId]))?.body;
    const p = await createPage(ctx, req.actor, { ...b, body });
    return serializePage(p);
  });

  /** 페이지 조회. render=true 면 매크로/링크가 해석된 HTML 포함 */
  app.get('/api/pages/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ render: z.coerce.boolean().optional(), version: z.coerce.number().int().optional() }), req.query);
    const acc = await requirePage(ctx.db, id, req.actor, 'view');
    const p = await loadPage(ctx.db.pool, id);
    if (!p || p.status !== 'current') throw notFound('페이지를 찾을 수 없습니다.');
    let body = p.body;
    let title = p.title;
    if (q.version && q.version !== p.current_version) {
      const v = await getVersion(ctx, req.actor, id, q.version);
      body = v.body;
      title = v.title;
    }
    const [labels, crumbs, people, watching, favorite, restrictions] = await Promise.all([
      ctx.db.query<{ name: string }>('select name from labels where page_id = $1 order by name', [id]),
      ancestors(ctx.db.pool, id),
      ctx.db.query('select id, display_name from users where id = any($1::uuid[])', [[p.created_by, p.updated_by].filter(Boolean)]),
      req.actor.id ? ctx.db.one('select 1 from watches where user_id = $1 and page_id = $2', [req.actor.id, id]) : null,
      req.actor.id ? ctx.db.one('select 1 from favorites where user_id = $1 and page_id = $2', [req.actor.id, id]) : null,
      ctx.db.query('select kind, count(*)::int as n from page_restrictions where page_id = $1 group by kind', [id]),
    ]);
    const name = (uid: string | null) => people.find((u: any) => u.id === uid)?.display_name ?? null;
    const rendered = q.render ? await renderPageBody(ctx, req.actor, p, body) : undefined;
    return {
      ...serializePage({ ...p, body, title }),
      viewingVersion: q.version ?? p.current_version,
      createdByName: name(p.created_by),
      updatedByName: name(p.updated_by),
      labels: labels.map((l) => l.name),
      ancestors: crumbs,
      watching: !!watching,
      favorite: !!favorite,
      restricted: { view: restrictions.some((r: any) => r.kind === 'view'), edit: restrictions.some((r: any) => r.kind === 'edit') },
      permissions: { canEdit: acc.canEdit, canComment: acc.canComment, canAdmin: acc.canAdmin },
      rendered: rendered?.html,
      headings: rendered?.headings,
      unknownMacros: rendered?.unknownMacros,
    };
  });

  /** 미리보기 렌더링 (편집기) */
  app.post('/api/pages/:id/preview', async (req) => {
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    const b = parse(z.object({ body: z.string() }), req.body);
    const p = await loadPage(ctx.db.pool, id);
    const r = await renderPageBody(ctx, req.actor, p!, b.body);
    return { html: r.html, headings: r.headings };
  });

  app.put('/api/pages/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({
        title: z.string().optional(),
        body: z.string().max(5_000_000).optional(),
        baseVersion: z.number().int().positive(),
        message: z.string().max(500).optional(),
        minorEdit: z.boolean().optional(),
      }),
      req.body,
    );
    const r = await updatePage(ctx, req.actor, id, b);
    return { ...serializePage(r.page), merged: r.merged, noChange: r.noChange };
  });

  app.post('/api/pages/:id/move', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ parentId: z.string().uuid().nullable(), position: z.number().int().min(0).optional() }), req.body);
    return serializePage(await movePage(ctx, req.actor, id, b));
  });

  app.post('/api/pages/:id/copy', async (req) => {
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    const b = parse(z.object({ title: z.string(), spaceKey: z.string().optional(), parentId: z.string().uuid().nullable().optional() }), req.body);
    const src = await loadPage(ctx.db.pool, id);
    const labels = (await ctx.db.query('select name from labels where page_id = $1', [id])).map((r: any) => r.name);
    const p = await createPage(ctx, req.actor, {
      spaceKey: b.spaceKey ?? src!.space_key,
      parentId: b.parentId === undefined ? src!.parent_id : b.parentId,
      title: b.title,
      body: src!.body,
      labels,
      message: `"${src!.title}" 에서 복사`,
    });
    return serializePage(p);
  });

  app.delete('/api/pages/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await trashPage(ctx, req.actor, id);
    return { ok: true };
  });
  app.post('/api/pages/:id/restore', async (req) => {
    const { id } = parse(idParam, req.params);
    await restoreFromTrash(ctx, req.actor, id);
    return { ok: true };
  });
  app.delete('/api/pages/:id/purge', async (req) => {
    const { id } = parse(idParam, req.params);
    await purgePage(ctx, req.actor, id);
    return { ok: true };
  });

  // ------------------------------------------------------------ 형상관리(버전)
  app.get('/api/pages/:id/versions', async (req) => {
    const { id } = parse(idParam, req.params);
    return listVersions(ctx, req.actor, id);
  });
  app.get('/api/pages/:id/versions/:version', async (req) => {
    const p = parse(z.object({ id: z.string().uuid(), version: z.coerce.number().int().positive() }), req.params);
    const q = parse(z.object({ render: z.coerce.boolean().optional() }), req.query);
    const v = await getVersion(ctx, req.actor, p.id, p.version);
    if (!q.render) return v;
    const page = await loadPage(ctx.db.pool, p.id);
    return { ...v, rendered: (await renderPageBody(ctx, req.actor, { ...page!, title: v.title }, v.body)).html };
  });
  app.get('/api/pages/:id/diff', async (req) => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ from: z.coerce.number().int().positive(), to: z.coerce.number().int().positive() }), req.query);
    return diffVersions(ctx, req.actor, id, q.from, q.to);
  });
  app.post('/api/pages/:id/versions/:version/restore', async (req) => {
    const p = parse(z.object({ id: z.string().uuid(), version: z.coerce.number().int().positive() }), req.params);
    const b = parse(z.object({ message: z.string().max(500).optional() }), req.body ?? {});
    return serializePage(await restoreVersion(ctx, req.actor, p.id, p.version, b.message));
  });

  // ------------------------------------------------------------ 초안(자동 저장)
  app.get('/api/pages/:id/draft', async (req) => {
    requireUser(req.actor);
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'edit');
    return (await ctx.db.one('select title, body, base_version, updated_at from page_drafts where page_id = $1 and user_id = $2', [id, req.actor.id])) ?? null;
  });
  app.put('/api/pages/:id/draft', async (req) => {
    requireUser(req.actor);
    const { id } = parse(idParam, req.params);
    const acc = await requirePage(ctx.db, id, req.actor, 'edit');
    const b = parse(z.object({ title: z.string(), body: z.string().max(5_000_000), baseVersion: z.number().int() }), req.body);
    await ctx.db.query(
      `insert into page_drafts(page_id, space_id, user_id, title, body, base_version) values ($1,$2,$3,$4,$5,$6)
       on conflict (page_id, user_id) where page_id is not null do update set title = excluded.title, body = excluded.body, base_version = excluded.base_version, updated_at = now()`,
      [id, acc.spaceId, req.actor.id, b.title, b.body, b.baseVersion],
    );
    return { ok: true };
  });
  app.delete('/api/pages/:id/draft', async (req) => {
    requireUser(req.actor);
    const { id } = parse(idParam, req.params);
    await ctx.db.query('delete from page_drafts where page_id = $1 and user_id = $2', [id, req.actor.id]);
    return { ok: true };
  });

  // ------------------------------------------------------------ 레이블/감시/즐겨찾기/역링크
  app.put('/api/pages/:id/labels', async (req) => {
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'edit');
    const b = parse(z.object({ labels: z.array(z.string()) }), req.body);
    const labels = normalizeLabels(b.labels);
    await ctx.db.tx(async (c) => {
      await c.query('delete from labels where page_id = $1', [id]);
      for (const l of labels) await c.query('insert into labels(page_id, name) values ($1,$2)', [id, l]);
    });
    return { labels };
  });
  app.get('/api/labels', async (req) => {
    const q = parse(z.object({ q: z.string().optional() }), req.query);
    return ctx.db.query(`select name, count(*)::int as count from labels where ($1::text is null or name like $1 || '%') group by name order by count desc limit 50`, [
      q.q?.toLowerCase() || null,
    ]);
  });

  app.post('/api/pages/:id/watch', async (req) => {
    requireUser(req.actor);
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    const b = parse(z.object({ watch: z.boolean() }), req.body);
    if (b.watch) await ctx.db.query('insert into watches(user_id, page_id) values ($1,$2) on conflict do nothing', [req.actor.id, id]);
    else await ctx.db.query('delete from watches where user_id = $1 and page_id = $2', [req.actor.id, id]);
    return { watching: b.watch };
  });
  app.post('/api/pages/:id/favorite', async (req) => {
    requireUser(req.actor);
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    const b = parse(z.object({ favorite: z.boolean() }), req.body);
    if (b.favorite) await ctx.db.query('insert into favorites(user_id, page_id) values ($1,$2) on conflict do nothing', [req.actor.id, id]);
    else await ctx.db.query('delete from favorites where user_id = $1 and page_id = $2', [req.actor.id, id]);
    return { favorite: b.favorite };
  });
  app.get('/api/me/favorites', async (req) => {
    requireUser(req.actor);
    return ctx.db.query(
      `select p.id, p.title, s.key as space_key, p.updated_at from favorites f join pages p on p.id = f.page_id join spaces s on s.id = p.space_id
       where f.user_id = $1 and p.status = 'current' order by f.created_at desc`,
      [req.actor.id],
    );
  });
  app.get('/api/me/recent', async (req) => {
    requireUser(req.actor);
    return ctx.db.query(
      `select distinct on (p.id) p.id, p.title, s.key as space_key, v.created_at from page_versions v join pages p on p.id = v.page_id join spaces s on s.id = p.space_id
       where v.author_id = $1 and p.status = 'current' order by p.id, v.created_at desc`,
      [req.actor.id],
    ).then((rows) => rows.sort((a: any, b: any) => +new Date(b.created_at) - +new Date(a.created_at)).slice(0, 30));
  });
  app.get('/api/pages/:id/backlinks', async (req) => {
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    return backlinks(ctx, req.actor, id);
  });

  // ------------------------------------------------------------ 페이지 제한(권한)
  app.get('/api/pages/:id/restrictions', async (req) => {
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    return ctx.db.query(
      `select r.kind, r.principal_type, r.principal_id, coalesce(u.display_name, g.name) as principal_name
       from page_restrictions r left join users u on r.principal_type = 'user' and u.id = r.principal_id
       left join groups g on r.principal_type = 'group' and g.id = r.principal_id where r.page_id = $1`,
      [id],
    );
  });
  app.put('/api/pages/:id/restrictions', async (req) => {
    const { id } = parse(idParam, req.params);
    await requirePage(ctx.db, id, req.actor, 'edit');
    const entry = z.object({ principalType: z.enum(['user', 'group']), principalId: z.string().uuid() });
    const b = parse(z.object({ view: z.array(entry).default([]), edit: z.array(entry).default([]) }), req.body);
    // 설정하는 본인은 항상 포함시켜 잠금을 방지
    const me = { principalType: 'user' as const, principalId: req.actor.id! };
    const withMe = (list: typeof b.view) => (list.length && !list.some((e) => e.principalType === 'user' && e.principalId === me.principalId) ? [...list, me] : list);
    await ctx.db.tx(async (c) => {
      await c.query('delete from page_restrictions where page_id = $1', [id]);
      for (const [kind, list] of [['view', withMe(b.view)], ['edit', withMe(b.edit)]] as const) {
        for (const e of list) {
          await c.query('insert into page_restrictions(page_id, kind, principal_type, principal_id) values ($1,$2,$3,$4) on conflict do nothing', [
            id,
            kind,
            e.principalType,
            e.principalId,
          ]);
        }
      }
    });
    await audit(ctx.db, req.actor, 'page.restrictions', { type: 'page', id }, b);
    return { ok: true };
  });

  app.get('/api/pages/:id/access', async (req) => {
    const { id } = parse(idParam, req.params);
    const acc = await pageAccess(ctx.db, id, req.actor);
    if (!acc?.canView) throw notFound();
    return acc;
  });

  // 공간 키 + 제목으로 찾기 (위키 링크, 구 URL 대응)
  app.get('/api/spaces/:key/pages/by-title', async (req) => {
    const key = (req.params as any).key as string;
    const q = parse(z.object({ title: z.string() }), req.query);
    const s = await spaceByKey(ctx.db.pool, key);
    if (!s) throw notFound();
    await requireSpaceRole(ctx.db, s.id, req.actor, 'viewer');
    const p = await ctx.db.one(`select id from pages where space_id = $1 and lower(title) = lower($2) and status = 'current'`, [s.id, q.title]);
    if (!p) throw notFound();
    await requirePage(ctx.db, p.id, req.actor, 'view');
    return { id: p.id };
  });
}

export function serializePage(p: any) {
  return {
    id: p.id,
    spaceId: p.space_id,
    spaceKey: p.space_key,
    parentId: p.parent_id,
    title: p.title,
    body: p.body,
    position: p.position,
    version: p.current_version,
    status: p.status,
    createdBy: p.created_by,
    createdAt: p.created_at,
    updatedBy: p.updated_by,
    updatedAt: p.updated_at,
  };
}
