import type { AppCtx } from '../context';
import type { Actor } from '../auth';
import { visibleClause } from '../permissions';

export interface SearchQuery {
  q: string;
  spaceKey?: string;
  labels?: string[];
  type?: 'page' | 'attachment' | 'all';
  limit?: number;
  offset?: number;
}

/**
 * 한국어 형태소 분석기 없이도 동작하도록 pg_trgm(3-gram) 유사도 + 부분 일치를 사용한다.
 * 제목 일치 가중치를 본문보다 높게 둔다. 대규모(수십만 페이지) 이상에서는 OpenSearch(nori) 연동을 권장(docs/adr 참고).
 */
export async function search(ctx: AppCtx, actor: Actor, query: SearchQuery) {
  const q = query.q.trim();
  const limit = Math.min(query.limit ?? 20, 100);
  const offset = query.offset ?? 0;
  if (!q) return { total: 0, results: [] };
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const like = terms.map((t) => `%${t.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  const params: unknown[] = [q, like, actor.id, query.spaceKey ?? null, query.labels?.length ? query.labels : null, limit, offset];

  const pageSql = `
    select 'page' as type, p.id, p.title, s.key as space_key, s.name as space_name, p.updated_at,
      (case when lower(p.title) = lower($1) then 3 else 0 end
       + similarity(p.title, $1) * 2
       + (select count(*) from unnest($2::text[]) t where p.title ilike t) * 1.5
       + (select count(*) from unnest($2::text[]) t where p.body_text ilike t) * 0.5) as score,
      substr(p.body_text, greatest(1, strpos(lower(p.body_text), lower(split_part($1, ' ', 1))) - 60), 220) as snippet
    from pages p join spaces s on s.id = p.space_id
    where p.status = 'current' and not s.archived
      and (select bool_and(p.title ilike t or p.body_text ilike t) from unnest($2::text[]) t)
      and ($4::text is null or upper(s.key) = upper($4))
      and ($5::text[] is null or exists (select 1 from labels l where l.page_id = p.id and l.name = any($5)))
      and ${visibleClause('p', '$3', actor)}`;

  const attSql = `
    select 'attachment' as type, a.id, a.file_name as title, s.key as space_key, s.name as space_name, a.updated_at,
      similarity(a.file_name, $1) * 2 as score, p.title as snippet
    from attachments a join pages p on p.id = a.page_id join spaces s on s.id = p.space_id
    where not a.deleted and p.status = 'current'
      and (select bool_and(a.file_name ilike t) from unnest($2::text[]) t)
      and ($4::text is null or upper(s.key) = upper($4))
      and ($5::text[] is null or exists (select 1 from labels l where l.page_id = p.id and l.name = any($5)))
      and ${visibleClause('p', '$3', actor)}`;

  const type = query.type ?? 'all';
  const union = type === 'page' ? pageSql : type === 'attachment' ? attSql : `${pageSql} union all ${attSql}`;
  const rows = await ctx.db.query(
    `with r as (${union}) select *, count(*) over() as total from r order by score desc, updated_at desc limit $6 offset $7`,
    params,
  );
  return {
    total: rows[0] ? Number(rows[0].total) : 0,
    results: rows.map(({ total: _t, ...r }) => ({ ...r, score: Number(r.score) })),
  };
}
