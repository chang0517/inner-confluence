import type { Queryable } from '../db';

export async function mapGet(q: Queryable, source: string, entity: string, legacyId: string): Promise<{ new_id: string; extra: any } | null> {
  const r = await q.query('select new_id, extra from legacy_map where source = $1 and entity = $2 and legacy_id = $3', [source, entity, legacyId]);
  return r.rows[0] ?? null;
}

export async function mapPut(q: Queryable, source: string, entity: string, legacyId: string, newId: string, extra: Record<string, unknown> = {}) {
  await q.query(
    `insert into legacy_map(source, entity, legacy_id, new_id, extra) values ($1,$2,$3,$4,$5)
     on conflict (source, entity, legacy_id) do update set new_id = excluded.new_id, extra = legacy_map.extra || excluded.extra`,
    [source, entity, legacyId, newId, JSON.stringify(extra)],
  );
}

/**
 * Confluence tiny link(/x/AbCd) 디코딩. tiny id 는 페이지 id(long)를 little-endian 바이트로 base64 인코딩한 값이다.
 */
export function decodeTinyLink(tiny: string): string | null {
  try {
    let s = tiny.replace(/-/g, '/').replace(/_/g, '+');
    while (s.length % 4) s += '=';
    const buf = Buffer.from(s, 'base64');
    const bytes = Buffer.alloc(8);
    buf.copy(bytes, 0, 0, Math.min(8, buf.length));
    const id = bytes.readBigUInt64LE(0);
    return id > 0n ? id.toString() : null;
  } catch {
    return null;
  }
}

export function encodeTinyLink(pageId: string): string {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(pageId));
  let len = 8;
  while (len > 1 && b[len - 1] === 0) len--;
  return b.subarray(0, len).toString('base64').replace(/=+$/, '').replace(/\//g, '-').replace(/\+/g, '_');
}
