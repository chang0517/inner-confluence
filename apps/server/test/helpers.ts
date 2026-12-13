import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { LocalBlobStorage } from '../src/storage/blob';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://ic:ic@localhost:5432/inner_confluence_test';

export async function resetDb() {
  const c = new pg.Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('drop schema if exists public cascade; create schema public;');
  await c.end();
}

export async function setup() {
  await resetDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-test-'));
  const { app, ctx } = await buildApp({
    logger: false,
    config: {
      databaseUrl: TEST_DB,
      bootstrapAdmin: { email: 'admin@test.local', password: 'admin-password' },
      webDistDir: '/nonexistent',
      publicBaseUrl: 'http://wiki.test',
    },
    blobs: new LocalBlobStorage(dir),
  });
  await app.ready();
  return { app, ctx };
}

export type Client = ReturnType<typeof client>;

/** 쿠키 세션을 유지하는 테스트 클라이언트 */
export function client(app: FastifyInstance) {
  let cookie = '';
  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({
      method: method as any,
      url,
      payload: body as any,
      headers: { 'x-requested-with': 'inner-confluence', ...(cookie ? { cookie } : {}), ...headers },
    });
    const set = res.headers['set-cookie'];
    if (set) {
      const s = Array.isArray(set) ? set[0] : set;
      cookie = s.split(';')[0];
    }
    let json: any = null;
    try {
      json = res.json();
    } catch {
      json = res.body;
    }
    return { status: res.statusCode, body: json, headers: res.headers, raw: res };
  };
  return {
    get: (u: string) => call('GET', u),
    post: (u: string, b?: unknown) => call('POST', u, b ?? {}),
    put: (u: string, b?: unknown) => call('PUT', u, b ?? {}),
    patch: (u: string, b?: unknown) => call('PATCH', u, b ?? {}),
    del: (u: string) => call('DELETE', u),
    call,
    async login(email: string, password: string) {
      const r = await call('POST', '/api/auth/login', { email, password });
      if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
      return r;
    },
  };
}

export async function makeUser(admin: Client, app: FastifyInstance, email: string, opts: { isAdmin?: boolean } = {}) {
  const r = await admin.post('/api/admin/users', { email, displayName: email.split('@')[0], password: 'password123', isAdmin: opts.isAdmin });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  const c = client(app);
  await c.login(email, 'password123');
  return { id: r.body.id as string, c };
}
