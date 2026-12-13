import { parseDocument } from 'htmlparser2';
import render from 'dom-serializer';
import { Element, Text, type ChildNode, type Document, type ParentNode, isTag, isText } from 'domhandler';

export { Element, Text, isTag, isText };
export type { ChildNode, Document, ParentNode };

export function parse(html: string): Document {
  return parseDocument(html, { decodeEntities: true, lowerCaseAttributeNames: true, recognizeSelfClosing: true });
}

export function serialize(nodes: ChildNode | ChildNode[] | Document): string {
  return render(nodes as any, { decodeEntities: true, encodeEntities: 'utf8', selfClosingTags: false, xmlMode: false });
}

export function textContent(node: ChildNode | Document | ChildNode[]): string {
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (isText(node as ChildNode)) return (node as Text).data;
  if ('children' in node && Array.isArray((node as ParentNode).children)) {
    return (node as ParentNode).children.map((c) => textContent(c)).join('');
  }
  return '';
}

export function walk(root: ParentNode, visit: (el: Element) => void): void {
  for (const child of [...root.children]) {
    if (isTag(child)) {
      visit(child);
      walk(child, visit);
    }
  }
}

export function findAll(root: ParentNode, pred: (el: Element) => boolean): Element[] {
  const out: Element[] = [];
  walk(root, (el) => {
    if (pred(el)) out.push(el);
  });
  return out;
}

/** 노드를 다른 노드 목록으로 교체한다. */
export function replaceWith(node: ChildNode, replacements: ChildNode[]): void {
  const parent = node.parent;
  if (!parent) return;
  const idx = parent.children.indexOf(node);
  if (idx < 0) return;
  for (const r of replacements) r.parent = parent;
  parent.children.splice(idx, 1, ...replacements);
  // prev/next 포인터 재연결
  const kids = parent.children;
  for (let i = 0; i < kids.length; i++) {
    kids[i].prev = kids[i - 1] ?? null;
    kids[i].next = kids[i + 1] ?? null;
  }
}

export function fragment(html: string): ChildNode[] {
  const doc = parse(html);
  const kids = [...doc.children];
  for (const k of kids) k.parent = null;
  return kids;
}
