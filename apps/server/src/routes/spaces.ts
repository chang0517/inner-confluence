import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { requireUser } from '../auth';
import { audit } from '../audit';
import { conflict, notFound } from '../errors';
import { requireSpaceRole, spaceRank } from '../permissions';
import { pageTree, spaceByKey } from '../services/pages';
import { parse, z } from './util';

const ROLE = z.enum(['viewer', 'commenter', 'editor', 'admin']);
const PERMISSION = z.object({
  principalType: z.enum(['user', 'group', 'all_users', 'anonymous']),
  principalId: z.string().uuid().nullable().optional(),
  role: ROLE,
});

export async function createSpace(
  ctx: AppCtx,
  actorId: string | null,
  input: { key: string; name: string; description?: string; isPersonal?: boolean; defaultAccess?: 'all_users' | 'private' },
) {
  try {
    return await ctx.db.tx(async (c) => {
      const s = (
        await c.query('insert into spaces(key, name, description, is_personal, created_by) values ($1,$2,$3,$4,$5) returning *', [
          input.key,
          input.name,
          input.description ?? '',
          !!input.isPersonal,
          actorId,
        ])
      ).rows[0];
      if (actorId) await c.query(`insert into space_permissions(space_id, principal_type, principal_id, role) values ($1,'user',$2,'admin')`, [s.id, actorId]);
      if ((input.defaultAccess ?? 'all_users') === 'all_users') {
        await c.query(`insert into space_permissions(space_id, principal_type, role) values ($1,'all_users','editor')`, [s.id]);
      }
      return s;
    });
  } catch (err: any) {
    if (err?.code === '23505') throw conflict(`공간 키 "${input.key}" 가 이미 사용 중입니다.`);
    throw err;
  }
}

