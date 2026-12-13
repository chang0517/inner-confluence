import { diffArrays, diffWordsWithSpace } from 'diff';
import { parse, serialize, isTag, type ChildNode } from './dom';
import { BLOCK_TAGS } from './schema';
import { extractText } from './extract';

/**
 * 블록 요소마다 한 줄이 되도록 정규화한다. 저장 포맷 비교(소스 diff)를 사람이 읽을 수 있게 만든다.
 */
export function normalizeForDiff(html: string): string[] {
  const doc = parse(html);
  const lines: string[] = [];
  const emit = (nodes: ChildNode[], depth: number) => {
    let inline = '';
    const flush = () => {
      if (inline.trim()) lines.push('  '.repeat(depth) + inline.trim());
      inline = '';
    };
    for (const n of nodes) {
      if (isTag(n) && BLOCK_TAGS.has(n.name)) {
        flush();
        const hasBlockChild = n.children.some((c) => isTag(c) && BLOCK_TAGS.has(c.name));
        if (!hasBlockChild || n.name === 'pre') {
          lines.push('  '.repeat(depth) + serialize(n));
        } else {
          const attrs = Object.entries(n.attribs)
            .map(([k, v]) => ` ${k}="${v.replace(/"/g, '&quot;')}"`)
            .join('');
          lines.push(`${'  '.repeat(depth)}<${n.name}${attrs}>`);
          emit(n.children, depth + 1);
          lines.push(`${'  '.repeat(depth)}</${n.name}>`);
        }
      } else {
        inline += serialize(n);
      }
    }
    flush();
  };
  emit(doc.children, 0);
  return lines;
}

export interface LineChange {
  type: 'equal' | 'added' | 'removed';
  lines: string[];
}

export interface WordChange {
  type: 'equal' | 'added' | 'removed';
  value: string;
}

export interface StorageDiff {
  /** 저장 포맷(소스) 줄 단위 비교 */
  source: LineChange[];
  /** 본문 텍스트 단어 단위 비교 */
  text: WordChange[];
  stats: { addedLines: number; removedLines: number; addedWords: number; removedWords: number };
}

export function diffStorage(before: string, after: string): StorageDiff {
  const a = normalizeForDiff(before);
  const b = normalizeForDiff(after);
  const source: LineChange[] = diffArrays(a, b).map((p) => ({
    type: p.added ? 'added' : p.removed ? 'removed' : 'equal',
    lines: p.value,
  }));
  const text: WordChange[] = diffWordsWithSpace(extractText(before), extractText(after)).map((p) => ({
    type: p.added ? 'added' : p.removed ? 'removed' : 'equal',
    value: p.value,
  }));
  const count = (arr: { type: string }[], t: string, f: (x: any) => number) => arr.filter((x) => x.type === t).reduce((s, x) => s + f(x), 0);
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
  return {
    source,
    text,
    stats: {
      addedLines: count(source, 'added', (x) => x.lines.length),
      removedLines: count(source, 'removed', (x) => x.lines.length),
      addedWords: count(text, 'added', (x) => words(x.value)),
      removedWords: count(text, 'removed', (x) => words(x.value)),
    },
  };
}

/**
 * 3-way 병합 (블록 단위). 동시 편집 충돌 시 서로 다른 블록을 수정했다면 자동 병합한다.
 * 같은 블록을 양쪽에서 수정했으면 conflict=true 를 반환한다.
 */
export function mergeStorage(base: string, ours: string, theirs: string): { merged: string; conflict: boolean } {
  const b = normalizeForDiff(base);
  const o = normalizeForDiff(ours);
  const t = normalizeForDiff(theirs);
  // base 대비 각 변경을 base 줄 인덱스 기준 hunk 로 계산
  type Hunk = { start: number; end: number; lines: string[] };
  const hunks = (other: string[]): Hunk[] => {
    const out: Hunk[] = [];
    let idx = 0;
    let cur: Hunk | null = null;
    for (const p of diffArrays(b, other)) {
      if (!p.added && !p.removed) {
        if (cur) out.push(cur);
        cur = null;
        idx += p.value.length;
      } else if (p.removed) {
        cur = cur ?? { start: idx, end: idx, lines: [] };
        cur.end = idx + p.value.length;
        idx += p.value.length;
      } else {
        cur = cur ?? { start: idx, end: idx, lines: [] };
        cur.lines.push(...p.value);
      }
    }
    if (cur) out.push(cur);
    return out;
  };
  const ho = hunks(o);
  const ht = hunks(t);
  const all = [...ho.map((h) => ({ ...h, side: 'o' as const })), ...ht.map((h) => ({ ...h, side: 't' as const }))].sort(
    (x, y) => x.start - y.start || x.end - y.end,
  );
  let conflict = false;
  const merged: string[] = [];
  let pos = 0;
  for (let i = 0; i < all.length; i++) {
    const h = all[i];
    const next = all[i + 1];
    if (next && next.side !== h.side && next.start < Math.max(h.end, h.start + 1) && !(h.start === h.end && next.start === next.end && h.start !== next.start)) {
      // 같은 영역을 양쪽에서 수정
      if (JSON.stringify(h.lines) === JSON.stringify(next.lines) && h.start === next.start && h.end === next.end) {
        merged.push(...b.slice(pos, h.start), ...h.lines);
        pos = h.end;
        i++;
        continue;
      }
      conflict = true;
      break;
    }
    merged.push(...b.slice(pos, h.start), ...h.lines);
    pos = Math.max(pos, h.end);
  }
  if (conflict) return { merged: ours, conflict: true };
  merged.push(...b.slice(pos));
  return { merged: merged.map((l) => l.trim()).join('\n'), conflict: false };
}
