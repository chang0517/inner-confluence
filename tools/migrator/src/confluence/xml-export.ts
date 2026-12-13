import fs from 'node:fs/promises';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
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

/**
 * Confluence XML 공간 내보내기(Space export → XML) 어댑터.
 * 사용법: 내보낸 zip 을 압축 해제한 디렉터리(entities.xml, attachments/ 포함)를 지정한다.
 *
 * entities.xml 은 Hibernate 객체 그래프 덤프이다. 주요 클래스:
 *   Space, Page, BodyContent, Attachment, Comment, Label, Labelling, ContentProperty, ConfluenceUserImpl
 * 과거 버전 페이지는 originalVersion 속성으로 현재 페이지를 가리킨다.
 *
 * 주의: entities.xml 전체를 메모리에 올리므로 수 GB 규모 공간은 REST API 방식을 권장한다.
 */

type XObj = { '@_class': string; id?: any[]; property?: any[]; collection?: any[] };

const valueOf = (node: any): string => {
  if (node == null) return '';
  if (typeof node !== 'object') return String(node);
  if (node.__cdata !== undefined) return String(node.__cdata);
  if (node['#text'] !== undefined) return String(node['#text']);
  return '';
};

class Obj {
  constructor(readonly raw: XObj) {}
  get cls() {
    return this.raw['@_class'];
  }
  get id(): string {
    return valueOf(this.raw.id?.[0]);
  }
  private propNode(name: string) {
    return this.raw.property?.find((p) => p['@_name'] === name);
  }
  prop(name: string): string {
    return valueOf(this.propNode(name));
  }
  /** 다른 객체를 참조하는 속성의 id */
  ref(name: string): string | null {
    const p = this.propNode(name);
    if (!p?.id) return null;
    return valueOf(p.id[0]) || null;
  }
  refs(collection: string): string[] {
    const c = this.raw.collection?.find((x) => x['@_name'] === collection);
    return (c?.element ?? []).map((e: any) => valueOf(e.id?.[0]));
  }
}

