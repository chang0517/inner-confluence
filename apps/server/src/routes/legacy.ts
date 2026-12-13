import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppCtx } from '../context';
import { decodeTinyLink, mapGet } from '../services/legacy';
import { spaceByKey } from '../services/pages';
import { pagePath } from '../services/render';

/**
 * 구 Confluence URL 호환. 사내 문서/메신저/코드에 남아 있는 기존 링크가 계속 동작하도록 리다이렉트한다.
 * DNS(예: wiki.company.com)를 새 서버로 돌리면 기존 링크가 그대로 살아난다.
 */
export function legacyRoutes(app: FastifyInstance, ctx: AppCtx) {
  const toLegacyPage = async (reply: FastifyReply, legacyId: string | null | undefined) => {
    if (!legacyId) return reply.code(404).send({ message: '페이지를 찾을 수 없습니다.' });
    const m = await mapGet(ctx.db.pool, 'confluence', 'page', legacyId);
    if (!m) return reply.code(404).send({ message: `이관되지 않은 페이지입니다 (원본 ID ${legacyId}).` });
    const p = await ctx.db.one('select p.id, s.key from pages p join spaces s on s.id = p.space_id where p.id = $1', [m.new_id]);
    if (!p) return reply.code(404).send({ message: '페이지를 찾을 수 없습니다.' });
    return reply.redirect(pagePath({ id: p.id, spaceKey: p.key }), 301);
  };

  const toSpace = async (reply: FastifyReply, key: string) => {
    const s = await spaceByKey(ctx.db.pool, key);
    if (!s) return reply.code(404).send({ message: '공간을 찾을 수 없습니다.' });
    return reply.redirect(`/spaces/${encodeURIComponent(s.key)}`, 301);
  };

  const toTitle = async (reply: FastifyReply, key: string, title: string) => {
    const t = decodeURIComponent(title.replace(/\+/g, ' '));
    const p = await ctx.db.one(
      `select p.id, s.key from pages p join spaces s on s.id = p.space_id where upper(s.key) = upper($1) and lower(p.title) = lower($2) and p.status = 'current'`,
      [key, t],
    );
    if (!p) return toSpace(reply, key);
    return reply.redirect(pagePath({ id: p.id, spaceKey: p.key }), 301);
  };

  for (const prefix of ['', '/wiki']) {
    app.get(`${prefix}/spaces/:key/pages/:legacyId`, (req, reply) => {
      const id = (req.params as any).legacyId as string;
      if (!/^\d+$/.test(id)) return reply.callNotFound();
      return toLegacyPage(reply, id);
    });
    app.get(`${prefix}/spaces/:key/pages/:legacyId/*`, (req, reply) => toLegacyPage(reply, (req.params as any).legacyId));
    app.get(`${prefix}/pages/viewpage.action`, (req, reply) => {
      const q = req.query as any;
      if (q.pageId) return toLegacyPage(reply, String(q.pageId));
      if (q.spaceKey && q.title) return toTitle(reply, q.spaceKey, q.title);
      return reply.code(404).send();
    });
    app.get(`${prefix}/display/:key`, (req, reply) => toSpace(reply, (req.params as any).key));
    app.get(`${prefix}/display/:key/:title`, (req, reply) => toTitle(reply, (req.params as any).key, (req.params as any).title));
    app.get(`${prefix}/spaces/:key/overview`, (req, reply) => toSpace(reply, (req.params as any).key));
    app.get(`${prefix}/x/:tiny`, (req, reply) => toLegacyPage(reply, decodeTinyLink((req.params as any).tiny)));
  }
}
