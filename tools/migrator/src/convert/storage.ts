import { parseDocument } from 'htmlparser2';
import { decodeHTMLStrict } from 'entities';
import { isTag, isText, type ChildNode, type Element } from 'domhandler';

/**
 * Confluence storage format(XHTML + ac:/ri: 확장) → IC storage format 변환기.
 * 참고: https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html
 */

export interface ConvertContext {
  /** 원본 사용자 식별자(accountId/userkey/username) → 신규 사용자 id */
  resolveUser(legacy: string): string | null;
  /** 원본 Confluence 호스트 (절대 URL 링크를 내부 링크로 바꾸기 위함). 예: ["company.atlassian.net", "wiki.company.com"] */
  legacyHosts?: string[];
  /** 현재 페이지의 공간 키 */
  spaceKey: string;
}

export interface ConvertStats {
  macros: Record<string, number>;
  unknownElements: Record<string, number>;
  userMentionsUnresolved: number;
  links: { page: number; attachment: number; legacyUrl: number };
}

/** Confluence 매크로 이름 → IC 매크로 이름 (명시되지 않으면 동일 이름 사용) */
export const MACRO_NAME_MAP: Record<string, string> = {
  'details': 'panel',
  'section': 'layout-section',
  'column': 'layout-cell',
  'jiraissues': 'jira',
  'children-display': 'children',
  'show-if': 'panel',
  'view-file': 'attachments',
  'viewpdf': 'attachments',
  'expand-ui': 'expand',
  'info-macro': 'info',
};

/** 매크로별 기본(이름 없는) 파라미터의 의미 */
const DEFAULT_PARAM: Record<string, string> = {
  include: 'page',
  'excerpt-include': 'page',
  anchor: '',
  'contentbylabel': 'labels',
};

const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/** XML 파서가 모르는 HTML 이름 엔티티(&nbsp; 등)를 숫자 참조로 바꾼다 */
function normalizeEntities(s: string): string {
  return s.replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m, name) => {
    if (XML_ENTITIES.has(name)) return m;
    const dec = decodeHTMLStrict(m);
    if (dec === m) return `&amp;${name};`;
    return [...dec].map((ch) => `&#${ch.codePointAt(0)};`).join('');
  });
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;');

const HTML_VOID = new Set(['br', 'hr', 'img', 'col']);

export function convertStorage(input: string, ctx: ConvertContext, stats: ConvertStats = newStats()): string {
  const doc = parseDocument(`<root>${normalizeEntities(input)}</root>`, { xmlMode: true, recognizeCDATA: true, decodeEntities: true });
  const root = doc.children.find(isTag)!;
  return convertNodes(root.children, ctx, stats);
}

export function newStats(): ConvertStats {
  return { macros: {}, unknownElements: {}, userMentionsUnresolved: 0, links: { page: 0, attachment: 0, legacyUrl: 0 } };
}

function textOf(nodes: ChildNode[]): string {
  return nodes
    .map((n) => {
      if (isText(n)) return n.data;
      if (n.type === 'cdata') return textOf((n as any).children);
      if (isTag(n)) return textOf(n.children);
      return '';
    })
    .join('');
}

function child(el: Element, name: string): Element | undefined {
  return el.children.find((c): c is Element => isTag(c) && c.name === name);
}

function children(el: Element, name: string): Element[] {
  return el.children.filter((c): c is Element => isTag(c) && c.name === name);
}

function convertNodes(nodes: ChildNode[], ctx: ConvertContext, stats: ConvertStats): string {
  return nodes.map((n) => convertNode(n, ctx, stats)).join('');
}

function convertNode(n: ChildNode, ctx: ConvertContext, stats: ConvertStats): string {
  if (isText(n)) return esc(n.data);
  if (n.type === 'cdata') return esc(textOf((n as any).children));
  if (!isTag(n)) return '';
  const name = n.name.toLowerCase();

  if (name.startsWith('ac:') || name.startsWith('ri:')) return convertConfluenceElement(n, name, ctx, stats);

  // 일반 HTML 요소
  const attrs: Record<string, string> = { ...n.attribs };
  if (name === 'a' && attrs.href) {
    const legacy = legacyPageIdFromUrl(attrs.href, ctx.legacyHosts ?? []);
    if (legacy) {
      stats.links.legacyUrl++;
      delete attrs.href;
      attrs['data-ic-legacy-page'] = legacy.pageId;
      if (legacy.anchor) attrs['data-ic-anchor'] = legacy.anchor;
    }
  }
  const attrStr = Object.entries(attrs)
    .filter(([k]) => !k.includes(':'))
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('');
  if (HTML_VOID.has(name)) return `<${name}${attrStr}>`;
  return `<${name}${attrStr}>${convertNodes(n.children, ctx, stats)}</${name}>`;
}

