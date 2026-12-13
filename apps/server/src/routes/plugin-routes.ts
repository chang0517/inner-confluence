import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../context';
import { requireUser } from '../auth';
import { HttpError, notFound } from '../errors';
import { requireAdmin } from './users';

/** 플러그인이 정의한 REST 라우트를 /api/plugins/{pluginId}{path} 로 노출한다. */
export function pluginRoutes(app: FastifyInstance, ctx: AppCtx) {
  for (const plugin of ctx.plugins.all()) {
    for (const route of plugin.routes ?? []) {
      app.route({
        method: route.method,
        url: `/api/plugins/${plugin.id}${route.path}`,
        handler: async (req) => {
          if (!ctx.plugins.isEnabled(plugin.id)) throw notFound('비활성화된 플러그인입니다.');
          const access = route.access ?? 'user';
          if (access === 'user') requireUser(req.actor);
          if (access === 'admin') requireAdmin(req.actor);
          try {
            return await route.handler(
              { params: req.params as Record<string, string>, query: req.query as Record<string, string>, body: req.body, userId: req.actor.id },
              ctx.plugins.runtime(plugin.id),
            );
          } catch (err: any) {
            if (err instanceof HttpError) throw err;
            if (typeof err?.statusCode === 'number') throw new HttpError(err.statusCode, err.message);
            throw err;
          }
        },
      });
    }
  }
}
