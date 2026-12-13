import fs from 'node:fs/promises';
import path from 'node:path';
import { extractText } from '@ic/storage-format';
import { convertStorage, newStats, type ConvertStats } from './convert/storage';
import type { SourceAdapter, SourcePageMeta, SourceSpace, SourceUser } from './source';
import type { TargetClient } from './target';

export interface MigrateOptions {
  /** 페이지 버전 이력 전체 이관 (기본 true) */
  history: boolean;
  /** 첨부 이력 이관 (기본 false: 최신 버전만) */
  attachmentHistory: boolean;
  comments: boolean;
  restrictions: boolean;
  /** 동시에 처리할 페이지 수 */
  concurrency: number;
  /** 체크포인트 디렉터리 (중단 후 재개, 증분 이관) */
  stateDir: string;
  /** 원본 Confluence 호스트 (절대 URL 링크 → 내부 링크 변환) */
  legacyHosts: string[];
  /** 변경 여부와 관계없이 다시 처리 */
  force: boolean;
  /** 원본 사용자 → 이메일 매핑 (Cloud 는 개인정보 설정으로 이메일이 숨겨지는 경우가 많다) */
  userEmailMap: Record<string, string>;
  /** 공간 권한 기본값 */
  defaultSpaceAccess: 'all_users' | 'private';
  log: (msg: string) => void;
}

interface State {
  space: string;
  pages: Record<string, { version: number; newId: string; at: string }>;
  attachments: Record<string, true>;
  comments: Record<string, true>;
  users: Record<string, string>;
}

export interface SpaceReport {
  space: string;
  startedAt: string;
  finishedAt?: string;
  pages: { total: number; migrated: number; skippedUnchanged: number; failed: number };
  versions: number;
  attachments: { migrated: number; skipped: number; failed: number; bytes: number };
  comments: { migrated: number; failed: number };
  convert: ConvertStats;
  failures: { legacyId: string; title?: string; stage: string; error: string }[];
  finalize?: any;
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

/** 간단한 동시 실행 풀 */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx]);
    }
  });
  await Promise.all(workers);
}

const USER_REF_RE = /ri:(?:account-id|userkey|username)="([^"]+)"/g;

export class Migrator {
  private users = new Map<string, string>();
  private pendingUsers = new Map<string, Promise<string | null>>();

  constructor(
    private source: SourceAdapter,
    private target: TargetClient,
    private opts: MigrateOptions,
  ) {}

  private async ensureUser(u: SourceUser | undefined): Promise<string | null> {
    if (!u) return null;
    const cached = this.users.get(u.legacyId);
    if (cached) return cached;
    let p = this.pendingUsers.get(u.legacyId);
    if (!p) {
      p = this.target
        .importUser({ legacyId: u.legacyId, displayName: u.displayName, email: this.opts.userEmailMap[u.legacyId] ?? u.email })
        .then((r) => {
          this.users.set(u.legacyId, r.id);
          return r.id;
        })
        .catch((err) => {
          this.opts.log(`사용자 이관 실패 ${u.legacyId}: ${err.message}`);
          return null;
        });
      this.pendingUsers.set(u.legacyId, p);
    }
    return p;
  }

  /** 본문에서 멘션된 사용자를 미리 이관한다 */
  private async ensureMentionedUsers(bodies: string[]) {
    const ids = new Set<string>();
    for (const b of bodies) for (const m of b.matchAll(USER_REF_RE)) ids.add(m[1]);
    for (const id of ids) {
      if (this.users.has(id)) continue;
      const u = (await this.source.getUser?.(id).catch(() => null)) ?? { legacyId: id, displayName: id };
      await this.ensureUser(u);
    }
  }

  private convert(body: string, spaceKey: string, stats: ConvertStats) {
    return convertStorage(body, { spaceKey, legacyHosts: this.opts.legacyHosts, resolveUser: (id) => this.users.get(id) ?? null }, stats);
  }

