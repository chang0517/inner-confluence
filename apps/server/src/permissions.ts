import type { Db } from './db';
import type { Actor } from './auth';
import { forbidden, notFound, unauthorized } from './errors';

export type SpaceRole = 'viewer' | 'commenter' | 'editor' | 'admin';
export const ROLE_RANK: Record<SpaceRole, number> = { viewer: 1, commenter: 2, editor: 3, admin: 4 };

export async function spaceRank(db: Db, spaceId: string, actor: Actor): Promise<number> {
  if (actor.isAdmin) return 4;
  const r = await db.one<{ rank: number }>('select ic_space_rank($1, $2) as rank', [spaceId, actor.id]);
  return r?.rank ?? 0;
}

export async function requireSpaceRole(db: Db, spaceId: string, actor: Actor, role: SpaceRole) {
  const rank = await spaceRank(db, spaceId, actor);
  if (rank >= ROLE_RANK[role]) return rank;
  if (rank === 0) {
    if (!actor.id) throw unauthorized();
    throw notFound('공간을 찾을 수 없습니다.');
  }
  throw forbidden(`이 작업에는 공간 ${role} 권한이 필요합니다.`);
}

export interface PageAccess {
  spaceRank: number;
  canView: boolean;
  canComment: boolean;
  canEdit: boolean;
  canAdmin: boolean;
}

export async function pageAccess(db: Db, pageId: string, actor: Actor): Promise<PageAccess & { spaceId: string } | null> {
  const row = await db.one<{ space_id: string; rank: number; visible: boolean; editable: boolean }>(
    `select p.space_id, ic_space_rank(p.space_id, $2) as rank, ic_page_visible(p.id, $2) as visible, ic_page_editable(p.id, $2) as editable
     from pages p where p.id = $1`,
    [pageId, actor.id],
  );
  if (!row) return null;
  if (actor.isAdmin) return { spaceId: row.space_id, spaceRank: 4, canView: true, canComment: true, canEdit: true, canAdmin: true };
  const canView = row.rank >= 1 && row.visible;
  return {
    spaceId: row.space_id,
    spaceRank: row.rank,
    canView,
    canComment: canView && row.rank >= 2 && !!actor.id,
    canEdit: canView && row.rank >= 3 && row.editable,
    canAdmin: canView && row.rank >= 4,
  };
}

export async function requirePage(db: Db, pageId: string, actor: Actor, need: 'view' | 'comment' | 'edit' | 'admin') {
  const acc = await pageAccess(db, pageId, actor);
  if (!acc || !acc.canView) {
    if (!actor.id) throw unauthorized();
    throw notFound('페이지를 찾을 수 없습니다.');
  }
  const ok = need === 'view' || (need === 'comment' && acc.canComment) || (need === 'edit' && acc.canEdit) || (need === 'admin' && acc.canAdmin);
  if (!ok) throw forbidden();
  return acc;
}

/** SQL 조건: 행 별칭 p 의 페이지가 actor 에게 보이는지 */
export function visibleClause(alias: string, actorParam: string, actor: Actor): string {
  // 파라미터 개수를 맞추기 위해 관리자도 파라미터를 참조한다
  if (actor.isAdmin) return `(true or ${actorParam}::uuid is null)`;
  return `(ic_space_rank(${alias}.space_id, ${actorParam}) >= 1 and ic_page_visible(${alias}.id, ${actorParam}))`;
}