/** 구 Confluence URL 에서 페이지 id 추출 */
export function legacyPageIdFromUrl(href: string, hosts: string[]): { pageId: string; anchor?: string } | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (!hosts.some((h) => u.host.toLowerCase() === h.toLowerCase())) return null;
  const anchor = u.hash ? decodeURIComponent(u.hash.slice(1)) : undefined;
  const m = /\/spaces\/[^/]+\/pages\/(\d+)/.exec(u.pathname);
  if (m) return { pageId: m[1], anchor };
  if (/viewpage\.action$/.test(u.pathname) && u.searchParams.get('pageId')) return { pageId: u.searchParams.get('pageId')!, anchor };
  return null;
}

function resourceAttrs(res: Element | undefined, ctx: ConvertContext, stats: ConvertStats): Record<string, string> | null {
  if (!res) return null;
  const a = res.attribs;
  switch (res.name) {
    case 'ri:page':
    case 'ri:blog-post': {
      stats.links.page++;
      return { 'data-ic-space': a['ri:space-key'] || ctx.spaceKey, 'data-ic-title': a['ri:content-title'] ?? '' };
    }
    case 'ri:content-entity':
      stats.links.page++;
      return { 'data-ic-legacy-page': a['ri:content-id'] ?? '' };
    case 'ri:attachment': {
      stats.links.attachment++;
      const out: Record<string, string> = { 'data-ic-attachment': a['ri:filename'] ?? '' };
      const pg = child(res, 'ri:page');
      if (pg) {
        out['data-ic-space'] = pg.attribs['ri:space-key'] || ctx.spaceKey;
        out['data-ic-attachment-title'] = pg.attribs['ri:content-title'] ?? '';
      }
      const ce = child(res, 'ri:content-entity');
      if (ce) out['data-ic-attachment-page'] = ce.attribs['ri:content-id'];
      return out;
    }
    case 'ri:url':
      return { href: a['ri:value'] ?? '' };
    case 'ri:space':
      return { href: `/spaces/${encodeURIComponent(a['ri:space-key'] ?? '')}` };
    case 'ri:user': {
      const legacy = a['ri:account-id'] || a['ri:userkey'] || a['ri:username'] || '';
      const id = ctx.resolveUser(legacy);
      if (!id) stats.userMentionsUnresolved++;
      return { 'data-ic-user': id ?? `unresolved:${legacy}` };
    }
    default:
      return null;
  }
}

const attrString = (attrs: Record<string, string>) =>
  Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('');

/** 매크로 파라미터 값: 문자열 또는 ri:* 참조 */
function paramValue(p: Element, ctx: ConvertContext): string {
  const res = p.children.find((c): c is Element => isTag(c));
  if (!res) return textOf(p.children).trim();
  const link = res.name === 'ac:link' ? res.children.find((c): c is Element => isTag(c)) : res;
  if (!link) return textOf(p.children).trim();
  const a = link.attribs;
  switch (link.name) {
    case 'ri:page':
      return a['ri:space-key'] && a['ri:space-key'] !== ctx.spaceKey ? `${a['ri:space-key']}:${a['ri:content-title']}` : a['ri:content-title'] ?? '';
    case 'ri:space':
      return a['ri:space-key'] ?? '';
    case 'ri:user':
      return ctx.resolveUser(a['ri:account-id'] || a['ri:userkey'] || a['ri:username'] || '') ?? '';
    case 'ri:attachment':
      return a['ri:filename'] ?? '';
    default:
      return children(p, link.name).map((x) => textOf(x.children)).join(',') || textOf(p.children).trim();
  }
}

