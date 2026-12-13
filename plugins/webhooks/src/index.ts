import { createHmac } from 'node:crypto';
import { definePlugin, type DomainEvent, type PluginRuntime } from '@ic/plugin-sdk';

/**
 * 외부 시스템(Slack, Teams, CI 등)으로 도메인 이벤트를 전달하는 웹훅 플러그인.
 * 구독 정보는 플러그인 KV 저장소에 저장되며 관리자 API로 관리한다.
 *   GET    /api/plugins/webhooks/subscriptions
 *   POST   /api/plugins/webhooks/subscriptions   { url, events: ["page.updated"], secret?, spaceKey? }
 *   DELETE /api/plugins/webhooks/subscriptions/:id
 * 요청 헤더 X-IC-Signature: sha256=HMAC(secret, body)
 */
interface Subscription {
  id: string;
  url: string;
  events: string[];
  secret?: string;
  spaceKey?: string;
  createdAt: string;
}

const KEY = 'subscriptions';

async function list(rt: PluginRuntime): Promise<Subscription[]> {
  return (await rt.kv.get<Subscription[]>(KEY)) ?? [];
}

export function sign(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

async function deliver(event: DomainEvent, rt: PluginRuntime) {
  const subs = await list(rt);
  const spaceKey = 'page' in event ? event.page.spaceKey : 'spaceKey' in event ? event.spaceKey : undefined;
  const targets = subs.filter((s) => (s.events.includes('*') || s.events.includes(event.type)) && (!s.spaceKey || s.spaceKey === spaceKey));
  await Promise.all(
    targets.map(async (s) => {
      const body = JSON.stringify({ event: event.type, payload: event, sentAt: new Date().toISOString() });
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'inner-confluence-webhook/1' };
      if (s.secret) headers['x-ic-signature'] = sign(s.secret, body);
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(s.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
          if (res.ok) return;
          rt.logger.warn('webhook 응답 오류', { url: s.url, status: res.status, attempt });
        } catch (err) {
          rt.logger.warn('webhook 전송 실패', { url: s.url, error: String(err), attempt });
        }
        await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
      }
    }),
  );
}

const handler = (e: DomainEvent, rt: PluginRuntime) => {
  // 이벤트 처리는 요청 흐름을 막지 않도록 비동기로 수행
  void deliver(e, rt).catch((err) => rt.logger.error('webhook 처리 오류', { error: String(err) }));
};

export default definePlugin({
  id: 'webhooks',
  name: '웹훅',
  version: '0.1.0',
  description: '페이지/댓글/첨부 이벤트를 외부 URL로 전달합니다.',
  on: {
    'page.created': handler,
    'page.updated': handler,
    'page.moved': handler,
    'page.trashed': handler,
    'page.restored': handler,
    'page.purged': handler,
    'comment.created': handler,
    'attachment.created': handler,
    'space.created': handler,
  },
  routes: [
    { method: 'GET', path: '/subscriptions', access: 'admin', handler: (_req, rt) => list(rt) },
    {
      method: 'POST',
      path: '/subscriptions',
      access: 'admin',
      handler: async (req, rt) => {
        const b = (req.body ?? {}) as Partial<Subscription>;
        if (!b.url || !/^https?:\/\//.test(b.url)) throw Object.assign(new Error('url 이 필요합니다'), { statusCode: 400 });
        const sub: Subscription = {
          id: crypto.randomUUID(),
          url: b.url,
          events: Array.isArray(b.events) && b.events.length ? b.events.map(String) : ['*'],
          secret: b.secret,
          spaceKey: b.spaceKey,
          createdAt: new Date().toISOString(),
        };
        await rt.kv.set(KEY, [...(await list(rt)), sub]);
        return { ...sub, secret: sub.secret ? '***' : undefined };
      },
    },
    {
      method: 'DELETE',
      path: '/subscriptions/:id',
      access: 'admin',
      handler: async (req, rt) => {
        await rt.kv.set(KEY, (await list(rt)).filter((s) => s.id !== req.params.id));
        return { ok: true };
      },
    },
  ],
});
