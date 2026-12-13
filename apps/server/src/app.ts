import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type { Plugin } from '@ic/plugin-sdk';
import { loadConfig, type Config } from './config';
import { Db, migrate } from './db';
import { hashPassword, resolveActor, type Actor } from './auth';
import { HttpError } from './errors';
import { PluginHost } from './plugins/host';
import { createBlobStorage, type BlobStorage } from './storage/blob';
import type { AppCtx } from './context';
import { authRoutes } from './routes/auth';
import { userRoutes } from './routes/users';
import { spaceRoutes } from './routes/spaces';
import { pageRoutes } from './routes/pages';
import { commentRoutes } from './routes/comments';
import { attachmentRoutes } from './routes/attachments';
import { adminRoutes } from './routes/admin';
import { importRoutes } from './routes/import';
import { legacyRoutes } from './routes/legacy';
import { pluginRoutes } from './routes/plugin-routes';

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor;
  }
}

export interface BuildOptions {
  config?: Partial<Config>;
  plugins?: Plugin[];
  blobs?: BlobStorage;
  logger?: boolean;
  runMigrations?: boolean;
}

export async function buildApp(opts: BuildOptions = {}): Promise<{ app: FastifyInstance; ctx: AppCtx }> {
  const cfg = loadConfig(opts.config);
  const app = Fastify({
    logger: opts.logger ?? true,
    bodyLimit: 20 * 1024 * 1024,
    trustProxy: true,
    // 이관 데이터 문서 ID 등 긴 URL 허용
    routerOptions: { maxParamLength: 500 },
  });
  const db = new Db(cfg.databaseUrl);
  if (opts.runMigrations !== false) await migrate(db, (m) => app.log.info(m));

  const log = {
    info: (m: string, e?: Record<string, unknown>) => app.log.info(e ?? {}, m),
    warn: (m: string, e?: Record<string, unknown>) => app.log.warn(e ?? {}, m),
    error: (m: string, e?: Record<string, unknown>) => app.log.error(e ?? {}, m),
  };
  const plugins = new PluginHost(db, cfg, log);
  await plugins.load(opts.plugins ?? []);
  const ctx: AppCtx = { db, cfg, plugins, blobs: opts.blobs ?? createBlobStorage(cfg), log };

  if (cfg.bootstrapAdmin) {
    const exists = await db.one('select 1 from users where is_admin limit 1');
    if (!exists) {
      await db.query(
        `insert into users(email, display_name, password_hash, is_admin) values ($1, '관리자', $2, true)
         on conflict (lower(email)) do update set is_admin = true`,
        [cfg.bootstrapAdmin.email, await hashPassword(cfg.bootstrapAdmin.password)],
      );
      app.log.info(`초기 관리자 계정 생성: ${cfg.bootstrapAdmin.email}`);
    }
  }

  await app.register(cookie, { secret: cfg.sessionSecret });
  await app.register(multipart, { limits: { fileSize: cfg.maxUploadBytes, files: 20 } });

  app.decorateRequest('actor', null as unknown as Actor);
  app.addHook('onRequest', async (req) => {
    req.actor = await resolveActor(db, cfg, req);
  });
  // 상태 변경 요청에 대한 CSRF 방어: 쿠키 인증 시 동일 출처 헤더 요구
  app.addHook('preHandler', async (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    if (req.headers.authorization) return;
    if (!req.cookies?.ic_session) return;
    if (req.headers['x-requested-with'] !== 'inner-confluence') {
      throw new HttpError(403, 'CSRF 헤더(X-Requested-With)가 필요합니다.', 'csrf');
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    }
    const status = (err as any).statusCode;
    if (typeof status === 'number' && status < 500) {
      return reply.code(status).send({ error: 'request_error', message: (err as Error).message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: '서버 오류가 발생했습니다.' });
  });

  app.get('/api/health', async () => {
    await db.query('select 1');
    return { ok: true, version: process.env.npm_package_version ?? '0.1.0' };
  });

  authRoutes(app, ctx);
  userRoutes(app, ctx);
  spaceRoutes(app, ctx);
  pageRoutes(app, ctx);
  commentRoutes(app, ctx);
  attachmentRoutes(app, ctx);
  adminRoutes(app, ctx);
  importRoutes(app, ctx);
  pluginRoutes(app, ctx);
  legacyRoutes(app, ctx);

  // 웹 SPA 정적 파일 제공 (빌드 결과가 있을 때)
  const webDir = cfg.webDistDir ?? path.resolve(process.cwd(), '../web/dist');
  if (fs.existsSync(path.join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, wildcard: true, index: false });
    app.get('/', (_req, reply) => reply.sendFile('index.html'));
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found', message: '찾을 수 없습니다.' });
      return reply.sendFile('index.html');
    });
  }

  app.addHook('onClose', async () => {
    await db.close();
  });
  return { app, ctx };
}
