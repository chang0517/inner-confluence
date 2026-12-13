import { escapeHtml } from '@ic/plugin-sdk';
import { MACRO_TAG } from './schema';
import { Element } from './dom';

export interface MacroNode {
  name: string;
  params: Record<string, string>;
  /** 본문 HTML */
  body: string;
}

export function parseParams(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = v == null ? '' : String(v);
    return out;
  } catch {
    return {};
  }
}

export function isMacro(el: Element): boolean {
  return el.name === MACRO_TAG;
}

/** 매크로 요소 HTML을 생성한다. (에디터/이관 도구에서 사용) */
export function macroHtml(name: string, params: Record<string, string> = {}, body = ''): string {
  const p = Object.keys(params).length ? ` data-params="${escapeHtml(JSON.stringify(params))}"` : '';
  return `<${MACRO_TAG} data-name="${escapeHtml(name)}"${p}>${body}</${MACRO_TAG}>`;
}