  async migrateSpace(space: SourceSpace): Promise<SpaceReport> {
    const { log } = this.opts;
    const stateFile = path.join(this.opts.stateDir, `${space.key}.state.json`);
    const state = await readJson<State>(stateFile, { space: space.key, pages: {}, attachments: {}, comments: {}, users: {} });
    for (const [k, v] of Object.entries(state.users)) this.users.set(k, v);
    const report: SpaceReport = {
      space: space.key,
      startedAt: new Date().toISOString(),
      pages: { total: 0, migrated: 0, skippedUnchanged: 0, failed: 0 },
      versions: 0,
      attachments: { migrated: 0, skipped: 0, failed: 0, bytes: 0 },
      comments: { migrated: 0, failed: 0 },
      convert: newStats(),
      failures: [],
    };
    let dirty = 0;
    const save = async (force = false) => {
      if (!force && ++dirty % 20 !== 0) return;
      state.users = Object.fromEntries(this.users);
      await writeJsonAtomic(stateFile, state);
    };

    // 1) 공간
    if (space.permissions) {
      for (const p of space.permissions) if (p.principalType === 'user' && p.principalLegacyId) await this.ensureUser({ legacyId: p.principalLegacyId, displayName: p.principalLegacyId });
    }
    await this.target.importSpace({
      legacyId: space.legacyId,
      key: space.key,
      name: space.name,
      description: space.description,
      isPersonal: space.isPersonal,
      archived: space.archived,
      permissions: space.permissions ?? (this.opts.defaultSpaceAccess === 'all_users' ? [{ principalType: 'all_users', role: 'editor' }] : undefined),
    });
    log(`[${space.key}] 공간 생성/갱신 완료`);

    // 2) 페이지 목록 (부모 우선)
    const metas: SourcePageMeta[] = [];
    for await (const m of this.source.listPages(space.key)) metas.push(m);
    metas.sort((a, b) => a.depth - b.depth || (a.position ?? 0) - (b.position ?? 0) || a.title.localeCompare(b.title));
    report.pages.total = metas.length;
    log(`[${space.key}] 페이지 ${metas.length}개 확인`);

    // 깊이별로 묶어서 부모가 항상 먼저 들어가도록 한다
    const levels = new Map<number, SourcePageMeta[]>();
    for (const m of metas) levels.set(m.depth, [...(levels.get(m.depth) ?? []), m]);
    let done = 0;
    for (const depth of [...levels.keys()].sort((a, b) => a - b)) {
      await pool(levels.get(depth)!, this.opts.concurrency, async (meta) => {
        try {
          await this.migratePage(space, meta, state, report);
        } catch (err: any) {
          report.pages.failed++;
          report.failures.push({ legacyId: meta.legacyId, title: meta.title, stage: 'page', error: String(err?.message ?? err) });
          log(`[${space.key}] 실패: ${meta.title} (${meta.legacyId}) - ${err?.message}`);
        }
        done++;
        if (done % 25 === 0 || done === metas.length) log(`[${space.key}] 진행 ${done}/${metas.length}`);
        await save();
      });
    }
    await save(true);

    // 3) 후처리: 링크/계층 복원
    report.finalize = await this.target.finalize(space.key);
    report.finishedAt = new Date().toISOString();
    const reportFile = path.join(this.opts.stateDir, `${space.key}.report.json`);
    await writeJsonAtomic(reportFile, report);
    await fs.writeFile(path.join(this.opts.stateDir, `${space.key}.report.md`), renderReport(report));
    log(`[${space.key}] 완료: 리포트 ${reportFile}`);
    return report;
  }

