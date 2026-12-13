import type pg from 'pg';
import type { PageRef } from '@ic/plugin-sdk';
import { diffStorage, extractRefs, extractText, mergeStorage, sanitizeStorage } from '@ic/storage-format';
import type { AppCtx } from '../context';
import type { Actor } from '../auth';
import type { Queryable } from '../db';
import { audit } from '../audit';
import { badRequest, conflict, notFound } from '../errors';
import { requirePage, requireSpaceRole, visibleClause } from '../permissions';

export interface PageRow {
  id: string;
  space_id: string;
  space_key: string;
  parent_id: string | null;
  title: string;
  body: string;
  position: number;
  current_version: number;
  status: 'current' | 'trashed';
  created_by: string | null;
  created_at: Date;
  updated_by: string | null;
  updated_at: Date;
}

const PAGE_COLS = `p.id, p.space_id, s.key as space_key, p.parent_id, p.title, p.body, p.position, p.current_version, p.status,
  p.created_by, p.created_at, p.updated_by, p.updated_at`;

export const toRef = (p: PageRow): PageRef => ({ id: p.id, spaceKey: p.space_key, title: p.title, parentId: p.parent_id, version: p.current_version });

export async function loadPage(q: Queryable, id: string, forUpdate = false): Promise<PageRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await q.query(`select ${PAGE_COLS} from pages p join spaces s on s.id = p.space_id where p.id = $1 ${forUpdate ? 'for update of p' : ''}`, [id]);
  return (r.rows[0] as PageRow) ?? null;
}

export async function spaceByKey(q: Queryable, key: string) {
  const r = await q.query('select * from spaces where upper(key) = upper($1)', [key]);
  return r.rows[0] ?? null;
}

function normalizeTitle(t: string): string {
  const title = (t ?? '').replace(/\s+/g, ' ').trim();
  if (!title) throw badRequest('제목을 입력하세요.');
  if (title.length > 255) throw badRequest('제목은 255자 이하여야 합니다.');
  return title;
}

async function syncLinks(q: Queryable, pageId: string, body: string) {
  const refs = extractRefs(body);
  await q.query('delete from page_links where from_page_id = $1', [pageId]);
  const targets = refs.pageIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id) && id !== pageId);
  if (targets.length) {
    await q.query(
      `insert into page_links(from_page_id, to_page_id) select $1, id from pages where id = any($2::uuid[]) on conflict do nothing`,
      [pageId, targets],
    );
  }
}

function isUniqueViolation(err: unknown, constraint?: string) {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && (!constraint || e.constraint === constraint);
}

async function assertParentOk(q: Queryable, spaceId: string, parentId: string | null, selfId?: string) {
  if (!parentId) return;
  const r = await q.query(
    `with recursive chain as (
       select id, parent_id, space_id, 0 d from pages where id = $1
       union all select p.id, p.parent_id, p.space_id, c.d + 1 from pages p join chain c on p.id = c.parent_id where c.d < 100
     ) select id, space_id from chain`,
    [parentId],
  );
  if (!r.rows.length) throw badRequest('상위 페이지가 존재하지 않습니다.');
  if (r.rows[0].space_id !== spaceId) throw badRequest('상위 페이지는 같은 공간에 있어야 합니다.');
  if (selfId && r.rows.some((row: any) => row.id === selfId)) throw badRequest('페이지를 자기 자신의 하위로 옮길 수 없습니다.');
}

export interface CreatePageInput {
  spaceKey: string;
  parentId?: string | null;
  title: string;
  body?: string;
  message?: string;
  labels?: string[];
  position?: number;
}

/** 이관(import) 시 원본 작성자/시각을 보존하기 위한 옵션 */
export interface ImportMeta {
  authorId?: string | null;
  createdAt?: string;
  skipPermission?: boolean;
  skipEvents?: boolean;
}

