import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { hashPassword, requireUser, type Actor } from '../auth';
import { audit } from '../audit';
import { conflict, forbidden, notFound } from '../errors';
import { parse, z } from './util';

export function requireAdmin(a: Actor) {
  requireUser(a);
  if (!a.isAdmin) throw forbidden('시스템 관리자 권한이 필요합니다.');
}

export function userRoutes(app: FastifyInstance, ctx: AppCtx) {
  // 멘션/권한 설정용 사용자 검색
  app.get('/api/users', async (req) => {
    requireUser(req.actor);
    const q = parse(z.object({ q: z.string().optional(), limit: z.coerce.number().int().max(100).optional() }), req.query);
    return ctx.db.query(
      `select id, email, display_name, is_admin, is_active from users
       where ($1::text is null or display_name ilike '%' || $1 || '%' or email ilike '%' || $1 || '%')
       order by display_name limit $2`,
      [q.q || null, q.limit ?? 20],
    );
  });

  app.get('/api/users/:id', async (req) => {
    requireUser(req.actor);
    const u = await ctx.db.one('select id, email, display_name, is_active, created_at from users where id = $1', [(req.params as any).id]);
    if (!u) throw notFound();
    const recent = await ctx.db.query(
      `select p.id, p.title, s.key as space_key, v.created_at from page_versions v join pages p on p.id = v.page_id join spaces s on s.id = p.space_id
       where v.author_id = $1 and p.status = 'current' and ic_page_visible(p.id, $2) and (ic_space_rank(p.space_id, $2) >= 1 or $3)
       order by v.created_at desc limit 20`,
      [u.id, req.actor.id, req.actor.isAdmin],
    );
    return { ...u, recent };
  });

  app.post('/api/admin/users', async (req) => {
    requireAdmin(req.actor);
    const b = parse(
      z.object({ email: z.string().email(), displayName: z.string().min(1), password: z.string().min(8).optional(), isAdmin: z.boolean().optional() }),
      req.body,
    );
    try {
      const u = await ctx.db.one('insert into users(email, display_name, password_hash, is_admin) values ($1,$2,$3,$4) returning id, email, display_name, is_admin', [
        b.email,
        b.displayName,
        b.password ? await hashPassword(b.password) : null,
        !!b.isAdmin,
      ]);
      await audit(ctx.db, req.actor, 'user.create', { type: 'user', id: u.id }, { email: b.email });
      return u;
    } catch (err: any) {
      if (err?.code === '23505') throw conflict('이미 존재하는 이메일입니다.');
      throw err;
    }
  });

  app.patch('/api/admin/users/:id', async (req) => {
    requireAdmin(req.actor);
    const id = (req.params as any).id;
    const b = parse(
      z.object({ displayName: z.string().min(1).optional(), isAdmin: z.boolean().optional(), isActive: z.boolean().optional(), password: z.string().min(8).optional() }),
      req.body,
    );
    const u = await ctx.db.one(
      `update users set display_name = coalesce($2, display_name), is_admin = coalesce($3, is_admin), is_active = coalesce($4, is_active),
         password_hash = coalesce($5, password_hash) where id = $1 returning id, email, display_name, is_admin, is_active`,
      [id, b.displayName ?? null, b.isAdmin ?? null, b.isActive ?? null, b.password ? await hashPassword(b.password) : null],
    );
    if (!u) throw notFound();
    if (b.isActive === false) await ctx.db.query('delete from sessions where user_id = $1', [id]);
    await audit(ctx.db, req.actor, 'user.update', { type: 'user', id }, { ...b, password: b.password ? '***' : undefined });
    return u;
  });

  // 그룹
  app.get('/api/groups', async (req) => {
    requireUser(req.actor);
    return ctx.db.query(`select g.id, g.name, g.description, (select count(*)::int from group_members m where m.group_id = g.id) as members from groups g order by g.name`);
  });
  app.post('/api/admin/groups', async (req) => {
    requireAdmin(req.actor);
    const b = parse(z.object({ name: z.string().min(1).max(100), description: z.string().optional() }), req.body);
    try {
      const g = await ctx.db.one('insert into groups(name, description) values ($1,$2) returning *', [b.name, b.description ?? null]);
      await audit(ctx.db, req.actor, 'group.create', { type: 'group', id: g.id }, { name: b.name });
      return g;
    } catch (err: any) {
      if (err?.code === '23505') throw conflict('이미 존재하는 그룹입니다.');
      throw err;
    }
  });
  app.get('/api/groups/:id/members', async (req) => {
    requireUser(req.actor);
    return ctx.db.query('select u.id, u.email, u.display_name from group_members m join users u on u.id = m.user_id where m.group_id = $1 order by u.display_name', [
      (req.params as any).id,
    ]);
  });
  app.put('/api/admin/groups/:id/members', async (req) => {
    requireAdmin(req.actor);
    const id = (req.params as any).id;
    const b = parse(z.object({ add: z.array(z.string().uuid()).default([]), remove: z.array(z.string().uuid()).default([]) }), req.body);
    await ctx.db.tx(async (c) => {
      for (const u of b.add) await c.query('insert into group_members(group_id, user_id) values ($1,$2) on conflict do nothing', [id, u]);
      if (b.remove.length) await c.query('delete from group_members where group_id = $1 and user_id = any($2)', [id, b.remove]);
    });
    await audit(ctx.db, req.actor, 'group.members', { type: 'group', id }, b);
    return { ok: true };
  });
  app.delete('/api/admin/groups/:id', async (req) => {
    requireAdmin(req.actor);
    const id = (req.params as any).id;
    await ctx.db.tx(async (c) => {
      await c.query(`delete from space_permissions where principal_type = 'group' and principal_id = $1`, [id]);
      await c.query(`delete from page_restrictions where principal_type = 'group' and principal_id = $1`, [id]);
      await c.query('delete from groups where id = $1', [id]);
    });
    await audit(ctx.db, req.actor, 'group.delete', { type: 'group', id });
    return { ok: true };
  });
}
