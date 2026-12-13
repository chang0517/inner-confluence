import type {
  SourceAdapter,
  SourceAttachment,
  SourceComment,
  SourcePageMeta,
  SourceRestriction,
  SourceSpace,
  SourceUser,
  SourceVersion,
} from '../source';

export interface ConfluenceApiOptions {
  /** Cloud: https://acme.atlassian.net/wiki , Data Center: https://wiki.acme.com (컨텍스트 경로 포함) */
  baseUrl: string;
  /** basic: Cloud(email + API token) / DC 계정, bearer: DC Personal Access Token */
  auth: { type: 'basic'; username: string; password: string } | { type: 'bearer'; token: string };
  /** 동시 요청 수 (Cloud 레이트 리밋 고려, 기본 4) */
  concurrency?: number;
  maxRetries?: number;
  log?: (msg: string) => void;
}

class Semaphore {
  private queue: (() => void)[] = [];
  constructor(private n: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.n <= 0) await new Promise<void>((r) => this.queue.push(r));
    else this.n--;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.n++;
    }
  }
}

/**
 * Confluence REST API v1 어댑터. Cloud 와 Data Center/Server 모두 지원하는 v1 엔드포인트만 사용한다.
 * 429/5xx 는 Retry-After 를 존중하며 지수 백오프로 재시도한다.
 */
export class ConfluenceApiSource implements SourceAdapter {
  readonly name = 'confluence-api';
  private sem: Semaphore;
  private base: string;

  constructor(private opts: ConfluenceApiOptions) {
    this.base = opts.baseUrl.replace(/\/$/, '');
    this.sem = new Semaphore(opts.concurrency ?? 4);
  }

  private headers(): Record<string, string> {
    const a = this.opts.auth;
    return {
      accept: 'application/json',
      authorization: a.type === 'basic' ? `Basic ${Buffer.from(`${a.username}:${a.password}`).toString('base64')}` : `Bearer ${a.token}`,
    };
  }