const toIso = (s: string) => {
  if (!s) return new Date(0).toISOString();
  const d = new Date(s.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'));
  return Number.isNaN(+d) ? new Date(0).toISOString() : d.toISOString();
};

export class ConfluenceXmlSource implements SourceAdapter {
  readonly name = 'confluence-xml';
  private byClass = new Map<string, Obj[]>();
  private byKey = new Map<string, Obj>();
  private loaded = false;

  constructor(private dir: string) {}

  async load() {
    if (this.loaded) return;
    const xml = await fs.readFile(path.join(this.dir, 'entities.xml'), 'utf8');
    const parser = new XMLParser({
      ignoreAttributes: false,
      cdataPropName: '__cdata',
      isArray: (name) => ['object', 'property', 'collection', 'element', 'id'].includes(name),
      parseTagValue: false,
      trimValues: false,
    });
    const doc = parser.parse(xml);
    const objects: XObj[] = doc['hibernate-generic']?.object ?? [];
    for (const raw of objects) {
      const o = new Obj(raw);
      const list = this.byClass.get(o.cls) ?? [];
      list.push(o);
      this.byClass.set(o.cls, list);
      this.byKey.set(`${o.cls}:${o.id}`, o);
    }
    this.loaded = true;
  }

  private all(cls: string) {
    return this.byClass.get(cls) ?? [];
  }
  private get(cls: string, id: string | null) {
    return id ? this.byKey.get(`${cls}:${id}`) : undefined;
  }

  private user(key: string | null): SourceUser | undefined {
    if (!key) return undefined;
    const u = this.get('ConfluenceUserImpl', key);
    const name = u?.prop('name') || key;
    return { legacyId: key, displayName: u?.prop('displayName') || name, email: u?.prop('email') || undefined };
  }

  private bodyOf(content: Obj): string {
    for (const id of content.refs('bodyContents')) {
      const b = this.get('BodyContent', id);
      if (b) return b.prop('body');
    }
    // bodyContents 컬렉션이 없는 구버전: BodyContent.content 역참조
    const b = this.all('BodyContent').find((x) => x.ref('content') === content.id);
    return b?.prop('body') ?? '';
  }

  async listSpaces(keys?: string[]): Promise<SourceSpace[]> {
    await this.load();
    return this.all('Space')
      .filter((s) => !keys?.length || keys.map((k) => k.toUpperCase()).includes(s.prop('key').toUpperCase()))
      .map((s) => {
        const desc = this.get('SpaceDescription', s.ref('description'));
        return {
          legacyId: s.id,
          key: s.prop('key'),
          name: s.prop('name'),
          description: desc ? this.bodyOf(desc).replace(/<[^>]+>/g, '') : '',
          homepageLegacyId: s.ref('homePage') ?? undefined,
          isPersonal: s.prop('spaceType') === 'personal',
          archived: s.prop('spaceStatus').toUpperCase() === 'ARCHIVED',
        };
      });
  }

  private currentPages(spaceKey: string): Obj[] {
    const space = this.all('Space').find((s) => s.prop('key').toUpperCase() === spaceKey.toUpperCase());
    if (!space) return [];
    return this.all('Page').filter((p) => p.ref('space') === space.id && !p.ref('originalVersion') && (p.prop('contentStatus') || 'current') === 'current');
  }

  async *listPages(spaceKey: string): AsyncIterable<SourcePageMeta> {
    await this.load();
    const pages = this.currentPages(spaceKey);
    const byId = new Map(pages.map((p) => [p.id, p]));
    const labelsOf = (id: string) =>
      this.all('Labelling')
        .filter((l) => l.ref('content') === id)
        .map((l) => this.get('Label', l.ref('label'))?.prop('name'))
        .filter((x): x is string => !!x);
    const depthOf = (p: Obj): number => {
      let d = 0;
      let cur = p.ref('parent');
      while (cur && byId.has(cur) && d < 100) {
        d++;
        cur = byId.get(cur)!.ref('parent');
      }
      return d;
    };
    for (const p of pages) {
      const pos = p.prop('position');
      yield {
        legacyId: p.id,
        spaceKey,
        title: p.prop('title'),
        parentLegacyId: p.ref('parent'),
        depth: depthOf(p),
        position: pos ? Number(pos) : undefined,
        version: Number(p.prop('version') || 1),
        updatedAt: toIso(p.prop('lastModificationDate')),
        labels: labelsOf(p.id),
      };
    }
  }

  async getVersions(page: SourcePageMeta, withHistory: boolean): Promise<SourceVersion[]> {
    await this.load();
    const cur = this.get('Page', page.legacyId);
    if (!cur) return [];
    const objs = [cur, ...(withHistory ? this.all('Page').filter((p) => p.ref('originalVersion') === page.legacyId) : [])];
    return objs
      .map((o) => ({
        version: Number(o.prop('version') || 1),
        title: o.prop('title'),
        body: this.bodyOf(o),
        author: this.user(o.ref('lastModifier') ?? o.ref('creator')),
        createdAt: toIso(o.prop('lastModificationDate') || o.prop('creationDate')),
        message: o.prop('versionComment'),
        minorEdit: false,
      }))
      .sort((a, b) => a.version - b.version);
  }

  private contentProps(contentId: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const cp of this.all('ContentProperty')) {
      if (cp.ref('content') === contentId) out[cp.prop('name')] = cp.prop('stringValue') || cp.prop('longValue');
    }
    return out;
  }

  async listAttachments(page: SourcePageMeta, withHistory: boolean): Promise<SourceAttachment[]> {
    await this.load();
    const all = this.all('Attachment').filter((a) => (a.ref('containerContent') ?? a.ref('content')) === page.legacyId);
    const currents = all.filter((a) => !a.ref('originalVersion') && (a.prop('contentStatus') || 'current') === 'current');
    const out: SourceAttachment[] = [];
    for (const a of currents) {
      const versions = [a, ...(withHistory ? this.all('Attachment').filter((h) => h.ref('originalVersion') === a.id) : [])];
      for (const v of versions) {
        const props = { ...this.contentProps(a.id), ...this.contentProps(v.id) };
        out.push({
          legacyId: a.id,
          fileName: a.prop('title') || a.prop('fileName'),
          mediaType: props.MEDIA_TYPE || a.prop('contentType') || 'application/octet-stream',
          size: Number(props.FILESIZE || v.prop('fileSize') || 0),
          version: Number(v.prop('version') || v.prop('attachmentVersion') || 1),
          createdAt: toIso(v.prop('lastModificationDate') || v.prop('creationDate')),
          author: this.user(v.ref('lastModifier') ?? v.ref('creator')),
          comment: v.prop('versionComment') || v.prop('comment'),
        });
      }
    }
    return out.sort((a, b) => a.fileName.localeCompare(b.fileName) || a.version - b.version);
  }

  async downloadAttachment(page: SourcePageMeta, att: SourceAttachment): Promise<Buffer> {
    const candidates = [
      path.join(this.dir, 'attachments', page.legacyId, att.legacyId, String(att.version)),
      path.join(this.dir, 'attachments', page.legacyId, att.legacyId, `${att.version}`, 'data'),
    ];
    for (const c of candidates) {
      try {
        return await fs.readFile(c);
      } catch {
        /* 다음 후보 */
      }
    }
    throw new Error(`첨부 파일을 찾을 수 없습니다: ${candidates[0]}`);
  }

  async listComments(page: SourcePageMeta): Promise<SourceComment[]> {
    await this.load();
    return this.all('Comment')
      .filter((c) => (c.ref('containerContent') ?? c.ref('content')) === page.legacyId && !c.ref('originalVersion'))
      .filter((c) => (c.prop('contentStatus') || 'current') === 'current')
      .map((c) => {
        const props = this.contentProps(c.id);
        return {
          legacyId: c.id,
          parentLegacyId: c.ref('parent'),
          body: this.bodyOf(c),
          author: this.user(c.ref('creator')),
          createdAt: toIso(c.prop('creationDate')),
          updatedAt: toIso(c.prop('lastModificationDate') || c.prop('creationDate')),
          inlineText: props['inline-original-selection'] || undefined,
          resolved: props['status'] === 'resolved',
        };
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getRestrictions(page: SourcePageMeta): Promise<SourceRestriction[]> {
    await this.load();
    const out: SourceRestriction[] = [];
    for (const perm of this.all('ContentPermission')) {
      const set = this.get('ContentPermissionSet', perm.ref('owningSet'));
      if (!set || set.ref('owningContent') !== page.legacyId) continue;
      const kind = set.prop('type') === 'View' ? 'view' : 'edit';
      const userKey = perm.ref('userSubject');
      const group = perm.prop('groupName');
      if (userKey) out.push({ kind, principalType: 'user', principal: this.user(userKey)! });
      else if (group) out.push({ kind, principalType: 'group', principal: { name: group } });
    }
    return out;
  }
}
