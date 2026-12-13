import type { PageSummary, RenderServices } from '@ic/plugin-sdk';
import { excerptOf, findAll, parse, renderStorage, serialize, type LinkResolver, type RenderResult } from '@ic/storage-format';
import type { AppCtx } from '../context';
import type { Actor } from '../auth';
import { visibleClause } from '../permissions';
import { loadPage, toRef, type PageRow } from './pages';

export const pagePath = (p: { id: string; spaceKey?: string; space_key?: string }) =>
  `/spaces/${encodeURIComponent(p.spaceKey ?? p.space_key ?? '')}/pages/${p.id}`;

/** 권한을 고려한 렌더링 서비스 묶음. 매크로가 다른 페이지를 조회할 때 actor 권한으로 필터링한다. */
export function renderServices(ctx: AppCtx, actor: Actor, depth: number): RenderServices & LinkResolver {
  const canSee = async (pageId: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(pageId)) return false;
    const r = await ctx.db.one(`select 1 from pages p where p.id = $1 and p.status = 'current' and ${visibleClause('p', '$2', actor)}`, [pageId, actor.id]);
    return !!r;
  };
  const toSummary = (r: any): PageSummary => ({
    id: r.id,
    spaceKey: r.space_key,
    title: r.title,
    parentId: r.parent_id,
    version: r.current_version,
    updatedAt: new Date(r.updated_at).toISOString(),
    updatedBy: r.updated_by,
    excerpt: r.body_text ? excerptOf(r.body_text, 160) : undefined,
  });
  const summaryCols = `p.id, s.key as space_key, p.title, p.parent_id, p.current_version, p.updated_at, p.updated_by, left(p.body_text, 400) as body_text`;

  const self: RenderServices & LinkResolver = {
    async getChildren(pageId) {
      const rows = await ctx.db.query(
        `select ${summaryCols} from pages p join spaces s on s.id = p.space_id
         where p.parent_id = $1 and p.status = 'current' and ${visibleClause('p', '$2', actor)} order by p.position, p.title`,
        [pageId, actor.id],
      );
      return rows.map(toSummary);
    },
    async getPageByTitle(spaceKey, title) {
      const r = await ctx.db.one(
        `select p.id, s.key as space_key, p.title, p.parent_id, p.current_version from pages p join spaces s on s.id = p.space_id
         where upper(s.key) = upper($1) and lower(p.title) = lower($2) and p.status = 'current' and ${visibleClause('p', '$3', actor)}`,
        [spaceKey, title, actor.id],
      );
      return r ? { id: r.id, spaceKey: r.space_key, title: r.title, parentId: r.parent_id, version: r.current_version } : null;
    },
    async renderPage(pageId) {
      if (!(await canSee(pageId))) return null;
      const p = await loadPage(ctx.db.pool, pageId);
      if (!p) return null;
      return (await renderPageBody(ctx, actor, p, p.body, depth + 1)).html;
    },
    async getExcerpt(pageId, name) {
      if (!(await canSee(pageId))) return null;
      const p = await loadPage(ctx.db.pool, pageId);
      if (!p) return null;
      const doc = parse(p.body);
      const ex = findAll(doc, (el) => el.name === 'ic-macro' && el.attribs['data-name'] === 'excerpt').find((el) => {
        if (!name) return true;
        try {
          return JSON.parse(el.attribs['data-params'] ?? '{}').name === name;
        } catch {
          return false;
        }
      });
      if (!ex) return null;
      return (await renderPageBody(ctx, actor, p, serialize(ex.children), depth + 1)).html;
    },
    async listAttachments(pageId) {
      if (!(await canSee(pageId))) return [];
      const rows = await ctx.db.query(
        `select id, file_name, media_type, size, current_version, updated_at from attachments where page_id = $1 and not deleted order by file_name`,
        [pageId],
      );
      return rows.map((a: any) => ({
        id: a.id,
        fileName: a.file_name,
        mediaType: a.media_type,
        size: Number(a.size),
        version: a.current_version,
        createdAt: new Date(a.updated_at).toISOString(),
        url: `/api/attachments/${a.id}/download`,
      }));
    },
    async recentlyUpdated({ spaceKey, limit, labels }) {
      const rows = await ctx.db.query(
        `select ${summaryCols} from pages p join spaces s on s.id = p.space_id
         where p.status = 'current' and ($1::text is null or upper(s.key) = upper($1))
           and ($3::text[] is null or exists (select 1 from labels l where l.page_id = p.id and l.name = any($3)))
           and ${visibleClause('p', '$2', actor)}
         order by p.updated_at desc limit $4`,
        [spaceKey ?? null, actor.id, labels?.length ? labels : null, limit],
      );
      return rows.map(toSummary);
    },
    async pagesByLabel({ labels, spaceKey, limit }) {
      const rows = await ctx.db.query(
        `select ${summaryCols} from pages p join spaces s on s.id = p.space_id
         where p.status = 'current' and ($1::text is null or upper(s.key) = upper($1))
           and (select count(distinct l.name) from labels l where l.page_id = p.id and l.name = any($3)) = cardinality($3::text[])
           and ${visibleClause('p', '$2', actor)}
         order by p.title limit $4`,
        [spaceKey ?? null, actor.id, labels.map((l) => l.toLowerCase()), limit],
      );
      return rows.map(toSummary);
    },
    pageUrl: (p) => pagePath(p),
    config: (pluginId) => ctx.plugins.configOf(pluginId),

    // LinkResolver
    async pageHref(pageId) {
      const r = await ctx.db.one(`select p.id, s.key from pages p join spaces s on s.id = p.space_id where p.id::text = $1 and p.status = 'current'`, [pageId]);
      return r ? pagePath({ id: r.id, spaceKey: r.key }) : null;
    },
    async pageHrefByTitle(spaceKey, title) {
      const p = await self.getPageByTitle(spaceKey, title);
      return p ? pagePath(p) : null;
    },
    async attachmentUrl(fileName, pageId) {
      const r = await ctx.db.one(`select id from attachments where page_id::text = $1 and lower(file_name) = lower($2) and not deleted`, [pageId, fileName]);
      return r ? `/api/attachments/${r.id}/download` : null;
    },
    async userDisplay(userId) {
      const r = await ctx.db.one('select id, display_name from users where id::text = $1', [userId]);
      return r ? { name: r.display_name, href: `/users/${r.id}` } : null;
    },
  };
  return self;
}

export async function renderPageBody(ctx: AppCtx, actor: Actor, page: PageRow, body: string, depth = 0): Promise<RenderResult> {
  const services = renderServices(ctx, actor, depth);
  return renderStorage(body, { page: toRef(page), macros: ctx.plugins.macros(), services, links: services, depth, maxDepth: 3 });
}