  private async fetchRaw(pathOrUrl: string): Promise<Response> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${this.base}${pathOrUrl}`;
    const max = this.opts.maxRetries ?? 6;
    return this.sem.run(async () => {
      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await fetch(url, { headers: this.headers(), redirect: 'follow' });
        } catch (err) {
          if (attempt >= max) throw err;
          await sleep(backoff(attempt));
          continue;
        }
        if (res.ok) return res;
        if ((res.status === 429 || res.status >= 500) && attempt < max) {
          const ra = Number(res.headers.get('retry-after'));
          const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : backoff(attempt);
          this.opts.log?.(`HTTP ${res.status} ${url} → ${Math.round(wait)}ms 후 재시도`);
          await sleep(wait);
          continue;
        }
        const text = await res.text().catch(() => '');
        throw new Error(`Confluence API ${res.status} ${url}: ${text.slice(0, 300)}`);
      }
    });
  }

  async get<T = any>(path: string): Promise<T> {
    return (await this.fetchRaw(path)).json() as Promise<T>;
  }

  /** start/limit 페이지네이션 */
  async *paginate<T = any>(path: string, limit = 50): AsyncIterable<T> {
    let start = 0;
    for (;;) {
      const sep = path.includes('?') ? '&' : '?';
      const page = await this.get<{ results: T[]; size: number; _links?: { next?: string } }>(`${path}${sep}start=${start}&limit=${limit}`);
      for (const r of page.results) yield r;
      if (!page._links?.next || page.results.length === 0) return;
      start += page.results.length;
    }
  }

  private user(u: any): SourceUser | undefined {
    if (!u) return undefined;
    const legacyId = u.accountId || u.userKey || u.username;
    if (!legacyId) return undefined;
    return { legacyId, displayName: u.displayName || u.publicName || u.username || legacyId, email: u.email || undefined };
  }

  async getUser(legacyId: string): Promise<SourceUser | null> {
    // Cloud: accountId, DC: userKey 또는 username
    const id = encodeURIComponent(legacyId);
    const cloud = /\.atlassian\.net$/i.test(new URL(this.base).host);
    const tries = cloud ? [`accountId=${id}`] : [`key=${id}`, `username=${id}`, `accountId=${id}`];
    for (const q of tries) {
      try {
        const u = await this.get(`/rest/api/user?${q}`);
        const su = this.user(u);
        if (su) return su;
      } catch {
        /* 다음 시도 */
      }
    }
    return null;
  }

  async listSpaces(keys?: string[]): Promise<SourceSpace[]> {
    const out: SourceSpace[] = [];
    const expand = 'expand=description.plain,homepage';
    if (keys?.length) {
      for (const k of keys) out.push(this.toSpace(await this.get(`/rest/api/space/${encodeURIComponent(k)}?${expand}`)));
      return out;
    }
    for await (const s of this.paginate(`/rest/api/space?${expand}`)) out.push(this.toSpace(s));
    return out;
  }

  private toSpace(s: any): SourceSpace {
    return {
      legacyId: String(s.id),
      key: s.key,
      name: s.name,
      description: s.description?.plain?.value ?? '',
      homepageLegacyId: s.homepage?.id ? String(s.homepage.id) : undefined,
      isPersonal: s.type === 'personal',
      archived: s.status === 'archived',
    };
  }

  async *listPages(spaceKey: string): AsyncIterable<SourcePageMeta> {
    const path = `/rest/api/content?spaceKey=${encodeURIComponent(spaceKey)}&type=page&status=current&expand=ancestors,version,metadata.labels,extensions.position`;
    for await (const p of this.paginate<any>(path, 100)) {
      const anc = (p.ancestors ?? []) as any[];
      yield {
        legacyId: String(p.id),
        spaceKey,
        title: p.title,
        parentLegacyId: anc.length ? String(anc[anc.length - 1].id) : null,
        depth: anc.length,
        position: typeof p.extensions?.position === 'number' ? p.extensions.position : undefined,
        version: p.version?.number ?? 1,
        updatedAt: p.version?.when ?? new Date().toISOString(),
        labels: (p.metadata?.labels?.results ?? []).map((l: any) => l.name),
      };
    }
  }

  async getVersions(page: SourcePageMeta, withHistory: boolean): Promise<SourceVersion[]> {
    const toVersion = (c: any): SourceVersion => ({
      version: c.version?.number ?? 1,
      title: c.title,
      body: c.body?.storage?.value ?? '',
      author: this.user(c.version?.by),
      createdAt: c.version?.when ?? new Date().toISOString(),
      message: c.version?.message ?? '',
      minorEdit: !!c.version?.minorEdit,
    });
    const current = toVersion(await this.get(`/rest/api/content/${page.legacyId}?expand=body.storage,version`));
    if (!withHistory || current.version <= 1) return [current];
    const versions: SourceVersion[] = [];
    // 이전 버전 본문: status=historical&version=N (Cloud/DC 공통)
    const tasks: Promise<void>[] = [];
    for (let v = 1; v < current.version; v++) {
      tasks.push(
        this.get(`/rest/api/content/${page.legacyId}?status=historical&version=${v}&expand=body.storage,version`)
          .then((c) => void versions.push(toVersion(c)))
          .catch((err) => this.opts.log?.(`버전 ${page.legacyId}@${v} 조회 실패(건너뜀): ${String(err).slice(0, 200)}`)),
      );
    }
    await Promise.all(tasks);
    versions.push(current);
    return versions.sort((a, b) => a.version - b.version);
  }

  async listAttachments(page: SourcePageMeta, withHistory: boolean): Promise<SourceAttachment[]> {
    const out: SourceAttachment[] = [];
    for await (const a of this.paginate<any>(`/rest/api/content/${page.legacyId}/child/attachment?expand=version`, 100)) {
      const cur: SourceAttachment & { _download: string } = {
        legacyId: String(a.id),
        fileName: a.title,
        mediaType: a.metadata?.mediaType ?? a.extensions?.mediaType ?? 'application/octet-stream',
        size: a.extensions?.fileSize ?? 0,
        version: a.version?.number ?? 1,
        createdAt: a.version?.when ?? new Date().toISOString(),
        author: this.user(a.version?.by),
        comment: a.metadata?.comment ?? a.version?.message ?? '',
        _download: a._links?.download,
      };
      if (withHistory && cur.version > 1) {
        // 첨부 이력: /rest/api/content/{attId}/version (Cloud), DC 에서는 지원되지 않을 수 있어 실패 시 최신만
        try {
          for await (const v of this.paginate<any>(`/rest/api/content/${a.id}/version`, 50)) {
            if (v.number === cur.version) continue;
            out.push({
              ...cur,
              version: v.number,
              createdAt: v.when,
              author: this.user(v.by),
              comment: v.message ?? '',
              _download: `/download/attachments/${page.legacyId}/${encodeURIComponent(a.title)}?version=${v.number}&api=v2`,
            } as SourceAttachment);
          }
        } catch (err) {
          this.opts.log?.(`첨부 이력 조회 실패(${a.title}): 최신 버전만 이관합니다.`);
        }
      }
      out.push(cur);
    }
    return out.sort((a, b) => a.fileName.localeCompare(b.fileName) || a.version - b.version);
  }

  async downloadAttachment(page: SourcePageMeta, att: SourceAttachment): Promise<Buffer> {
    const link = (att as any)._download || `/download/attachments/${page.legacyId}/${encodeURIComponent(att.fileName)}?version=${att.version}`;
    const res = await this.fetchRaw(link);
    return Buffer.from(await res.arrayBuffer());
  }

  async listComments(page: SourcePageMeta): Promise<SourceComment[]> {
    const out: SourceComment[] = [];
    const path = `/rest/api/content/${page.legacyId}/child/comment?depth=all&expand=body.storage,version,history,ancestors,extensions.inlineProperties,extensions.resolution`;
    for await (const c of this.paginate<any>(path, 100)) {
      const anc = (c.ancestors ?? []).filter((x: any) => x.type === 'comment');
      out.push({
        legacyId: String(c.id),
        parentLegacyId: anc.length ? String(anc[anc.length - 1].id) : null,
        body: c.body?.storage?.value ?? '',
        author: this.user(c.history?.createdBy ?? c.version?.by),
        createdAt: c.history?.createdDate ?? c.version?.when,
        updatedAt: c.version?.when,
        inlineText: c.extensions?.inlineProperties?.originalSelection,
        resolved: c.extensions?.resolution?.status === 'resolved',
      });
    }
    // 부모 댓글이 먼저 오도록 정렬
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getRestrictions(page: SourcePageMeta): Promise<SourceRestriction[]> {
    const out: SourceRestriction[] = [];
    for (const [op, kind] of [['read', 'view'], ['update', 'edit']] as const) {
      try {
        const r = await this.get(`/rest/api/content/${page.legacyId}/restriction/byOperation/${op}?expand=restrictions.user,restrictions.group`);
        for (const u of r.restrictions?.user?.results ?? []) {
          const su = this.user(u);
          if (su) out.push({ kind, principalType: 'user', principal: su });
        }
        for (const g of r.restrictions?.group?.results ?? []) out.push({ kind, principalType: 'group', principal: { name: g.name } });
      } catch (err) {
        this.opts.log?.(`제한 조회 실패(${page.legacyId}/${op}): ${String(err).slice(0, 120)}`);
      }
    }
    return out;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt: number) => Math.min(60_000, 500 * 2 ** attempt + Math.random() * 250);