  private async migratePage(space: SourceSpace, meta: SourcePageMeta, state: State, report: SpaceReport) {
    const prev = state.pages[meta.legacyId];
    const unchanged = prev && prev.version >= meta.version && !this.opts.force;
    if (unchanged) {
      report.pages.skippedUnchanged++;
    } else {
      const versions = await this.source.getVersions(meta, this.opts.history);
      for (const v of versions) await this.ensureUser(v.author);
      await this.ensureMentionedUsers(versions.map((v) => v.body));
      let restrictions: any[] | undefined;
      if (this.opts.restrictions) {
        const rs = await this.source.getRestrictions(meta);
        restrictions = [];
        for (const r of rs) {
          if (r.principalType === 'user') {
            const u = r.principal as SourceUser;
            await this.ensureUser(u);
            restrictions.push({ kind: r.kind, principalType: 'user', principalLegacyId: u.legacyId });
          } else {
            const name = (r.principal as { name: string }).name;
            await this.target.importGroup({ name, memberLegacyIds: [] });
            restrictions.push({ kind: r.kind, principalType: 'group', principalLegacyId: name });
          }
        }
      }
      const res = await this.target.importPage({
        legacyId: meta.legacyId,
        spaceKey: space.key,
        legacyParentId: meta.parentLegacyId,
        position: meta.position,
        labels: meta.labels,
        isHomepage: space.homepageLegacyId === meta.legacyId,
        restrictions,
        versions: versions.map((v) => ({
          version: v.version,
          title: v.title,
          body: this.convert(v.body, space.key, v.version === meta.version ? report.convert : newStats()),
          authorLegacyId: v.author?.legacyId ?? null,
          createdAt: v.createdAt,
          message: v.message,
          minorEdit: v.minorEdit,
        })),
      });
      report.versions += res.versionsImported;
      report.pages.migrated++;
      state.pages[meta.legacyId] = { version: meta.version, newId: res.id, at: new Date().toISOString() };
    }

    // 첨부 (페이지 변경이 없어도 새 첨부는 반영)
    const atts = await this.source.listAttachments(meta, this.opts.attachmentHistory);
    for (const a of atts) {
      const key = `${a.legacyId}@${a.version}`;
      if (state.attachments[key]) {
        report.attachments.skipped++;
        continue;
      }
      try {
        await this.ensureUser(a.author);
        const data = await this.source.downloadAttachment(meta, a);
        const r = await this.target.importAttachment(
          {
            legacyId: a.legacyId,
            legacyPageId: meta.legacyId,
            fileName: a.fileName,
            mediaType: a.mediaType,
            version: a.version,
            createdAt: a.createdAt,
            authorLegacyId: a.author?.legacyId ?? null,
            comment: a.comment,
          },
          data,
        );
        if (r.skipped) report.attachments.skipped++;
        else {
          report.attachments.migrated++;
          report.attachments.bytes += data.length;
        }
        state.attachments[key] = true;
      } catch (err: any) {
        report.attachments.failed++;
        report.failures.push({ legacyId: a.legacyId, title: `${meta.title} / ${a.fileName}`, stage: 'attachment', error: String(err?.message ?? err) });
      }
    }

    if (this.opts.comments && !unchanged) {
      const comments = await this.source.listComments(meta);
      await this.ensureMentionedUsers(comments.map((c) => c.body));
      for (const c of comments) {
        if (state.comments[c.legacyId] && !this.opts.force) continue;
        try {
          await this.ensureUser(c.author);
          await this.target.importComment({
            legacyId: c.legacyId,
            legacyPageId: meta.legacyId,
            legacyParentId: c.parentLegacyId,
            body: this.convert(c.body, space.key, newStats()),
            authorLegacyId: c.author?.legacyId ?? null,
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
            inlineText: c.inlineText ?? null,
            resolved: c.resolved,
          });
          state.comments[c.legacyId] = true;
          report.comments.migrated++;
        } catch (err: any) {
          report.comments.failed++;
          report.failures.push({ legacyId: c.legacyId, title: meta.title, stage: 'comment', error: String(err?.message ?? err) });
        }
      }
    }
  }
}