export async function createPage(ctx: AppCtx, actor: Actor, input: CreatePageInput, meta: ImportMeta = {}): Promise<PageRow> {
  const space = await spaceByKey(ctx.db.pool, input.spaceKey);
  if (!space) throw notFound('공간을 찾을 수 없습니다.');
  if (!meta.skipPermission) {
    await requireSpaceRole(ctx.db, space.id, actor, 'editor');
    if (input.parentId) await requirePage(ctx.db, input.parentId, actor, 'view');
  }
  const title = normalizeTitle(input.title);
  const body = sanitizeStorage(input.body ?? '');
  const author = meta.authorId !== undefined ? meta.authorId : actor.id;
  const at = meta.createdAt ?? new Date().toISOString();
  let page: PageRow;
  try {
    page = await ctx.db.tx(async (c) => {
      await assertParentOk(c, space.id, input.parentId ?? null);
      const pos =
        input.position ??
        (await c.query('select coalesce(max(position), -1) + 1 as n from pages where space_id = $1 and parent_id is not distinct from $2', [space.id, input.parentId ?? null])).rows[0].n;
      const ins = await c.query(
        `insert into pages(space_id, parent_id, title, body, body_text, position, created_by, created_at, updated_by, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$7,$8) returning id`,
        [space.id, input.parentId ?? null, title, body, extractText(body), pos, author, at],
      );
      const id = ins.rows[0].id as string;
      await c.query(
        `insert into page_versions(page_id, version, title, body, parent_id, message, author_id, created_at) values ($1,1,$2,$3,$4,$5,$6,$7)`,
        [id, title, body, input.parentId ?? null, input.message ?? '', author, at],
      );
      for (const l of normalizeLabels(input.labels ?? [])) {
        await c.query('insert into labels(page_id, name) values ($1,$2) on conflict do nothing', [id, l]);
      }
      await syncLinks(c, id, body);
      if (!space.homepage_id && !input.parentId) await c.query('update spaces set homepage_id = $1 where id = $2 and homepage_id is null', [id, space.id]);
      if (author) await c.query('insert into watches(user_id, page_id) values ($1,$2) on conflict do nothing', [author, id]);
      await audit(c, actor, 'page.create', { type: 'page', id }, { title, spaceKey: space.key });
      return (await loadPage(c, id))!;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'pages_title_uq')) throw conflict(`같은 공간에 "${title}" 제목의 페이지가 이미 있습니다.`);
    throw err;
  }
  if (!meta.skipEvents) await ctx.plugins.emit({ type: 'page.created', page: toRef(page), actorId: actor.id });
  return page;
}

export function normalizeLabels(labels: string[]): string[] {
  return [...new Set(labels.map((l) => l.trim().toLowerCase().replace(/\s+/g, '-')).filter((l) => l && l.length <= 100))];
}

export interface UpdatePageInput {
  title?: string;
  body?: string;
  /** 편집을 시작한 기준 버전. 현재 버전과 다르면 3-way 병합을 시도한다. */
  baseVersion: number;
  message?: string;
  minorEdit?: boolean;
}

export interface UpdateResult {
  page: PageRow;
  merged: boolean;
  noChange: boolean;
}