export function spaceRoutes(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/spaces', async (req) => {
    const q = parse(z.object({ includeArchived: z.coerce.boolean().optional(), q: z.string().optional() }), req.query);
    return ctx.db.query(
      `select s.id, s.key, s.name, s.description, s.homepage_id, s.is_personal, s.archived, s.created_at,
              ic_space_rank(s.id, $1) as rank,
              (select count(*)::int from pages p where p.space_id = s.id and p.status = 'current') as page_count
       from spaces s
       where ($2 or ic_space_rank(s.id, $1) >= 1) and ($3 or not s.archived)
         and ($4::text is null or s.name ilike '%' || $4 || '%' or s.key ilike '%' || $4 || '%')
       order by s.name`,
      [req.actor.id, req.actor.isAdmin, !!q.includeArchived, q.q || null],
    );
  });

  app.post('/api/spaces', async (req) => {
    requireUser(req.actor);
    const b = parse(
      z.object({
        key: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,31}$/, '공간 키는 영문으로 시작하는 2~32자 영숫자여야 합니다.'),
        name: z.string().min(1).max(200),
        description: z.string().max(2000).optional(),
        defaultAccess: z.enum(['all_users', 'private']).optional(),
      }),
      req.body,
    );
    const s = await createSpace(ctx, req.actor.id, { ...b, key: b.key.toUpperCase() });
    await audit(ctx.db, req.actor, 'space.create', { type: 'space', id: s.id }, { key: s.key });
    await ctx.plugins.emit({ type: 'space.created', spaceKey: s.key, actorId: req.actor.id });
    return s;
  });

  const load = async (key: string) => {
    const s = await spaceByKey(ctx.db.pool, key);
    if (!s) throw notFound('공간을 찾을 수 없습니다.');
    return s;
  };

  app.get('/api/spaces/:key', async (req) => {
    const s = await load((req.params as any).key);
    const rank = await requireSpaceRole(ctx.db, s.id, req.actor, 'viewer');
    const watching = req.actor.id ? !!(await ctx.db.one('select 1 from watches where user_id = $1 and space_id = $2', [req.actor.id, s.id])) : false;
    return { ...s, rank, watching };
  });

  app.patch('/api/spaces/:key', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'admin');
    const b = parse(
      z.object({ name: z.string().min(1).max(200).optional(), description: z.string().max(2000).optional(), homepageId: z.string().uuid().nullable().optional(), archived: z.boolean().optional() }),
      req.body,
    );
    const r = await ctx.db.one(
      `update spaces set name = coalesce($2, name), description = coalesce($3, description),
         homepage_id = case when $5 then $4::uuid else homepage_id end, archived = coalesce($6, archived)
       where id = $1 returning *`,
      [s.id, b.name ?? null, b.description ?? null, b.homepageId ?? null, b.homepageId !== undefined, b.archived ?? null],
    );
    await audit(ctx.db, req.actor, 'space.update', { type: 'space', id: s.id }, b);
    return r;
  });

  app.delete('/api/spaces/:key', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'admin');
    await ctx.db.query('delete from spaces where id = $1', [s.id]);
    await audit(ctx.db, req.actor, 'space.delete', { type: 'space', id: s.id }, { key: s.key });
    return { ok: true };
  });

  app.get('/api/spaces/:key/permissions', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'viewer');
    return ctx.db.query(
      `select sp.principal_type, sp.principal_id, sp.role,
              case sp.principal_type when 'user' then u.display_name when 'group' then g.name when 'all_users' then '로그인한 모든 사용자' else '익명' end as principal_name
       from space_permissions sp left join users u on sp.principal_type = 'user' and u.id = sp.principal_id
       left join groups g on sp.principal_type = 'group' and g.id = sp.principal_id
       where sp.space_id = $1 order by sp.principal_type, principal_name`,
      [s.id],
    );
  });

  /** 권한 전체 교체 */
  app.put('/api/spaces/:key/permissions', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'admin');
    const b = parse(z.object({ permissions: z.array(PERMISSION) }), req.body);
    await ctx.db.tx(async (c) => {
      await c.query('delete from space_permissions where space_id = $1', [s.id]);
      for (const p of b.permissions) {
        await c.query(
          'insert into space_permissions(space_id, principal_type, principal_id, role) values ($1,$2,$3,$4) on conflict do nothing',
          [s.id, p.principalType, p.principalType === 'user' || p.principalType === 'group' ? p.principalId : null, p.role],
        );
      }
    });
    // 관리자 잠금 방지: 수정한 사람이 관리 권한을 잃으면 되돌린다
    if ((await spaceRank(ctx.db, s.id, req.actor)) < 4) {
      await ctx.db.query(`insert into space_permissions(space_id, principal_type, principal_id, role) values ($1,'user',$2,'admin') on conflict do nothing`, [s.id, req.actor.id]);
    }
    await audit(ctx.db, req.actor, 'space.permissions', { type: 'space', id: s.id }, b);
    return { ok: true };
  });

  app.get('/api/spaces/:key/tree', async (req) => {
    const s = await load((req.params as any).key);
    const q = parse(z.object({ parentId: z.string().uuid().optional() }), req.query);
    return pageTree(ctx, req.actor, s.id, q.parentId ?? null);
  });

  app.post('/api/spaces/:key/watch', async (req) => {
    requireUser(req.actor);
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'viewer');
    const b = parse(z.object({ watch: z.boolean() }), req.body);
    if (b.watch) await ctx.db.query('insert into watches(user_id, space_id) values ($1,$2) on conflict do nothing', [req.actor.id, s.id]);
    else await ctx.db.query('delete from watches where user_id = $1 and space_id = $2', [req.actor.id, s.id]);
    return { watching: b.watch };
  });

  app.get('/api/spaces/:key/templates', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'viewer');
    return ctx.db.query('select id, space_id, name, description, body from templates where space_id = $1 or space_id is null order by space_id nulls last, name', [s.id]);
  });
  app.post('/api/spaces/:key/templates', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'admin');
    const b = parse(z.object({ name: z.string().min(1), description: z.string().optional(), body: z.string() }), req.body);
    return ctx.db.one('insert into templates(space_id, name, description, body, created_by) values ($1,$2,$3,$4,$5) returning *', [
      s.id,
      b.name,
      b.description ?? '',
      b.body,
      req.actor.id,
    ]);
  });

  app.get('/api/spaces/:key/trash', async (req) => {
    const s = await load((req.params as any).key);
    await requireSpaceRole(ctx.db, s.id, req.actor, 'admin');
    return ctx.db.query(
      `select p.id, p.title, p.trashed_at, u.display_name as trashed_by from pages p left join users u on u.id = p.trashed_by
       where p.space_id = $1 and p.status = 'trashed' order by p.trashed_at desc`,
      [s.id],
    );
  });
}
