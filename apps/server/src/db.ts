import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export type Queryable = Pick<pg.PoolClient, 'query'>;

export class Db {
  readonly pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_SIZE ?? 20) });
  }

  async query<T extends pg.QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query<T>(sql, params as any[]);
    return res.rows;
  }

  async one<T extends pg.QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  close() {
    return this.pool.end();
  }
}

function migrationsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/ 에서 실행(tsx) 또는 dist/ 에서 실행(번들) 모두 지원
  return path.basename(here) === 'dist' ? path.join(here, 'migrations') : path.join(here, '..', 'migrations');
}

/** migrations/*.sql 을 순서대로 1회씩 적용한다. */
export async function migrate(db: Db, log: (m: string) => void = () => {}): Promise<string[]> {
  await db.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const dir = migrationsDir();
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied = new Set((await db.query<{ name: string }>('select name from schema_migrations')).map((r) => r.name));
  const done: string[] = [];
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = await fs.readFile(path.join(dir, f), 'utf8');
    await db.tx(async (c) => {
      // 동시 기동 시 중복 적용 방지
      await c.query('select pg_advisory_xact_lock(7428301)');
      const again = await c.query('select 1 from schema_migrations where name = $1', [f]);
      if (again.rowCount) return;
      await c.query(sql);
      await c.query('insert into schema_migrations(name) values ($1)', [f]);
      done.push(f);
    });
    log(`migration 적용: ${f}`);
  }
  return done;
}
