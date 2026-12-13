import { defineMacro, definePlugin, type MacroDefinition, type PageSummary } from '@ic/plugin-sdk';

/**
 * Confluence 기본 매크로 대응 플러그인.
 * aliases 에는 Confluence storage format 의 ac:name 값을 적어 이관 도구가 자동 매핑하게 한다.
 */

const panel = (name: string, title: string, aliases: string[] = []): MacroDefinition =>
  defineMacro({
    name,
    aliases,
    title,
    category: 'formatting',
    bodyType: 'rich',
    params: [
      { name: 'title', type: 'string', label: '제목' },
      { name: 'icon', type: 'boolean', label: '아이콘 표시', default: 'true' },
    ],
    render: ({ params, body, escape }) => {
      const head = params.title ? `<div class="ic-panel-title">${escape(params.title)}</div>` : '';
      return `<div class="ic-panel ic-panel-${name}" role="note">${head}<div class="ic-panel-body">${body}</div></div>`;
    },
  });

const genericPanel = defineMacro({
  name: 'panel',
  title: '패널',
  category: 'formatting',
  bodyType: 'rich',
  params: [
    { name: 'title', type: 'string' },
    { name: 'bgColor', type: 'string' },
    { name: 'borderColor', type: 'string' },
  ],
  render: ({ params, body, escape }) => {
    const color = (v?: string) => (v && /^#[0-9a-f]{3,8}$/i.test(v) ? v : undefined);
    const style = [color(params.bgColor) && `background-color: ${color(params.bgColor)}`].filter(Boolean).join('; ');
    const head = params.title ? `<div class="ic-panel-title">${escape(params.title)}</div>` : '';
    return `<div class="ic-panel ic-panel-generic"${style ? ` style="${style}"` : ''}>${head}<div class="ic-panel-body">${body}</div></div>`;
  },
});

const code = defineMacro({
  name: 'code',
  title: '코드 블록',
  category: 'formatting',
  bodyType: 'plain',
  params: [
    { name: 'language', type: 'string', label: '언어' },
    { name: 'title', type: 'string', label: '제목' },
    { name: 'linenumbers', type: 'boolean', label: '줄 번호' },
    { name: 'collapse', type: 'boolean', label: '접기' },
  ],
  render: ({ params, bodyText, escape }) => {
    const lang = (params.language || 'text').replace(/[^a-z0-9+#-]/gi, '');
    const lines = bodyText.replace(/^\n/, '').replace(/\n$/, '');
    const content = params.linenumbers === 'true'
      ? lines.split('\n').map((l, i) => `<span class="ic-code-line" data-line="${i + 1}">${escape(l)}</span>`).join('\n')
      : escape(lines);
    const pre = `<pre class="ic-code" data-language="${lang}"><code class="language-${lang}">${content}</code></pre>`;
    const title = params.title ? `<div class="ic-code-title">${escape(params.title)}</div>` : '';
    if (params.collapse === 'true') return `<details class="ic-code-block"><summary>${escape(params.title || '코드 보기')}</summary>${pre}</details>`;
    return `<div class="ic-code-block">${title}${pre}</div>`;
  },
});

const noformat = defineMacro({
  name: 'noformat',
  title: '서식 없는 텍스트',
  category: 'formatting',
  bodyType: 'plain',
  render: ({ bodyText, escape }) => `<pre class="ic-noformat">${escape(bodyText)}</pre>`,
});

const expand = defineMacro({
  name: 'expand',
  title: '펼치기',
  category: 'formatting',
  bodyType: 'rich',
  params: [{ name: 'title', type: 'string', default: '펼쳐서 보기' }],
  render: ({ params, body, escape }) => `<details class="ic-expand"><summary>${escape(params.title || '펼쳐서 보기')}</summary><div>${body}</div></details>`,
});

const STATUS_COLORS = ['grey', 'red', 'yellow', 'green', 'blue', 'purple'];
const status = defineMacro({
  name: 'status',
  title: '상태 라벨',
  category: 'formatting',
  bodyType: 'none',
  params: [
    { name: 'title', type: 'string', required: true },
    { name: 'colour', type: 'enum', options: STATUS_COLORS },
    { name: 'subtle', type: 'boolean' },
  ],
  render: ({ params, escape }) => {
    const c = (params.colour || params.color || 'grey').toLowerCase();
    const colour = STATUS_COLORS.includes(c) ? c : 'grey';
    return `<span class="ic-status ic-status-${colour}${params.subtle === 'true' ? ' ic-status-subtle' : ''}">${escape((params.title || colour).toUpperCase())}</span>`;
  },
});

const toc = defineMacro({
  name: 'toc',
  title: '목차',
  category: 'navigation',
  bodyType: 'none',
  params: [
    { name: 'minLevel', type: 'number', default: '1' },
    { name: 'maxLevel', type: 'number', default: '6' },
    { name: 'type', type: 'enum', options: ['list', 'flat'] },
  ],
  render: ({ params, headings, escape }) => {
    const min = Number(params.minLevel || 1);
    const max = Number(params.maxLevel || 6);
    const hs = headings.filter((h) => h.level >= min && h.level <= max);
    if (!hs.length) return '<nav class="ic-toc ic-toc-empty"></nav>';
    if (params.type === 'flat') {
      return `<nav class="ic-toc ic-toc-flat">${hs.map((h) => `<a href="#${escape(h.anchor)}">${escape(h.text)}</a>`).join(' | ')}</nav>`;
    }
    // 중첩 목록 생성
    let html = '';
    const base = Math.min(...hs.map((h) => h.level));
    let level = base - 1;
    for (const h of hs) {
      while (level < h.level) { html += level >= base ? '<li class="ic-toc-gap"><ul>' : '<ul>'; level++; }
      while (level > h.level) { html += '</ul>'; level--; }
      html += `<li><a href="#${escape(h.anchor)}">${escape(h.text)}</a></li>`;
    }
    while (level >= base) { html += '</ul>'; level--; }
    return `<nav class="ic-toc">${html}</nav>`;
  },
});

const listPages = (pages: PageSummary[], url: (p: PageSummary) => string, escape: (s: string) => string, withExcerpt = false) =>
  pages.length
    ? `<ul class="ic-page-list">${pages
        .map((p) => `<li><a href="${escape(url(p))}">${escape(p.title)}</a>${withExcerpt && p.excerpt ? `<div class="ic-excerpt">${escape(p.excerpt)}</div>` : ''}</li>`)
        .join('')}</ul>`
    : '<p class="ic-empty">표시할 페이지가 없습니다.</p>';

const children = defineMacro({
  name: 'children',
  title: '하위 페이지',
  category: 'navigation',
  bodyType: 'none',
  params: [
    { name: 'depth', type: 'number', default: '1' },
    { name: 'sort', type: 'enum', options: ['title', 'creation', 'modified'] },
    { name: 'excerpt', type: 'boolean' },
  ],
  render: async ({ params, page, services, escape }) => {
    const maxDepth = Math.min(Number(params.depth || 1) || 1, 5);
    const build = async (id: string, d: number): Promise<string> => {
      let kids = await services.getChildren(id);
      if (params.sort === 'title') kids = [...kids].sort((a, b) => a.title.localeCompare(b.title, 'ko'));
      if (params.sort === 'modified') kids = [...kids].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      if (!kids.length) return '';
      const items = await Promise.all(
        kids.map(async (k) => {
          const sub = d < maxDepth ? await build(k.id, d + 1) : '';
          const ex = params.excerpt === 'true' && k.excerpt ? `<div class="ic-excerpt">${escape(k.excerpt)}</div>` : '';
          return `<li><a href="${escape(services.pageUrl(k))}">${escape(k.title)}</a>${ex}${sub}</li>`;
        }),
      );
      return `<ul class="ic-children">${items.join('')}</ul>`;
    };
    return (await build(page.id, 1)) || '<p class="ic-empty">하위 페이지가 없습니다.</p>';
  },
});

const excerpt = defineMacro({
  name: 'excerpt',
  title: '발췌',
  category: 'formatting',
  bodyType: 'rich',
  params: [
    { name: 'name', type: 'string' },
    { name: 'hidden', type: 'boolean' },
  ],
  render: ({ params, body }) => (params.hidden === 'true' ? '' : `<div class="ic-excerpt-block">${body}</div>`),
});

const excerptInclude = defineMacro({
  name: 'excerpt-include',
  title: '발췌 포함',
  category: 'reporting',
  bodyType: 'none',
  params: [
    { name: 'page', type: 'page', required: true },
    { name: 'name', type: 'string' },
    { name: 'nopanel', type: 'boolean' },
  ],
  render: async ({ params, page, services, escape }) => {
    const target = await resolvePageParam(params.page, page.spaceKey, services);
    if (!target) return `<div class="ic-macro-error">페이지를 찾을 수 없습니다: ${escape(params.page || '')}</div>`;
    const html = await services.getExcerpt(target.id, params.name);
    if (html == null) return '<div class="ic-macro-error">발췌 내용이 없습니다.</div>';
    if (params.nopanel === 'true') return html;
    return `<div class="ic-include"><div class="ic-include-title"><a href="${escape(services.pageUrl(target))}">${escape(target.title)}</a></div>${html}</div>`;
  },
});

async function resolvePageParam(value: string | undefined, defaultSpace: string, services: { getPageByTitle(s: string, t: string): Promise<any> }) {
  if (!value) return null;
  // "SPACE:제목" 또는 "제목" 또는 "id:{uuid}"
  if (value.startsWith('id:')) return { id: value.slice(3), spaceKey: defaultSpace, title: value.slice(3) };
  const m = /^([A-Za-z0-9_~-]+):(.+)$/.exec(value);
  const [space, title] = m ? [m[1], m[2]] : [defaultSpace, value];
  return services.getPageByTitle(space, title);
}

const include = defineMacro({
  name: 'include',
  title: '페이지 포함',
  category: 'reporting',
  bodyType: 'none',
  params: [{ name: 'page', type: 'page', required: true }],
  render: async ({ params, page, services, escape, depth }) => {
    if (depth >= 3) return '<div class="ic-macro-error">포함 깊이 제한(3)을 초과했습니다.</div>';
    const target = await resolvePageParam(params.page, page.spaceKey, services);
    if (!target || target.id === page.id) return `<div class="ic-macro-error">페이지를 포함할 수 없습니다: ${escape(params.page || '')}</div>`;
    const html = await services.renderPage(target.id);
    return html == null ? '<div class="ic-macro-error">페이지를 볼 권한이 없거나 존재하지 않습니다.</div>' : `<div class="ic-include">${html}</div>`;
  },
});

const recentlyUpdated = defineMacro({
  name: 'recently-updated',
  title: '최근 업데이트',
  category: 'reporting',
  bodyType: 'none',
  params: [
    { name: 'spaces', type: 'space' },
    { name: 'max', type: 'number', default: '15' },
    { name: 'labels', type: 'label' },
  ],
  render: async ({ params, page, services, escape }) => {
    const spaceKey = params.spaces === '@all' ? undefined : params.spaces || page.spaceKey;
    const labels = params.labels ? params.labels.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const pages = await services.recentlyUpdated({ spaceKey, limit: Math.min(Number(params.max || 15), 100), labels });
    if (!pages.length) return '<p class="ic-empty">최근 업데이트가 없습니다.</p>';
    return `<ul class="ic-recent">${pages
      .map((p) => `<li><a href="${escape(services.pageUrl(p))}">${escape(p.title)}</a> <time datetime="${escape(p.updatedAt)}">${escape(p.updatedAt.slice(0, 10))}</time></li>`)
      .join('')}</ul>`;
  },
});

const contentByLabel = defineMacro({
  name: 'contentbylabel',
  title: '레이블별 콘텐츠',
  category: 'reporting',
  bodyType: 'none',
  params: [
    { name: 'labels', type: 'label', required: true },
    { name: 'spaces', type: 'space' },
    { name: 'max', type: 'number', default: '20' },
    { name: 'excerpt', type: 'boolean' },
  ],
  render: async ({ params, services, escape }) => {
    const labels = (params.labels || params.cql || '').split(/[, ]+/).map((s) => s.trim()).filter(Boolean);
    if (!labels.length) return '<div class="ic-macro-error">레이블을 지정하세요.</div>';
    const pages = await services.pagesByLabel({ labels, spaceKey: params.spaces || undefined, limit: Math.min(Number(params.max || 20), 100) });
    return listPages(pages, (p) => services.pageUrl(p), escape, params.excerpt === 'true');
  },
});

const attachments = defineMacro({
  name: 'attachments',
  title: '첨부파일 목록',
  category: 'reporting',
  bodyType: 'none',
  params: [{ name: 'patterns', type: 'string' }],
  render: async ({ params, page, services, escape }) => {
    let list = await services.listAttachments(page.id);
    if (params.patterns) {
      const res = params.patterns.split(',').map((p) => new RegExp(`^${p.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'));
      list = list.filter((a) => res.some((r) => r.test(a.fileName)));
    }
    if (!list.length) return '<p class="ic-empty">첨부파일이 없습니다.</p>';
    const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
    return `<table class="ic-attachments"><thead><tr><th>파일</th><th>크기</th><th>버전</th><th>날짜</th></tr></thead><tbody>${list
      .map((a) => `<tr><td><a href="${escape(a.url)}">${escape(a.fileName)}</a></td><td>${size(a.size)}</td><td>v${a.version}</td><td>${escape(a.createdAt.slice(0, 10))}</td></tr>`)
      .join('')}</tbody></table>`;
  },
});

const anchor = defineMacro({
  name: 'anchor',
  title: '앵커',
  category: 'navigation',
  bodyType: 'none',
  params: [{ name: '', type: 'string', label: '앵커 이름' }],
  render: ({ params, escape }) => {
    const name = params[''] || params.name || '';
    return `<span class="ic-anchor" id="${escape(name.replace(/\s+/g, '-'))}"></span>`;
  },
});

const pageTree = defineMacro({
  name: 'pagetree',
  title: '페이지 트리',
  category: 'navigation',
  bodyType: 'none',
  params: [{ name: 'root', type: 'page' }],
  render: async (ctx) => children.render({ ...ctx, params: { depth: '5', sort: 'title' } }),
});

const emoticon = defineMacro({
  name: 'emoticon',
  title: '이모티콘',
  category: 'formatting',
  bodyType: 'none',
  params: [{ name: 'name', type: 'string' }],
  render: ({ params, escape }) => {
    const map: Record<string, string> = {
      smile: '🙂', sad: '🙁', cheeky: '😛', laugh: '😀', wink: '😉', thumbs_up: '👍', thumbs_down: '👎',
      information: 'ℹ️', tick: '✅', cross: '❌', warning: '⚠️', plus: '➕', minus: '➖', question: '❓',
      'light-on': '💡', 'light-off': '🔌', yellow_star: '⭐', red_star: '🌟', green_star: '✳️', blue_star: '💠', heart: '❤️', 'broken-heart': '💔',
    };
    return `<span class="ic-emoticon">${escape(map[params.name] ?? params.fallback ?? `:${params.name}:`)}</span>`;
  },
});

const layout = defineMacro({
  name: 'layout-section',
  title: '레이아웃 섹션',
  category: 'formatting',
  bodyType: 'rich',
  params: [{ name: 'type', type: 'string' }],
  render: ({ params, body, escape }) => `<div class="ic-layout-section ic-layout-${escape(params.type || 'single')}">${body}</div>`,
});
const layoutCell = defineMacro({
  name: 'layout-cell',
  title: '레이아웃 셀',
  category: 'formatting',
  bodyType: 'rich',
  render: ({ body }) => `<div class="ic-layout-cell">${body}</div>`,
});

const date = defineMacro({
  name: 'date',
  title: '날짜',
  category: 'formatting',
  bodyType: 'none',
  params: [{ name: 'value', type: 'string' }],
  render: ({ params, escape }) => `<time class="ic-date" datetime="${escape(params.value || '')}">${escape(params.value || '')}</time>`,
});

export const coreMacros: MacroDefinition[] = [
  panel('info', '정보', ['info']),
  panel('note', '노트', ['note']),
  panel('warning', '경고', ['warning']),
  panel('tip', '팁', ['tip']),
  genericPanel,
  code,
  noformat,
  expand,
  status,
  toc,
  children,
  excerpt,
  excerptInclude,
  include,
  recentlyUpdated,
  contentByLabel,
  attachments,
  anchor,
  pageTree,
  emoticon,
  layout,
  layoutCell,
  date,
];

export default definePlugin({
  id: 'macros-core',
  name: '기본 매크로',
  version: '0.1.0',
  description: '정보/경고 패널, 코드 블록, 목차, 하위 페이지, 포함/발췌, 최근 업데이트, 레이블 콘텐츠, 상태 라벨 등',
  macros: coreMacros,
});
