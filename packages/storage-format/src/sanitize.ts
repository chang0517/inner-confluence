import sanitizeHtml from 'sanitize-html';
import { ALLOWED_ATTRIBUTES, ALLOWED_STYLES, ALLOWED_TAGS } from './schema';

/**
 * 저장 전 본문을 허용 목록 기반으로 정리한다. 스크립트/이벤트 핸들러/javascript: URL은 제거된다.
 */
export function sanitizeStorage(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedStyles: ALLOWED_STYLES,
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    allowProtocolRelative: false,
    // ic-macro 는 사용자 정의 요소이므로 그대로 보존
    allowVulnerableTags: false,
    parser: { lowerCaseAttributeNames: true },
    transformTags: {
      b: 'strong',
      i: 'em',
      a: (tagName, attribs) => {
        if (attribs.target === '_blank') attribs.rel = 'noopener noreferrer';
        return { tagName, attribs };
      },
    },
  });
}

/** 렌더링 결과(매크로 출력 포함)에 대한 최종 정리. 매크로가 사용하는 일부 요소/속성을 추가 허용한다. */
export function sanitizeRendered(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [...ALLOWED_TAGS.filter((t) => t !== 'ic-macro'), 'details', 'summary', 'nav', 'section', 'input', 'label', 'svg', 'path'],
    allowedAttributes: {
      ...ALLOWED_ATTRIBUTES,
      '*': [...ALLOWED_ATTRIBUTES['*'], 'data-*', 'aria-*', 'role'],
      a: [...ALLOWED_ATTRIBUTES.a, 'href'],
      input: ['type', 'checked', 'disabled'],
      details: ['open'],
      svg: ['viewBox', 'width', 'height', 'fill'],
      path: ['d', 'fill'],
    },
    allowedStyles: ALLOWED_STYLES,
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    allowProtocolRelative: false,
  });
}
