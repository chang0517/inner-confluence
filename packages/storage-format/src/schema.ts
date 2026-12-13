/**
 * IC Storage Format
 * =================
 * 페이지 본문은 제한된 HTML 하위 집합으로 저장된다. Confluence storage format(XHTML + ac:/ri: 네임스페이스)을
 * 손실 없이 옮겨올 수 있도록 다음 확장 요소/속성을 사용한다.
 *
 *  - 매크로:   <ic-macro data-name="info" data-params='{"title":"참고"}'>본문</ic-macro>
 *  - 페이지 링크: <a data-ic-page="{pageId}">텍스트</a>
 *              (이관 중 미해결 링크) <a data-ic-space="KEY" data-ic-title="제목">텍스트</a>
 *              (이관 중 원본 ID 링크) <a data-ic-legacy-page="123456">텍스트</a> → finalize 단계에서 data-ic-page 로 치환
 *  - 첨부 링크: <a data-ic-attachment="file.pdf">…</a>, <img data-ic-attachment="image.png">
 *              다른 페이지의 첨부: data-ic-attachment-page="{pageId}"
 *  - 사용자 멘션: <span data-ic-user="{userId}"></span>
 *  - 작업 목록: <ul data-ic-tasklist><li data-ic-task="complete|incomplete">…</li></ul>
 *  - 앵커/이모티콘 등은 매크로로 표현한다.
 */
export const MACRO_TAG = 'ic-macro';

export const ALLOWED_TAGS = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'hr', 'br',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col', 'caption',
  'a', 'img', 'span', 'div', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'mark', 'kbd',
  'figure', 'figcaption', 'time',
  MACRO_TAG,
];

export const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'caption',
  'div', 'figure', 'figcaption', MACRO_TAG,
]);

export const ALLOWED_ATTRIBUTES: Record<string, string[]> = {
  '*': ['class', 'id', 'style', 'title', 'data-ic-user', 'data-ic-anchor', 'data-ic-align'],
  a: ['href', 'name', 'target', 'rel', 'data-ic-page', 'data-ic-legacy-page', 'data-ic-space', 'data-ic-title', 'data-ic-attachment', 'data-ic-attachment-page', 'data-ic-attachment-title', 'data-ic-anchor'],
  img: ['src', 'alt', 'width', 'height', 'data-ic-attachment', 'data-ic-attachment-page', 'data-ic-attachment-title', 'data-ic-space'],
  ul: ['data-ic-tasklist'],
  li: ['data-ic-task'],
  td: ['colspan', 'rowspan', 'data-highlight'],
  th: ['colspan', 'rowspan', 'data-highlight'],
  col: ['span', 'width'],
  time: ['datetime'],
  ol: ['start', 'type'],
  [MACRO_TAG]: ['data-name', 'data-params', 'data-macro-id'],
};

export const ALLOWED_STYLES: Record<string, Record<string, RegExp[]>> = {
  '*': {
    color: [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i],
    'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i],
    'text-align': [/^(left|right|center|justify)$/],
    'margin-left': [/^\d+(px|em)$/],
    'padding-left': [/^\d+(px|em)$/],
    width: [/^\d+(px|%)$/],
    'text-decoration': [/^(underline|line-through)$/],
  },
};
