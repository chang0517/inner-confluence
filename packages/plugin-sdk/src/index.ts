/**
 * Inner Confluence 플러그인 SDK.
 *
 * 플러그인은 세 가지 방식으로 플랫폼을 확장한다.
 *  1. 매크로(macros): 본문 안의 <ic-macro data-name="..."> 요소를 HTML로 렌더링한다.
 *  2. 이벤트 훅(on): 페이지 생성/수정/삭제, 댓글 등 도메인 이벤트에 반응한다.
 *  3. 라우트(routes): /api/plugins/{pluginId}/... 아래에 REST 엔드포인트를 추가한다.
 */

export interface PageRef {
  id: string;
  spaceKey: string;
  title: string;
  parentId: string | null;
  version: number;
}

export interface PageSummary extends PageRef {
  updatedAt: string;
  updatedBy: string | null;
  excerpt?: string;
}

export interface AttachmentSummary {
  id: string;
  fileName: string;
  mediaType: string;
  size: number;
  url: string;
  version: number;
  createdAt: string;
}

export interface Heading {
  level: number;
  text: string;
  anchor: string;
}

/** 매크로 렌더링 시 플랫폼이 제공하는 읽기 전용 API. 권한 검사는 플랫폼이 수행한다. */
export interface RenderServices {
  getChildren(pageId: string): Promise<PageSummary[]>;
  getPageByTitle(spaceKey: string, title: string): Promise<PageRef | null>;
  /** 렌더링된 본문(HTML). 권한이 없으면 null. 재귀 포함 깊이는 플랫폼이 제한한다. */
  renderPage(pageId: string): Promise<string | null>;
  /** 페이지 본문에서 excerpt 매크로의 내용 (렌더링된 HTML). */
  getExcerpt(pageId: string, name?: string): Promise<string | null>;
  listAttachments(pageId: string): Promise<AttachmentSummary[]>;
  recentlyUpdated(opts: { spaceKey?: string; limit: number; labels?: string[] }): Promise<PageSummary[]>;
  pagesByLabel(opts: { labels: string[]; spaceKey?: string; limit: number }): Promise<PageSummary[]>;
  pageUrl(page: Pick<PageRef, 'id' | 'spaceKey'>): string;
  config(pluginId: string): Record<string, unknown>;
}

export interface MacroContext {
  /** 매크로 파라미터 (문자열 값) */
  params: Record<string, string>;
  /** 이미 렌더링된 본문 HTML (rich-text 매크로) */
  body: string;
  /** 본문의 순수 텍스트 (plain-text 매크로: code, noformat 등) */
  bodyText: string;
  page: PageRef;
  headings: Heading[];
  services: RenderServices;
  /** 렌더링 깊이 (include 계열 매크로 재귀 방지용) */
  depth: number;
  escape(text: string): string;
}

export interface MacroParamDef {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'enum' | 'page' | 'label' | 'space';
  label?: string;
  required?: boolean;
  default?: string;
  options?: string[];
}

export interface MacroDefinition {
  name: string;
  /** Confluence 매크로 이름 별칭 (이관 시 매핑) */
  aliases?: string[];
  title: string;
  description?: string;
  category?: 'formatting' | 'navigation' | 'reporting' | 'media' | 'integration' | 'other';
  bodyType: 'none' | 'rich' | 'plain';
  params?: MacroParamDef[];
  render(ctx: MacroContext): string | Promise<string>;
}

export type DomainEvent =
  | { type: 'page.created'; page: PageRef; actorId: string | null }
  | { type: 'page.updated'; page: PageRef; previousVersion: number; actorId: string | null; message?: string }
  | { type: 'page.moved'; page: PageRef; fromParentId: string | null; actorId: string | null }
  | { type: 'page.trashed'; page: PageRef; actorId: string | null }
  | { type: 'page.restored'; page: PageRef; actorId: string | null }
  | { type: 'page.purged'; page: PageRef; actorId: string | null }
  | { type: 'comment.created'; page: PageRef; commentId: string; actorId: string | null }
  | { type: 'attachment.created'; page: PageRef; attachmentId: string; fileName: string; actorId: string | null }
  | { type: 'space.created'; spaceKey: string; actorId: string | null };

export type DomainEventType = DomainEvent['type'];

export interface PluginLogger {
  info(msg: string, extra?: Record<string, unknown>): void;
  warn(msg: string, extra?: Record<string, unknown>): void;
  error(msg: string, extra?: Record<string, unknown>): void;
}

export interface PluginRouteRequest {
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  body: unknown;
  userId: string | null;
}

export interface PluginRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** /api/plugins/{pluginId} 아래 상대 경로. 예: '/status' */
  path: string;
  /** 접근 수준 (기본 'user': 로그인 사용자) */
  access?: 'public' | 'user' | 'admin';
  handler(req: PluginRouteRequest, ctx: PluginRuntime): unknown | Promise<unknown>;
}

/** 플러그인이 런타임에 받는 플랫폼 기능 */
export interface PluginRuntime {
  pluginId: string;
  config: Record<string, unknown>;
  logger: PluginLogger;
  /** 플러그인 전용 key-value 저장소 */
  kv: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
  };
  /** 사용자에게 알림 생성 */
  notify(userId: string, notification: { title: string; body?: string; link?: string }): Promise<void>;
  /** 페이지 감시자 목록 */
  watchersOf(pageId: string): Promise<string[]>;
  publicBaseUrl: string;
}

export interface Plugin {
  id: string;
  name: string;
  version: string;
  description?: string;
  macros?: MacroDefinition[];
  on?: Partial<{ [K in DomainEventType]: (event: Extract<DomainEvent, { type: K }>, rt: PluginRuntime) => void | Promise<void> }>;
  routes?: PluginRoute[];
  /** 서버 기동 시 1회 호출 */
  init?(rt: PluginRuntime): void | Promise<void>;
}

export function definePlugin(plugin: Plugin): Plugin {
  if (!/^[a-z][a-z0-9-]*$/.test(plugin.id)) {
    throw new Error(`플러그인 id는 소문자/숫자/하이픈만 허용됩니다: ${plugin.id}`);
  }
  return plugin;
}

export function defineMacro(macro: MacroDefinition): MacroDefinition {
  return macro;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
