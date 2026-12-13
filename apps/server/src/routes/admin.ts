import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { audit } from '../audit';
import { notFound } from '../errors';
import { search } from '../services/search';
import { requireAdmin } from './users';
import { parse, z } from './util';

export function adminRoutes(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/search', async (req) => {
    const q = parse(
      z.object({
        q: z.string().default(''),
        space: z.string().optional(),
        labels: z.string().optional(),
        type: z.enum(['page', 'attachment', 'all']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        offset: z.coerce.number().int().min(0).optional(),
      }),
      req.query,
    );
    return search(ctx, req.actor, {
      q: q.q,
      spaceKey: q.space,
      labels: q.labels?.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
      type: q.type,
      limit: q.limit,
      offset: q.offset,
    });
  });

  app.get('/api/macros', async () =>
    [...new Set(ctx.plugins.macros().values())].map((m) => ({
      name: m.name,
      title: m.title,
      description: m.description,
      category: m.category,
      bodyType: m.bodyType,
      params: m.params ?? [],
    })),
  );

  app.get('/api/admin/plugins', async (req) => {
    requireAdmin(req.actor);
    return ctx.plugins.list().map((p) => ({ ...p, config: ctx.plugins.configOf(p.id) }));
  });
  app.put('/api/admin/plugins/:id', async (req) => {
    requireAdmin(req.actor);
    const id = (req.params as any).id as string;
    if (!ctx.plugins.get(id)) throw notFound('플러그인을 찾을 수 없습니다.');
    const b = parse(z.object({ enabled: z.boolean().optional(), config: z.record(z.unknown()).optional() }), req.body);
    if (b.enabled !== undefined) await ctx.plugins.setEnabled(id, b.enabled);
    if (b.config) await ctx.plugins.setConfig(id, b.config);
    await audit(ctx.db, req.actor, 'plugin.update', { type: 'plugin', id }, b);
    return ctx.plugins.list().find((p) => p.id === id);
  });

  app.get('/api/admin/audit', async (req) => {
    requireAdmin(req.actor);
    const q = parse(
      z.object({
        action: z.string().optional(),
        actorId: z.string().uuid().optional(),
        targetId: z.string().optional(),
        before: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().max(500).optional(),
      }),
      req.query,
    );
    return ctx.db.query(
      `select a.*, u.display_name as actor_name from audit_log a left join users u on u.id = a.actor_id
       where ($1::text is null or a.action like $1 || '%') and ($2::uuid is null or a.actor_id = $2)
         and ($3::text is null or a.target_id = $3) and ($4::bigint is null or a.id < $4)
       order by a.id desc limit $5`,
      [q.action ?? null, q.actorId ?? null, q.targetId ?? null, q.before ?? null, q.limit ?? 100],
    );
  });

  app.get('/api/admin/stats', async (req) => {
    requireAdmin(req.actor);
    return ctx.db.one(`select
      (select count(*)::int from users where is_active) as users,
      (select count(*)::int from spaces) as spaces,
      (select count(*)::int from pages where status = 'current') as pages,
      (select count(*)::int from page_versions) as versions,
      (select count(*)::int from attachments where not deleted) as attachments,
      (select coalesce(sum(size), 0)::bigint from attachment_versions) as attachment_bytes,
      (select count(*)::int from comments where not deleted) as comments`);
  });

  app.get('/api/admin/templates', async (req) => {
    requireAdmin(req.actor);
    return ctx.db.query('select * from templates where space_id is null order by name');
  });
  app.post('/api/admin/templates', async (req) => {
    requireAdmin(req.actor);
    const b = parse(z.object({ name: z.string().min(1), description: z.string().optional(), body: z.string() }), req.body);
    return ctx.db.one('insert into templates(name, description, body, created_by) values ($1,$2,$3,$4) returning *', [b.name, b.description ?? '', b.body, req.actor.id]);
  });
}
