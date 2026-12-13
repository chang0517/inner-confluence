import { Db, type Queryable } from './db';
import type { Actor } from './auth';

export async function audit(
  db: Db | Queryable,
  actor: Actor,
  action: string,
  target: { type: string; id: string } | null,
  details: Record<string, unknown> = {},
  ip?: string,
) {
  const q = (db instanceof Db ? db.pool : db) as Queryable;
  await q.query('insert into audit_log(actor_id, action, target_type, target_id, details, ip) values ($1,$2,$3,$4,$5,$6)', [
    actor.id,
    action,
    target?.type ?? null,
    target?.id ?? null,
    JSON.stringify(details),
    ip ?? null,
  ]);
}