function convertConfluenceElement(el: Element, name: string, ctx: ConvertContext, stats: ConvertStats): string {
  switch (name) {
    case 'ac:structured-macro':
    case 'ac:macro': {
      const original = (el.attribs['ac:name'] ?? 'unknown').toLowerCase();
      stats.macros[original] = (stats.macros[original] ?? 0) + 1;
      const mapped = MACRO_NAME_MAP[original] ?? original;
      const params: Record<string, string> = {};
      for (const p of children(el, 'ac:parameter')) {
        let key = p.attribs['ac:name'] ?? '';
        if (key === '' && DEFAULT_PARAM[original] !== undefined) key = DEFAULT_PARAM[original];
        params[key] = paramValue(p, ctx);
      }
      if (original !== mapped) params.originalMacro = original;
      let body = '';
      const rich = child(el, 'ac:rich-text-body');
      const plain = child(el, 'ac:plain-text-body');
      if (rich) body = convertNodes(rich.children, ctx, stats);
      else if (plain) body = esc(textOf(plain.children));
      const p = Object.keys(params).length ? ` data-params="${escAttr(JSON.stringify(params))}"` : '';
      return `<ic-macro data-name="${escAttr(mapped)}"${p}>${body}</ic-macro>`;
    }
    case 'ac:link': {
      const res = el.children.find((c): c is Element => isTag(c) && c.name.startsWith('ri:'));
      const attrs = resourceAttrs(res, ctx, stats) ?? {};
      if (el.attribs['ac:anchor']) attrs['data-ic-anchor'] = el.attribs['ac:anchor'];
      const plainBody = child(el, 'ac:plain-text-link-body');
      const richBody = child(el, 'ac:link-body');
      let inner = plainBody ? esc(textOf(plainBody.children)) : richBody ? convertNodes(richBody.children, ctx, stats) : '';
      if (res?.name === 'ri:user') return `<span${attrString(attrs)}></span>`;
      if (!inner) inner = esc(res?.attribs['ri:content-title'] || res?.attribs['ri:filename'] || el.attribs['ac:anchor'] || '');
      if (!res && el.attribs['ac:anchor']) attrs.href = `#${el.attribs['ac:anchor']}`;
      return `<a${attrString(attrs)}>${inner}</a>`;
    }
    case 'ac:image': {
      const res = el.children.find((c): c is Element => isTag(c) && c.name.startsWith('ri:'));
      const attrs: Record<string, string> = {};
      const r = resourceAttrs(res, ctx, stats) ?? {};
      if (r.href) attrs.src = r.href;
      else Object.assign(attrs, r);
      for (const k of ['width', 'height', 'alt', 'title']) if (el.attribs[`ac:${k}`]) attrs[k] = el.attribs[`ac:${k}`];
      if (el.attribs['ac:align']) attrs['data-ic-align'] = el.attribs['ac:align'];
      return `<img${attrString(attrs)}>`;
    }
    case 'ac:emoticon': {
      stats.macros.emoticon = (stats.macros.emoticon ?? 0) + 1;
      const params: Record<string, string> = { name: el.attribs['ac:name'] ?? '' };
      if (el.attribs['ac:emoji-fallback']) params.fallback = el.attribs['ac:emoji-fallback'];
      return `<ic-macro data-name="emoticon" data-params="${escAttr(JSON.stringify(params))}"></ic-macro>`;
    }
    case 'ac:task-list':
      return `<ul data-ic-tasklist="">${children(el, 'ac:task')
        .map((t) => {
          const status = textOf(child(t, 'ac:task-status')?.children ?? []).trim() === 'complete' ? 'complete' : 'incomplete';
          const body = child(t, 'ac:task-body');
          return `<li data-ic-task="${status}">${body ? convertNodes(body.children, ctx, stats) : ''}</li>`;
        })
        .join('')}</ul>`;
    case 'ac:layout':
      return convertNodes(el.children, ctx, stats);
    case 'ac:layout-section':
      return `<ic-macro data-name="layout-section" data-params="${escAttr(JSON.stringify({ type: el.attribs['ac:type'] ?? 'single' }))}">${convertNodes(
        el.children,
        ctx,
        stats,
      )}</ic-macro>`;
    case 'ac:layout-cell':
      return `<ic-macro data-name="layout-cell">${convertNodes(el.children, ctx, stats)}</ic-macro>`;
    case 'ac:inline-comment-marker':
    case 'ac:rich-text-body':
    case 'ac:link-body':
      return convertNodes(el.children, ctx, stats);
    case 'ac:placeholder':
    case 'ac:parameter':
      return '';
    case 'ac:adf-extension': {
      // Cloud 신규 에디터 요소(패널, 결정 목록 등): fallback 을 사용
      const fb = child(el, 'ac:adf-fallback');
      const node = child(el, 'ac:adf-node');
      const type = node?.attribs.type;
      if (type === 'panel') {
        const panelType = children(node!, 'ac:adf-attribute').find((a) => a.attribs.key === 'panel-type');
        const content = child(node!, 'ac:adf-content');
        const t = textOf(panelType?.children ?? []).trim() || 'info';
        const mapped = ['info', 'note', 'warning', 'tip'].includes(t) ? t : t === 'success' ? 'tip' : t === 'error' ? 'warning' : 'info';
        stats.macros[`adf:panel`] = (stats.macros['adf:panel'] ?? 0) + 1;
        return `<ic-macro data-name="${mapped}">${content ? convertNodes(content.children, ctx, stats) : ''}</ic-macro>`;
      }
      stats.unknownElements[`adf:${type}`] = (stats.unknownElements[`adf:${type}`] ?? 0) + 1;
      return fb ? convertNodes(fb.children, ctx, stats) : '';
    }
    default: {
      if (name.startsWith('ri:')) {
        const attrs = resourceAttrs(el, ctx, stats);
        if (attrs?.['data-ic-user']) return `<span${attrString(attrs)}></span>`;
      }
      stats.unknownElements[name] = (stats.unknownElements[name] ?? 0) + 1;
      return convertNodes(el.children, ctx, stats);
    }
  }
}
