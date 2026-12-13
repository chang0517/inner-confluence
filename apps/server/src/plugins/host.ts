import type { DomainEvent, MacroDefinition, Plugin, PluginLogger, PluginRuntime } from '@ic/plugin-sdk';
import type { Db } from '../db';
import type { Config } from '../config';

import macrosCore from '@ic/plugin-macros-core';
import notifications from '@ic/plugin-notifications';
import webhooks from '@ic/plugin-webhooks';
import jira from '@ic/plugin-jira';

export const BUILTIN_PLUGINS: Plugin[] = [macrosCore, notifications, webhooks, jira];

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description?: string;
  enabled: boolean;
  builtin: boolean;
  macros: string[];
  events: string[];
  routes: string[];
}

/**
 * 플러그인 수명주기/레지스트리. 매크로, 이벤트 구독, REST 라우트를 관리한다.
 * 비활성화는 DB(plugin_settings)에 저장되며 재기동 없이 반영된다.
 */
export class PluginHost {
  private plugins = new Map<string, { plugin: Plugin; builtin: boolean }>();
  private disabled = new Set<string>();
  private dbConfig = new Map<string, Record<string, unknown>>();
  private runtimes = new Map<string, PluginRuntime>();

  constructor(
    private db: Db,
    private cfg: Config,
    private logger: PluginLogger,
  ) {}

  async load(extra: Plugin[] = []) {
    for (const p of BUILTIN_PLUGINS) this.register(p, true);
    for (const p of extra) this.register(p, false);
    for (const mod of this.cfg.extraPlugins) {
      try {
        const m = await import(mod);
        this.register((m.default ?? m.plugin) as Plugin, false);
      } catch (err) {
        this.logger.error(`플러그인 로드 실패: ${mod}`, { error: String(err) });
      }
    }
    await this.refreshSettings();
    for (const { plugin } of this.plugins.values()) {
      if (plugin.init && this.isEnabled(plugin.id)) {
        try {
          await plugin.init(this.runtime(plugin.id));
        } catch (err) {
          this.logger.error(`플러그인 init 실패: ${plugin.id}`, { error: String(err) });
        }
      }
    }
  }

  register(plugin: Plugin, builtin: boolean) {
    if (this.plugins.has(plugin.id)) throw new Error(`중복 플러그인 id: ${plugin.id}`);
    this.plugins.set(plugin.id, { plugin, builtin });
  }

  async refreshSettings() {
    const rows = await this.db.query<{ plugin_id: string; enabled: boolean; config: Record<string, unknown> }>('select * from plugin_settings');
    this.disabled = new Set(rows.filter((r) => !r.enabled).map((r) => r.plugin_id));
    this.dbConfig = new Map(rows.map((r) => [r.plugin_id, r.config]));
  }

  isEnabled(id: string) {
    return this.plugins.has(id) && !this.disabled.has(id);
  }

  async setEnabled(id: string, enabled: boolean) {
    await this.db.query(
      `insert into plugin_settings(plugin_id, enabled) values ($1,$2) on conflict (plugin_id) do update set enabled = excluded.enabled`,
      [id, enabled],
    );
    await this.refreshSettings();
  }

  async setConfig(id: string, config: Record<string, unknown>) {
    await this.db.query(
      `insert into plugin_settings(plugin_id, config) values ($1,$2) on conflict (plugin_id) do update set config = excluded.config`,
      [id, JSON.stringify(config)],
    );
    await this.refreshSettings();
  }

  configOf(id: string): Record<string, unknown> {
    return { ...(this.cfg.pluginConfig[id] ?? {}), ...(this.dbConfig.get(id) ?? {}) };
  }

  /** 활성 플러그인의 매크로 (이름 및 별칭 → 정의) */
  macros(): Map<string, MacroDefinition> {
    const map = new Map<string, MacroDefinition>();
    for (const { plugin } of this.plugins.values()) {
      if (!this.isEnabled(plugin.id)) continue;
      for (const m of plugin.macros ?? []) {
        map.set(m.name.toLowerCase(), m);
        for (const a of m.aliases ?? []) if (!map.has(a.toLowerCase())) map.set(a.toLowerCase(), m);
      }
    }
    return map;
  }

  list(): PluginInfo[] {
    return [...this.plugins.values()].map(({ plugin, builtin }) => ({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      enabled: this.isEnabled(plugin.id),
      builtin,
      macros: (plugin.macros ?? []).map((m) => m.name),
      events: Object.keys(plugin.on ?? {}),
      routes: (plugin.routes ?? []).map((r) => `${r.method} ${r.path}`),
    }));
  }

  get(id: string) {
    return this.plugins.get(id)?.plugin;
  }

  all() {
    return [...this.plugins.values()].map((p) => p.plugin);
  }

  /** 도메인 이벤트 발행. 플러그인 오류는 격리되어 본 요청에 영향을 주지 않는다. */
  async emit(event: DomainEvent): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    for (const { plugin } of this.plugins.values()) {
      if (!this.isEnabled(plugin.id)) continue;
      const h = (plugin.on as any)?.[event.type] as ((e: DomainEvent, rt: PluginRuntime) => unknown) | undefined;
      if (!h) continue;
      tasks.push(
        Promise.resolve()
          .then(() => h(event, this.runtime(plugin.id)))
          .catch((err) => this.logger.error(`플러그인 이벤트 처리 실패: ${plugin.id}/${event.type}`, { error: String(err) })),
      );
    }
    await Promise.all(tasks);
  }

  runtime(pluginId: string): PluginRuntime {
    const cached = this.runtimes.get(pluginId);
    if (cached) return { ...cached, config: this.configOf(pluginId) };
    const db = this.db;
    const logger = this.logger;
    const rt: PluginRuntime = {
      pluginId,
      config: this.configOf(pluginId),
      publicBaseUrl: this.cfg.publicBaseUrl,
      logger: {
        info: (m, e) => logger.info(`[${pluginId}] ${m}`, e),
        warn: (m, e) => logger.warn(`[${pluginId}] ${m}`, e),
        error: (m, e) => logger.error(`[${pluginId}] ${m}`, e),
      },
      kv: {
        async get(key) {
          const r = await db.one('select value from plugin_kv where plugin_id = $1 and key = $2', [pluginId, key]);
          return (r?.value ?? null) as any;
        },
        async set(key, value) {
          await db.query(
            'insert into plugin_kv(plugin_id, key, value) values ($1,$2,$3) on conflict (plugin_id, key) do update set value = excluded.value',
            [pluginId, key, JSON.stringify(value)],
          );
        },
        async delete(key) {
          await db.query('delete from plugin_kv where plugin_id = $1 and key = $2', [pluginId, key]);
        },
      },
      async notify(userId, n) {
        await db.query('insert into notifications(user_id, title, body, link) values ($1,$2,$3,$4)', [userId, n.title, n.body ?? null, n.link ?? null]);
      },
      async watchersOf(pageId) {
        const rows = await db.query<{ user_id: string }>(
          `select distinct w.user_id from watches w
           left join pages p on p.id = $1
           where w.page_id = $1 or w.space_id = p.space_id`,
          [pageId],
        );
        return rows.map((r) => r.user_id);
      },
    };
    this.runtimes.set(pluginId, rt);
    return rt;
  }
}
