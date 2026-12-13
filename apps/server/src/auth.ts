import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db';
import type { Config } from './config';
import { unauthorized } from './errors';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface Actor {
  id: string | null;
  isAdmin: boolean;
  email?: string;
  displayName?: string;
}

export const ANONYMOUS: Actor = { id: null, isAdmin: false };
export const SYSTEM: Actor = { id: null, isAdmin: true, displayName: 'system' };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [algo, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(pw, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(expected, actual);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export const SESSION_COOKIE = 'ic_session';

export async function createSession(db: Db, cfg: Config, userId: string, ip?: string, ua?: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `insert into sessions(token_hash, user_id, expires_at, ip, user_agent) values ($1, $2, now() + ($3 || ' hours')::interval, $4, $5)`,
    [sha256(token), userId, String(cfg.sessionTtlHours), ip ?? null, ua ?? null],
  );
  await db.query('update users set last_login_at = now() where id = $1', [userId]);
  return token;
}

export async function destroySession(db: Db, token: string) {
  await db.query('delete from sessions where token_hash = $1', [sha256(token)]);
}

export async function createApiToken(db: Db, userId: string, name: string, expiresInDays?: number) {
  const token = `ic_${randomBytes(24).toString('base64url')}`;
  const row = await db.one(
    `insert into api_tokens(user_id, name, token_hash, expires_at)
     values ($1, $2, $3, case when $4::int is null then null else now() + ($4::int || ' days')::interval end)
     returning id, name, created_at, expires_at`,
    [userId, name, sha256(token), expiresInDays ?? null],
  );
  return { ...row, token };
}

type UserRow = { id: string; email: string; display_name: string; is_admin: boolean };
const toActor = (u: UserRow): Actor => ({ id: u.id, isAdmin: u.is_admin, email: u.email, displayName: u.display_name });

/** 요청에서 사용자 식별: Bearer API 토큰 → 세션 쿠키 → 신뢰 헤더(SSO 프록시) 순 */
export async function resolveActor(db: Db, cfg: Config, req: FastifyRequest): Promise<Actor> {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) {
    const tok = auth.slice(7).trim();
    const u = await db.one<UserRow>(
      `update api_tokens t set last_used_at = now() from users u
       where t.token_hash = $1 and u.id = t.user_id and u.is_active and (t.expires_at is null or t.expires_at > now())
       returning u.id, u.email, u.display_name, u.is_admin`,
      [sha256(tok)],
    );
    if (!u) throw unauthorized('유효하지 않은 API 토큰입니다.');
    return toActor(u);
  }
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (cookie) {
    const u = await db.one<UserRow>(
      `select u.id, u.email, u.display_name, u.is_admin from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.expires_at > now() and u.is_active`,
      [sha256(cookie)],
    );
    if (u) return toActor(u);
  }
  if (cfg.trustedAuthHeader) {
    const email = req.headers[cfg.trustedAuthHeader];
    if (typeof email === 'string' && email.includes('@')) {
      const u = await db.one<UserRow>(
        `insert into users(email, display_name) values ($1, $2)
         on conflict (lower(email)) do update set last_login_at = now()
         returning id, email, display_name, is_admin`,
        [email, email.split('@')[0]],
      );
      if (u) return toActor(u);
    }
  }
  return ANONYMOUS;
}

export function setSessionCookie(reply: FastifyReply, cfg: Config, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.publicBaseUrl.startsWith('https://'),
    maxAge: cfg.sessionTtlHours * 3600,
  });
}

export function requireUser(actor: Actor): asserts actor is Actor & { id: string } {
  if (!actor.id) throw unauthorized();
}
