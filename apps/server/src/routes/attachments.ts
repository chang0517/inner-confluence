import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { requireUser, type Actor } from '../auth';
import { audit } from '../audit';
import { badRequest, notFound } from '../errors';
import { requirePage } from '../permissions';
import { loadPage, toRef } from '../services/pages';
import { parse, z } from './util';

export function safeFileName(name: string): string {
  const n = name.replace(/[\\/\u0000-\u001f]/g, '_').trim();
  if (!n || n === '.' || n === '..') throw badRequest('잘못된 파일 이름입니다.');
  return n.slice(0, 255);
}

/** 첨부 저장(새 파일 또는 같은 이름이면 새 버전). 이관 도구도 사용한다. */
export async function storeAttachment(
  ctx: AppCtx,
  actor: Actor,
  pageId: string,
  file: { fileName: string; mediaType: string; data: Buffer; comment?: string },
  meta: { authorId?: string | null; createdAt?: string; skipEvents?: boolean } = {},
) {
  const fileName = safeFileName(file.fileName);
  const blob = await ctx.blobs.put(file.data);
  const author = meta.authorId !== undefined ? meta.authorId : actor.id;
  const at = meta.createdAt ?? new Date().toISOString();
  const att = await ctx.db.tx(async (c) => {
    const existing = (await c.query('select * from attachments where page_id = $1 and lower(file_name) = lower($2) and not deleted for update', [pageId, fileName])).rows[0];
    let id: string;
    let version: number;
    if (existing) {
      id = existing.id;
      version = existing.current_version + 1;
      await c.query('update attachments set current_version = $2, size = $3, media_type = $4, updated_at = $5 where id = $1', [id, version, blob.size, file.mediaType, at]);
    } else {
      version = 1;
      id = (
        await c.query(
          'insert into attachments(page_id, file_name, media_type, size, created_by, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$6) returning id',
          [pageId, fileName, file.mediaType, blob.size, author, at],
        )
      ).rows[0].id;
    }
    await c.query(
      `insert into attachment_versions(attachment_id, version, storage_key, size, sha256, media_type, comment, author_id, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, version, blob.key, blob.size, blob.sha256, file.mediaType, file.comment ?? '', author, at],
    );
    await audit(c, actor, 'attachment.upload', { type: 'attachment', id }, { pageId, fileName, version });
    return { id, version, fileName, size: blob.size, sha256: blob.sha256 };
  });
  if (!meta.skipEvents) {
    const page = await loadPage(ctx.db.pool, pageId);
    await ctx.plugins.emit({ type: 'attachment.created', page: toRef(page!), attachmentId: att.id, fileName, actorId: actor.id });
  }
  return att;
}

export function attachmentRoutes(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/pages/:id/attachments', async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await requirePage(ctx.db, id, req.actor, 'view');
    return ctx.db.query(
      `select a.id, a.file_name, a.media_type, a.size, a.current_version as version, a.created_at, a.updated_at, u.display_name as created_by_name
       from attachments a left join users u on u.id = a.created_by where a.page_id = $1 and not a.deleted order by a.file_name`,
      [id],
    );
  });

  app.post('/api/pages/:id/attachments', async (req) => {
    requireUser(req.actor);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await requirePage(ctx.db, id, req.actor, 'edit');
    const out = [];
    for await (const part of req.parts()) {
      if (part.type !== 'file') continue;
      const data = await part.toBuffer();
      out.push(await storeAttachment(ctx, req.actor, id, { fileName: part.filename, mediaType: part.mimetype || 'application/octet-stream', data }));
    }
    if (!out.length) throw badRequest('업로드할 파일이 없습니다.');
    return out;
  });

  const loadAtt = async (id: string, actor: Actor) => {
    const a = await ctx.db.one('select * from attachments where id = $1', [id]);
    if (!a || a.deleted) throw notFound('첨부파일을 찾을 수 없습니다.');
    await requirePage(ctx.db, a.page_id, actor, 'view');
    return a;
  };

  app.get('/api/attachments/:id/versions', async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await loadAtt(id, req.actor);
    return ctx.db.query(
      `select v.version, v.size, v.sha256, v.media_type, v.comment, v.created_at, u.display_name as author_name
       from attachment_versions v left join users u on u.id = v.author_id where v.attachment_id = $1 order by v.version desc`,
      [id],
    );
  });

  app.get('/api/attachments/:id/download', async (req, reply) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const q = parse(z.object({ version: z.coerce.number().int().optional(), inline: z.coerce.boolean().optional() }), req.query);
    const a = await loadAtt(id, req.actor);
    const v = await ctx.db.one('select * from attachment_versions where attachment_id = $1 and version = $2', [id, q.version ?? a.current_version]);
    if (!v) throw notFound();
    const inlineTypes = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/;
    const disposition = q.inline !== false && inlineTypes.test(v.media_type) ? 'inline' : 'attachment';
    reply
      .header('content-type', v.media_type)
      .header('content-length', String(v.size))
      .header('content-disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(a.file_name)}`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=3600')
      .header('etag', `"${v.sha256}"`);
    return reply.send(await ctx.blobs.get(v.storage_key));
  });

  app.delete('/api/attachments/:id', async (req) => {
    requireUser(req.actor);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const a = await ctx.db.one('select * from attachments where id = $1', [id]);
    if (!a || a.deleted) throw notFound();
    await requirePage(ctx.db, a.page_id, req.actor, 'edit');
    await ctx.db.query('update attachments set deleted = true where id = $1', [id]);
    await audit(ctx.db, req.actor, 'attachment.delete', { type: 'attachment', id }, { fileName: a.file_name });
    return { ok: true };
  });
}