export function renderReport(r: SpaceReport): string {
  const macros = Object.entries(r.convert.macros).sort((a, b) => b[1] - a[1]);
  const unknown = Object.entries(r.convert.unknownElements).sort((a, b) => b[1] - a[1]);
  const lines = [
    `# 이관 리포트: ${r.space}`,
    '',
    `- 시작: ${r.startedAt}`,
    `- 종료: ${r.finishedAt ?? '-'}`,
    '',
    '| 항목 | 값 |',
    '|---|---|',
    `| 페이지(전체) | ${r.pages.total} |`,
    `| 페이지(이관) | ${r.pages.migrated} |`,
    `| 페이지(변경 없음 건너뜀) | ${r.pages.skippedUnchanged} |`,
    `| 페이지(실패) | ${r.pages.failed} |`,
    `| 버전 | ${r.versions} |`,
    `| 첨부(이관/건너뜀/실패) | ${r.attachments.migrated} / ${r.attachments.skipped} / ${r.attachments.failed} |`,
    `| 첨부 용량 | ${(r.attachments.bytes / 1048576).toFixed(1)} MB |`,
    `| 댓글(이관/실패) | ${r.comments.migrated} / ${r.comments.failed} |`,
    `| 미해결 사용자 멘션 | ${r.convert.userMentionsUnresolved} |`,
    `| 미해결 링크 | ${r.finalize?.unresolvedCount ?? '-'} |`,
    '',
    '## 매크로 사용 현황',
    '',
    macros.length ? macros.map(([k, v]) => `- \`${k}\`: ${v}`).join('\n') : '- 없음',
    '',
    '## 변환되지 않은 요소',
    '',
    unknown.length ? unknown.map(([k, v]) => `- \`${k}\`: ${v}`).join('\n') : '- 없음',
    '',
    '## 실패 목록',
    '',
    r.failures.length ? r.failures.slice(0, 500).map((f) => `- [${f.stage}] ${f.title ?? ''} (${f.legacyId}): ${f.error}`).join('\n') : '- 없음',
    '',
  ];
  if (r.finalize?.unresolvedLinks?.length) {
    lines.push('## 미해결 링크 (상위 200개)', '', ...r.finalize.unresolvedLinks.slice(0, 200).map((u: any) => `- 페이지 ${u.pageId} → ${u.target}`), '');
  }
  return lines.join('\n');
}

/** 이관 전 사전 분석: 규모와 매크로 사용 현황 파악 */
export async function assess(source: SourceAdapter, spaceKeys: string[] | undefined, log: (m: string) => void) {
  const spaces = await source.listSpaces(spaceKeys);
  const result: any[] = [];
  for (const s of spaces) {
    const stats = newStats();
    let pages = 0;
    let versions = 0;
    let attachments = 0;
    let attachmentBytes = 0;
    const authors = new Set<string>();
    for await (const m of source.listPages(s.key)) {
      pages++;
      versions += m.version;
      const [v] = (await source.getVersions(m, false)).slice(-1);
      if (v) {
        convertStorage(v.body, { spaceKey: s.key, resolveUser: () => 'x' }, stats);
        if (v.author) authors.add(v.author.legacyId);
      }
      const atts = await source.listAttachments(m, false);
      attachments += atts.length;
      attachmentBytes += atts.reduce((sum, a) => sum + (a.size || 0), 0);
      if (pages % 50 === 0) log(`[${s.key}] ${pages} 페이지 분석`);
    }
    result.push({ key: s.key, name: s.name, pages, versions, attachments, attachmentBytes, authors: authors.size, macros: stats.macros, unknownElements: stats.unknownElements });
    log(`[${s.key}] 분석 완료: 페이지 ${pages}, 버전 ${versions}, 첨부 ${attachments} (${(attachmentBytes / 1048576).toFixed(1)} MB)`);
  }
  return result;
}

/** 이관 검증: 원본 최신 버전과 대상 본문 텍스트 비교 */
export async function verify(source: SourceAdapter, target: TargetClient, spaceKey: string, legacyHosts: string[], log: (m: string) => void) {
  const mismatches: { legacyId: string; title: string; problem: string }[] = [];
  let checked = 0;
  for await (const m of source.listPages(spaceKey)) {
    checked++;
    const newId = await target.lookup('page', m.legacyId);
    if (!newId) {
      mismatches.push({ legacyId: m.legacyId, title: m.title, problem: '대상에 없음' });
      continue;
    }
    const [v] = (await source.getVersions(m, false)).slice(-1);
    const page = await target.get(`/api/pages/${newId}`);
    if (page.title !== m.title && !page.title.startsWith(`${m.title} (`)) mismatches.push({ legacyId: m.legacyId, title: m.title, problem: `제목 불일치: ${page.title}` });
    const expected = extractText(convertStorage(v.body, { spaceKey, legacyHosts, resolveUser: () => null }));
    const actual = extractText(page.body);
    if (expected.replace(/\s+/g, '') !== actual.replace(/\s+/g, '')) mismatches.push({ legacyId: m.legacyId, title: m.title, problem: '본문 텍스트 불일치' });
    if (checked % 50 === 0) log(`[${spaceKey}] 검증 ${checked}`);
  }
  return { space: spaceKey, checked, mismatches };
}
