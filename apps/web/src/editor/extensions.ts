import { mergeAttributes, Node } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { InlineMacroView, MacroView } from './MacroView';

const IC_LINK_ATTRS = ['data-ic-page', 'data-ic-space', 'data-ic-title', 'data-ic-attachment', 'data-ic-attachment-page', 'data-ic-anchor', 'data-ic-legacy-page'];

/** 내부 페이지/첨부 링크 속성을 보존하는 링크 */
const IcLink = Link.extend({
  addAttributes() {
    const extra = Object.fromEntries(IC_LINK_ATTRS.map((a) => [a, { default: null }]));
    return { ...this.parent?.(), ...extra };
  },
  parseHTML() {
    return [...(this.parent?.() ?? []), ...IC_LINK_ATTRS.map((a) => ({ tag: `a[${a}]` }))];
  },
}).configure({ openOnClick: false, autolink: true });

const IcImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: null },
      height: { default: null },
      'data-ic-attachment': { default: null },
      'data-ic-attachment-page': { default: null },
    };
  },
  parseHTML() {
    return [{ tag: 'img[src]' }, { tag: 'img[data-ic-attachment]' }];
  },
});

/** 사용자 멘션 <span data-ic-user> */
const Mention = Node.create({
  name: 'icMention',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { userId: { default: null, parseHTML: (el) => el.getAttribute('data-ic-user') }, label: { default: '', parseHTML: (el) => el.getAttribute('data-label') ?? el.textContent ?? '' } };
  },
  parseHTML() {
    return [{ tag: 'span[data-ic-user]' }];
  },
  renderHTML({ node }) {
    return ['span', { 'data-ic-user': node.attrs.userId, class: 'ic-mention', 'data-label': node.attrs.label }, `@${node.attrs.label || '사용자'}`];
  },
});

/**
 * 매크로 노드 <ic-macro>. rich 본문은 편집 가능한 블록 콘텐츠로, plain 본문(code 등)은 속성(bodyText)으로 관리한다.
 */
export const PLAIN_BODY_MACROS = new Set(['code', 'noformat']);
/** 문장 안에 들어가는 인라인 매크로 */
export const INLINE_MACROS = new Set(['status', 'emoticon', 'anchor', 'jira', 'date']);
const macroName = (el: HTMLElement) => (el.getAttribute('data-name') ?? '').toLowerCase();

const InlineMacro = Node.create({
  name: 'icInlineMacro',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      name: { default: 'status', parseHTML: (el) => el.getAttribute('data-name') },
      params: { default: '{}', parseHTML: (el) => el.getAttribute('data-params') ?? '{}' },
    };
  },
  parseHTML() {
    return [{ tag: 'ic-macro', priority: 60, getAttrs: (el) => (INLINE_MACROS.has(macroName(el as HTMLElement)) ? null : false) }];
  },
  renderHTML({ node }) {
    const attrs: Record<string, string> = { 'data-name': node.attrs.name };
    if (node.attrs.params && node.attrs.params !== '{}') attrs['data-params'] = node.attrs.params;
    return ['ic-macro', attrs];
  },
  addNodeView() {
    return ReactNodeViewRenderer(InlineMacroView);
  },
});

const Macro = Node.create({
  name: 'icMacro',
  group: 'block',
  content: 'block*',
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      name: { default: 'info', parseHTML: (el) => el.getAttribute('data-name') },
      params: { default: '{}', parseHTML: (el) => el.getAttribute('data-params') ?? '{}' },
      bodyText: { default: null, parseHTML: (el) => el.getAttribute('data-body-text') },
    };
  },
  parseHTML() {
    return [{ tag: 'ic-macro', getAttrs: (el) => (INLINE_MACROS.has(macroName(el as HTMLElement)) ? false : null) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const attrs: Record<string, string> = { 'data-name': node.attrs.name };
    if (node.attrs.params && node.attrs.params !== '{}') attrs['data-params'] = node.attrs.params;
    if (node.attrs.bodyText != null) attrs['data-body-text'] = node.attrs.bodyText;
    return ['ic-macro', mergeAttributes(attrs, { class: HTMLAttributes.class }), 0];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MacroView);
  },
});

export const extensions = [
  StarterKit.configure({ link: false, heading: { levels: [1, 2, 3, 4, 5, 6] } }),
  IcLink,
  IcImage,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  Placeholder.configure({ placeholder: '내용을 입력하세요…' }),
  Mention,
  Macro,
  InlineMacro,
];
