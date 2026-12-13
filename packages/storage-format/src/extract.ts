import { parse, findAll, textContent, isTag, type ChildNode } from './dom';
import { BLOCK_TAGS, MACRO_TAG } from './schema';
import { parseParams } from './macro';

/** 검색 색인/요약용 순수 텍스트. 블록 경계에는 줄바꿈을 넣는다. */
export function extractText(html: string): string {
  const doc = parse(html);
  const parts: string[] = [];
  const visit = (nodes: ChildNode[]) => {
    for (const n of nodes) {
      if (isTag(n)) {
        if (n.name === 'br') parts.push('\n');
        visit(n.children);
        if (BLOCK_TAGS.has(n.name)) parts.push('\n');
      } else if (n.type === 'text') {
        parts.push((n as any).data);
      }
    }
  };
  visit(doc.children);
  return parts
    .join('')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function excerptOf(html: string, max = 200): string {
  const t = extractText(html).replace(/\s+/g, ' ');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export interface ExtractedRefs {
  pageIds: string[];
  unresolvedLinks: { spaceKey: string | null; title: string }[];
  attachments: { fileName: string; pageId: string | null }[];
  userIds: string[];
  macros: { name: string; params: Record<string, string> }[];
  externalLinks: string[];
}

/** 본문이 참조하는 대상(링크/첨부/멘션/매크로)을 추출한다. 링크 무결성 검사, 백링크, 이관 검증에 사용. */
export function extractRefs(html: string): ExtractedRefs {
  const doc = parse(html);
  const refs: ExtractedRefs = { pageIds: [], unresolvedLinks: [], attachments: [], userIds: [], macros: [], externalLinks: [] };
  for (const el of findAll(doc, () => true)) {
    const a = el.attribs;
    if (a['data-ic-page']) refs.pageIds.push(a['data-ic-page']);
    else if (a['data-ic-title']) refs.unresolvedLinks.push({ spaceKey: a['data-ic-space'] ?? null, title: a['data-ic-title'] });
    if (a['data-ic-attachment']) refs.attachments.push({ fileName: a['data-ic-attachment'], pageId: a['data-ic-attachment-page'] ?? null });
    if (a['data-ic-user']) refs.userIds.push(a['data-ic-user']);
    if (el.name === MACRO_TAG) refs.macros.push({ name: a['data-name'] ?? '', params: parseParams(a['data-params']) });
    if (el.name === 'a' && a.href && /^https?:/i.test(a.href)) refs.externalLinks.push(a.href);
  }
  refs.pageIds = [...new Set(refs.pageIds)];
  refs.userIds = [...new Set(refs.userIds)];
  return refs;
}

export function headingsOf(html: string): { level: number; text: string }[] {
  const doc = parse(html);
  return findAll(doc, (el) => /^h[1-6]$/.test(el.name)).map((el) => ({ level: Number(el.name[1]), text: textContent(el).trim() }));
}
