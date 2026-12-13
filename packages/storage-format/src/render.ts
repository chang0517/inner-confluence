import type { Heading, MacroDefinition, PageRef, RenderServices } from '@ic/plugin-sdk';
import { escapeHtml } from '@ic/plugin-sdk';
import { Element, findAll, fragment, parse, replaceWith, serialize, textContent, isTag, type ChildNode } from './dom';
import { MACRO_TAG } from './schema';
import { parseParams } from './macro';
import { sanitizeRendered } from './sanitize';

export interface LinkResolver {
  /** 페이지 id → 경로(URL). 존재하지 않거나 권한이 없으면 null */
  pageHref(pageId: string): Promise<string | null>;
  /** 공간 키 + 제목으로 페이지 링크를 찾는다 (이관 중 미해결 링크 대비) */
  pageHrefByTitle(spaceKey: string, title: string): Promise<string | null>;
  attachmentUrl(fileName: string, pageId: string): Promise<string | null>;
  userDisplay(userId: string): Promise<{ name: string; href: string } | null>;
}

export interface RenderOptions {
  page: PageRef;
  macros: Map<string, MacroDefinition>;
  services: RenderServices;
  links: LinkResolver;
  depth?: number;
  maxDepth?: number;
}

export interface RenderResult {
  html: string;
  headings: Heading[];
  unknownMacros: string[];
}

export function slugify(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .slice(0, 80) || 'section'
  );
}

/** 본문(저장 포맷)을 화면 표시용 HTML로 렌더링한다. */
export async function renderStorage(storage: string, opts: RenderOptions): Promise<RenderResult> {
  const depth = opts.depth ?? 0;
  const maxDepth = opts.maxDepth ?? 3;
  const doc = parse(storage);
  const unknownMacros: string[] = [];

  // 1) 제목에 앵커 부여, 목차용 수집
  const used = new Map<string, number>();
  const headings: Heading[] = [];
  for (const h of findAll(doc, (el) => /^h[1-6]$/.test(el.name))) {
    // 매크로 내부 제목도 목차에 포함 (Confluence 동작과 동일)
    const text = textContent(h).trim();
    let anchor = slugify(text);
    const n = used.get(anchor) ?? 0;
    used.set(anchor, n + 1);
    if (n > 0) anchor = `${anchor}-${n}`;
    h.attribs.id = anchor;
    headings.push({ level: Number(h.name[1]), text, anchor });
  }

  // 2) 링크/첨부/멘션 해석
  for (const el of findAll(doc, (e) => e.name === 'a' || e.name === 'img' || e.name === 'span')) {
    const a = el.attribs;
    if (a['data-ic-page']) {
      const href = await opts.links.pageHref(a['data-ic-page']);
      if (href) a.href = href + (a['data-ic-anchor'] ? `#${a['data-ic-anchor']}` : '');
      else a.class = `${a.class ?? ''} ic-broken-link`.trim();
    } else if (a['data-ic-title']) {
      const href = await opts.links.pageHrefByTitle(a['data-ic-space'] ?? opts.page.spaceKey, a['data-ic-title']);
      if (href) a.href = href;
      else a.class = `${a.class ?? ''} ic-broken-link`.trim();
      if (el.children.length === 0) {
        el.children = fragment(escapeHtml(a['data-ic-title']));
        for (const c of el.children) c.parent = el;
      }
    }
    if (a['data-ic-attachment']) {
      const url = await opts.links.attachmentUrl(a['data-ic-attachment'], a['data-ic-attachment-page'] ?? opts.page.id);
      if (url) {
        if (el.name === 'img') a.src = url;
        else a.href = url;
      } else {
        a.class = `${a.class ?? ''} ic-missing-attachment`.trim();
      }
    }
    if (a['data-ic-user']) {
      const u = await opts.links.userDisplay(a['data-ic-user']);
      const label = `@${u?.name ?? '알 수 없는 사용자'}`;
      el.name = 'a';
      el.attribs = { class: 'ic-mention', href: u?.href ?? '#', 'data-ic-user': a['data-ic-user'] };
      el.children = fragment(escapeHtml(label));
    }
  }

  // 3) 작업 목록 → 체크박스
  for (const li of findAll(doc, (e) => e.name === 'li' && e.attribs['data-ic-task'] !== undefined)) {
    const done = li.attribs['data-ic-task'] === 'complete';
    const box = fragment(`<input type="checkbox" disabled${done ? ' checked' : ''}> `);
    li.children.unshift(...box);
    for (const b of box) b.parent = li;
    li.attribs.class = `${li.attribs.class ?? ''} ic-task${done ? ' ic-task-done' : ''}`.trim();
  }

  // 4) 매크로 렌더링 (안쪽 → 바깥쪽)
  const renderMacros = async (nodes: ChildNode[]): Promise<void> => {
    for (const node of [...nodes]) {
      if (!isTag(node)) continue;
      await renderMacros(node.children);
      if (node.name !== MACRO_TAG) continue;
      const name = (node.attribs['data-name'] ?? '').toLowerCase();
      const def = opts.macros.get(name);
      const body = serialize(node.children);
      if (!def) {
        unknownMacros.push(name);
        replaceWith(node, fragment(`<div class="ic-macro-unknown" data-macro="${escapeHtml(name)}"><div class="ic-macro-unknown-title">지원하지 않는 매크로: ${escapeHtml(name)}</div>${body}</div>`));
        continue;
      }
      let out: string;
      try {
        out = await def.render({
          params: parseParams(node.attribs['data-params']),
          body,
          bodyText: textContent(node),
          page: opts.page,
          headings,
          services: opts.services,
          depth,
          escape: escapeHtml,
        });
      } catch (err) {
        out = `<div class="ic-macro-error">매크로 "${escapeHtml(name)}" 렌더링 오류: ${escapeHtml(String((err as Error)?.message ?? err))}</div>`;
      }
      if (depth >= maxDepth && /include/.test(name)) out = '<div class="ic-macro-error">포함 깊이 제한을 초과했습니다.</div>';
      replaceWith(node, fragment(out));
    }
  };
  await renderMacros(doc.children);

  return { html: sanitizeRendered(serialize(doc)), headings, unknownMacros: [...new Set(unknownMacros)] };
}

export function wrapElement(tag: string, attrs: Record<string, string>, inner: string): string {
  const a = Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join('');
  return `<${tag}${a}>${inner}</${tag}>`;
}

export { Element };
