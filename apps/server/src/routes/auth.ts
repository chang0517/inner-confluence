import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { createApiToken, createSession, destroySession, hashPassword, requireUser, SESSION_COOKIE, setSessionCookie, verifyPassword } from '../auth';
import { audit } from '../audit';
import { forbidden, notFound, unauthorized, badRequest, conflict } from '../errors';
import { parse, z } from './util';

export function authRoutes(app: FastifyInstance, ctx: AppCtx) {
  app.post('/api/auth/login', async (req, reply) => {
    const b = parse(z.object({ email: z.string().min(1), password: z.string().min(1) }), req.body);
    const u = await ctx.db.one('select id, password_hash, is_active from users where lower(email) = lower($1)', [b.email]);
    if (!u || !u.is_active || !(await verifyPassword(b.password, u.password_hash))) {
      await audit(ctx.db, { id: null, isAdmin: false }, 'auth.login_failed', null, { email: b.email }, req.ip);
      throw unauthorized('이메일 또는 비밀번호가 올바르지 않습니다.');
    }
    const token = await createSession(ctx.db, ctx.cfg, u.id, req.ip, req.headers['user-agent']);
    setSessionCookie(reply, ctx.cfg, token);
    await audit(ctx.db, { id: u.id, isAdmin: false }, 'auth.login', null, {}, req.ip);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const tok = req.cookies[SESSION_COOKIE];
    if (tok) await destroySession(ctx.db, tok);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post('/api/auth/signup', async (req, reply) => {
    if (!ctx.cfg.allowSignup) throw forbidden('가입이 허용되지 않습니다. 관리자에게 문의하세요.');
    const b = parse(z.object({ email: z.string().email(), password: z.string().min(8), displayName: z.string().min(1).max(100) }), req.body);
    try {
      const u = await ctx.db.one('insert into users(email, display_name, password_hash) values ($1,$2,$3) returning id', [
        b.email,
        b.displayName,
        await hashPassword(b.password),
      ]);
      setSessionCookie(reply, ctx.cfg, await createSession(ctx.db, ctx.cfg, u.id, req.ip));
      return { id: u.id };
    } catch (err: any) {
      if (err?.code === '23505') throw conflict('이미 가입된 이메일입니다.');
      throw err;
    }
  });

  app.get('/api/auth/me', async (req) => {
    const a = req.actor;
    if (!a.id) return { user: null };
    const unread = await ctx.db.one('select count(*)::int as n from notifications where user_id = $1 and read_at is null', [a.id]);
    return { user: { id: a.id, email: a.email, displayName: a.displayName, isAdmin: a.isAdmin }, unreadNotifications: unread?.n ?? 0 };
  });

  app.post('/api/auth/password', async (req) => {
    requireUser(req.actor);
    const b = parse(z.object({ currentPassword: z.string(), newPassword: z.string().min(8) }), req.body);
    const u = await ctx.db.one('select password_hash from users where id = $1', [req.actor.id]);
    if (u?.password_hash && !(await verifyPassword(b.currentPassword, u.password_hash))) throw badRequest('현재 비밀번호가 올바르지 않습니다.');
    await ctx.db.query('update users set password_hash = $2 where id = $1', [req.actor.id, await hashPassword(b.newPassword)]);
    await ctx.db.query('delete from sessions where user_id = $1', [req.actor.id]);
    return { ok: true };
  });

  // 개인 API 토큰 (이관 도구, CI 연동 등)
  app.get('/api/auth/tokens', async (req) => {
    requireUser(req.actor);
    return ctx.db.query('select id, name, created_at, expires_at, last_used_at from api_tokens where user_id = $1 order by created_at desc', [req.actor.id]);
  });
  app.post('/api/auth/tokens', async (req) => {
    requireUser(req.actor);
    const b = parse(z.object({ name: z.string().min(1).max(100), expiresInDays: z.number().int().positive().max(3650).optional() }), req.body);
    return createApiToken(ctx.db, req.actor.id, b.name, b.expiresInDays);
  });
  app.delete('/api/auth/tokens/:id', async (req) => {
    requireUser(req.actor);
    const r = await ctx.db.query('delete from api_tokens where id = $1 and user_id = $2 returning id', [(req.params as any).id, req.actor.id]);
    if (!r.length) throw notFound();
    return { ok: true };
  });

  // 알림
  app.get('/api/notifications', async (req) => {
    requireUser(req.actor);
    return ctx.db.query('select * from notifications where user_id = $1 order by created_at desc limit 100', [req.actor.id]);
  });
  app.post('/api/notifications/read', async (req) => {
    requireUser(req.actor);
    const b = parse(z.object({ ids: z.array(z.string().uuid()).optional() }), req.body ?? {});
    await ctx.db.query('update notifications set read_at = now() where user_id = $1 and read_at is null and ($2::uuid[] is null or id = any($2))', [
      req.actor.id,
      b.ids ?? null,
    ]);
    return { ok: true };
  });
}
