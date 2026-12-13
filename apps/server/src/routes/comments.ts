import type { FastifyInstance } from 'fastify';
import { sanitizeStorage } from '@ic/storage-format';
import type { AppCtx } from '../context';
import { requireUser } from '../auth';
import { forbidden, notFound } from '../errors';
import { requirePage } from '../permissions';
import { loadPage, toRef } from '../services/pages';
import { parse, z } from './util';

export function commentRoutes(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/pages/:id/comments', async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    const rows = await ctx.db.query(
      `select c.id, c.parent_id, case when c.deleted then '' else c.body end as body, c.author_id, u.display_name as author_name,
              c.created_at, c.updated_at, c.inline_text, c.resolved, c.deleted
       from comments c left join users u on u.id = c.author_id where c.page_id = $1 order by c.created_at`,
      [id],
    );
    return rows;
  });

  app.post('/api/pages/:id/comments', async (req) => {
    requireUser(req.actor);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await requirePage(ctx.db, id, req.actor, 'comment');
    const b = parse(z.object({ body: z.string().min(1).max(100_000), parentId: z.string().uuid().optional(), inlineText: z.string().max(2000).optional() }), req.body);
    if (b.parentId && !(await ctx.db.one('select 1 from comments where id = $1 and page_id = $2', [b.parentId, id]))) throw notFound('상위 댓글이 없습니다.');
    const c = await ctx.db.one(
      'insert into comments(page_id, parent_id, body, author_id, inline_text) values ($1,$2,$3,$4,$5) returning *',
      [id, b.parentId ?? null, sanitizeStorage(b.body), req.actor.id, b.inlineText ?? null],
    );
    const page = await loadPage(ctx.db.pool, id);
    await ctx.plugins.emit({ type: 'comment.created', page: toRef(page!), commentId: c.id, actorId: req.actor.id });
    return c;
  });

  const own = async (commentId: string, actorId: string, isAdmin: boolean) => {
    const c = await ctx.db.one('select * from comments where id = $1', [commentId]);
    if (!c) throw notFound();
    if (c.author_id !== actorId && !isAdmin) {
      const acc = await requirePage(ctx.db, c.page_id, { id: actorId, isAdmin }, 'view');
      if (!acc.canAdmin) throw forbidden('본인 댓글만 수정/삭제할 수 있습니다.');
    }
    return c;
  };

  app.put('/api/comments/:id', async (req) => {
    requireUser(req.actor);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await own(id, req.actor.id, req.actor.isAdmin);
    const b = parse(z.object({ body: z.string().min(1).max(100_000) }), req.body);
    return ctx.db.one('update comments set body = $2, updated_at = now() where id = $1 returning *', [id, sanitizeStorage(b.body)]);
  });

  app.post('/api/comments/:id/resolve', async (req) => {
    requireUser(req.actor);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const c = await ctx.db.one('select page_id from comments where id = $1', [id]);
    if (!c) throw notFound();
    await requirePage(ctx.db, c.page_id, req.actor, 'comment');
    const b = parse(z.object({ resolved: z.boolean() }), req.body);
    return ctx.db.one('update comments set resolved = $2 where id = $1 returning *', [id, b.resolved]);
  });

  app.delete('/api/comments/:id', async (req) => {
    requireUser(req.actor);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await own(id, req.actor.id, req.actor.isAdmin);
    // 답글 스레드 보존을 위해 soft delete
    await ctx.db.query('update comments set deleted = true, updated_at = now() where id = $1', [id]);
    return { ok: true };
  });
}