export async function updatePage(ctx: AppCtx, actor: Actor, id: string, input: UpdatePageInput, meta: ImportMeta = {}): Promise<UpdateResult> {
  if (!meta.skipPermission) await requirePage(ctx.db, id, actor, 'edit');
  const author = meta.authorId !== undefined ? meta.authorId : actor.id;
  const at = meta.createdAt ?? new Date().toISOString();
  let previousVersion = 0;
  let merged = false;
  let noChange = false;
  let page: PageRow;
  try {
    page = await ctx.db.tx(async (c) => {
      const cur = await loadPage(c, id, true);
      if (!cur || cur.status !== 'current') throw notFound('페이지를 찾을 수 없습니다.');
      previousVersion = cur.current_version;
      let title = input.title !== undefined ? normalizeTitle(input.title) : cur.title;
      let body = input.body !== undefined ? sanitizeStorage(input.body) : cur.body;

      if (input.baseVersion !== cur.current_version) {
        if (input.baseVersion > cur.current_version || input.baseVersion < 1) throw badRequest('잘못된 기준 버전입니다.');
        // 동시 편집: 기준 버전 대비 3-way 병합
        const base = (await c.query('select title, body from page_versions where page_id = $1 and version = $2', [id, input.baseVersion])).rows[0];
        const m = mergeStorage(base.body, body, cur.body);
        if (m.conflict || (title !== base.title && cur.title !== base.title && title !== cur.title)) {
          throw conflict('다른 사용자가 먼저 같은 부분을 수정했습니다. 최신 버전을 확인 후 다시 저장하세요.', {
            currentVersion: cur.current_version,
            currentTitle: cur.title,
            currentBody: cur.body,
          });
        }
        body = sanitizeStorage(m.merged);
        if (title === base.title) title = cur.title;
        merged = true;
      }

      if (title === cur.title && body === cur.body) {
        noChange = true;
        return cur;
      }
      const v = cur.current_version + 1;
      await c.query(
        `insert into page_versions(page_id, version, title, body, parent_id, message, minor_edit, author_id, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, v, title, body, cur.parent_id, input.message ?? (merged ? '자동 병합됨' : ''), !!input.minorEdit, author, at],
      );
      await c.query(
        `update pages set title = $2, body = $3, body_text = $4, current_version = $5, updated_by = $6, updated_at = $7 where id = $1`,
        [id, title, body, extractText(body), v, author, at],
      );
      await syncLinks(c, id, body);
      if (author) await c.query('delete from page_drafts where page_id = $1 and user_id = $2', [id, author]);
      await audit(c, actor, 'page.update', { type: 'page', id }, { version: v, merged });
      return (await loadPage(c, id))!;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'pages_title_uq')) throw conflict('같은 공간에 동일한 제목의 페이지가 이미 있습니다.');
    throw err;
  }
  if (!noChange && !meta.skipEvents && !input.minorEdit) {
    await ctx.plugins.emit({ type: 'page.updated', page: toRef(page), previousVersion, actorId: actor.id, message: input.message });
  }
  return { page, merged, noChange };
}

export async function movePage(ctx: AppCtx, actor: Actor, id: string, input: { parentId: string | null; position?: number }) {
  await requirePage(ctx.db, id, actor, 'edit');
  let from: string | null = null;
  const page = await ctx.db.tx(async (c) => {
    const cur = await loadPage(c, id, true);
    if (!cur || cur.status !== 'current') throw notFound();
    from = cur.parent_id;
    await assertParentOk(c, cur.space_id, input.parentId, id);
    const siblings = (
      await c.query(`select id from pages where space_id = $1 and parent_id is not distinct from $2 and id <> $3 and status = 'current' order by position, title`, [
        cur.space_id,
        input.parentId,
        id,
      ])
    ).rows.map((r: any) => r.id as string);
    const pos = Math.max(0, Math.min(input.position ?? siblings.length, siblings.length));
    siblings.splice(pos, 0, id);
    for (let i = 0; i < siblings.length; i++) await c.query('update pages set position = $2 where id = $1', [siblings[i], i]);
    await c.query('update pages set parent_id = $2 where id = $1', [id, input.parentId]);
    await audit(c, actor, 'page.move', { type: 'page', id }, { from, to: input.parentId, position: pos });
    return (await loadPage(c, id))!;
  });
  await ctx.plugins.emit({ type: 'page.moved', page: toRef(page), fromParentId: from, actorId: actor.id });
  return page;
}

/** 휴지통 이동: 하위 페이지는 상위로 끌어올린다 (Confluence 동작) */
export async function trashPage(ctx: AppCtx, actor: Actor, id: string) {
  const acc = await requirePage(ctx.db, id, actor, 'edit');
  const page = await ctx.db.tx(async (c) => {
    const cur = await loadPage(c, id, true);
    if (!cur || cur.status !== 'current') throw notFound();
    await c.query(`update pages set parent_id = $2 where parent_id = $1 and status = 'current'`, [id, cur.parent_id]);
    await c.query(`update pages set status = 'trashed', trashed_at = now(), trashed_by = $2 where id = $1`, [id, actor.id]);
    await c.query('update spaces set homepage_id = null where homepage_id = $1', [id]);
    await audit(c, actor, 'page.trash', { type: 'page', id }, { title: cur.title, spaceId: acc.spaceId });
    return cur;
  });
  await ctx.plugins.emit({ type: 'page.trashed', page: toRef(page), actorId: actor.id });
}

export async function restoreFromTrash(ctx: AppCtx, actor: Actor, id: string) {
  const cur = await loadPage(ctx.db.pool, id);
  if (!cur || cur.status !== 'trashed') throw notFound('휴지통에서 페이지를 찾을 수 없습니다.');
  await requireSpaceRole(ctx.db, cur.space_id, actor, 'admin');
  try {
    await ctx.db.tx(async (c) => {
      const parentOk = cur.parent_id ? (await c.query(`select 1 from pages where id = $1 and status = 'current'`, [cur.parent_id])).rowCount : 1;
      await c.query(`update pages set status = 'current', trashed_at = null, trashed_by = null, parent_id = $2 where id = $1`, [id, parentOk ? cur.parent_id : null]);
      await audit(c, actor, 'page.restore', { type: 'page', id }, {});
    });
  } catch (err) {
    if (isUniqueViolation(err, 'pages_title_uq')) throw conflict('같은 제목의 페이지가 이미 있어 복원할 수 없습니다. 기존 페이지 제목을 변경하세요.');
    throw err;
  }
  await ctx.plugins.emit({ type: 'page.restored', page: toRef(cur), actorId: actor.id });
}

export async function purgePage(ctx: AppCtx, actor: Actor, id: string) {
  const cur = await loadPage(ctx.db.pool, id);
  if (!cur || cur.status !== 'trashed') throw notFound('휴지통에서 페이지를 찾을 수 없습니다.');
  await requireSpaceRole(ctx.db, cur.space_id, actor, 'admin');
  await ctx.db.tx(async (c) => {
    await c.query('delete from pages where id = $1', [id]);
    await audit(c, actor, 'page.purge', { type: 'page', id }, { title: cur.title });
  });
  await ctx.plugins.emit({ type: 'page.purged', page: toRef(cur), actorId: actor.id });
}

// ---------------------------------------------------------------- 버전 관리

export async function listVersions(ctx: AppCtx, actor: Actor, id: string) {
  await requirePage(ctx.db, id, actor, 'view');
  return ctx.db.query(
    `select v.version, v.title, v.message, v.minor_edit, v.created_at, v.restored_from, v.author_id, u.display_name as author_name, length(v.body) as size
     from page_versions v left join users u on u.id = v.author_id where v.page_id = $1 order by v.version desc`,
    [id],
  );
}

export async function getVersion(ctx: AppCtx, actor: Actor, id: string, version: number) {
  await requirePage(ctx.db, id, actor, 'view');
  const v = await ctx.db.one(
    `select v.*, u.display_name as author_name from page_versions v left join users u on u.id = v.author_id where v.page_id = $1 and v.version = $2`,
    [id, version],
  );
  if (!v) throw notFound('버전을 찾을 수 없습니다.');
  return v;
}

export async function diffVersions(ctx: AppCtx, actor: Actor, id: string, from: number, to: number) {
  await requirePage(ctx.db, id, actor, 'view');
  const rows = await ctx.db.query<{ version: number; title: string; body: string }>(
    'select version, title, body from page_versions where page_id = $1 and version = any($2::int[])',
    [id, [from, to]],
  );
  const a = rows.find((r) => r.version === from);
  const b = rows.find((r) => r.version === to);
  if (!a || !b) throw notFound('비교할 버전을 찾을 수 없습니다.');
  return { from, to, titleChanged: a.title !== b.title, fromTitle: a.title, toTitle: b.title, ...diffStorage(a.body, b.body) };
}

/** 과거 버전으로 되돌리기: 이력을 지우지 않고 해당 내용으로 새 버전을 만든다. */
export async function restoreVersion(ctx: AppCtx, actor: Actor, id: string, version: number, message?: string) {
  await requirePage(ctx.db, id, actor, 'edit');
  const old = await ctx.db.one<{ title: string; body: string }>('select title, body from page_versions where page_id = $1 and version = $2', [id, version]);
  if (!old) throw notFound('버전을 찾을 수 없습니다.');
  const cur = await loadPage(ctx.db.pool, id);
  const res = await updatePage(ctx, actor, id, {
    title: old.title,
    body: old.body,
    baseVersion: cur!.current_version,
    message: message ?? `v${version} 으로 복원`,
  });
  if (!res.noChange) await ctx.db.query('update page_versions set restored_from = $3 where page_id = $1 and version = $2', [id, res.page.current_version, version]);
  return res.page;
}

// ---------------------------------------------------------------- 조회

export async function pageTree(ctx: AppCtx, actor: Actor, spaceId: string, parentId: string | null) {
  await requireSpaceRole(ctx.db, spaceId, actor, 'viewer');
  return ctx.db.query(
    `select p.id, p.title, p.parent_id, p.position, p.updated_at,
            exists(select 1 from pages c where c.parent_id = p.id and c.status = 'current') as has_children
     from pages p
     where p.space_id = $1 and p.parent_id is not distinct from $2 and p.status = 'current' and ${visibleClause('p', '$3', actor)}
     order by p.position, p.title`,
    [spaceId, parentId, actor.id],
  );
}

export async function ancestors(q: Queryable, id: string) {
  const r = await q.query(
    `with recursive chain as (
       select id, parent_id, title, 0 d from pages where id = (select parent_id from pages where id = $1)
       union all select p.id, p.parent_id, p.title, c.d + 1 from pages p join chain c on p.id = c.parent_id where c.d < 50
     ) select id, title from chain order by d desc`,
    [id],
  );
  return r.rows as { id: string; title: string }[];
}

export async function backlinks(ctx: AppCtx, actor: Actor, id: string) {
  return ctx.db.query(
    `select p.id, p.title, s.key as space_key from page_links l join pages p on p.id = l.from_page_id join spaces s on s.id = p.space_id
     where l.to_page_id = $1 and p.status = 'current' and ${visibleClause('p', '$2', actor)} order by p.title`,
    [id, actor.id],
  );
}

export type { pg };
