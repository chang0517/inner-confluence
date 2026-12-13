/** 원본(Confluence) 데이터 접근 추상화. REST API 와 XML 내보내기 모두 이 인터페이스를 구현한다. */

export interface SourceUser {
  legacyId: string;
  displayName: string;
  email?: string;
}

export interface SourceSpace {
  legacyId: string;
  key: string;
  name: string;
  description: string;
  homepageLegacyId?: string;
  isPersonal: boolean;
  archived: boolean;
  permissions?: { principalType: 'user' | 'group' | 'all_users' | 'anonymous'; principalLegacyId?: string; role: 'viewer' | 'commenter' | 'editor' | 'admin' }[];
}

export interface SourcePageMeta {
  legacyId: string;
  spaceKey: string;
  title: string;
  parentLegacyId: string | null;
  /** 루트에서의 깊이 (부모 우선 정렬용) */
  depth: number;
  position?: number;
  version: number;
  updatedAt: string;
  labels: string[];
}

export interface SourceVersion {
  version: number;
  title: string;
  /** Confluence storage format */
  body: string;
  author?: SourceUser;
  createdAt: string;
  message: string;
  minorEdit: boolean;
}

export interface SourceAttachment {
  legacyId: string;
  fileName: string;
  mediaType: string;
  size: number;
  version: number;
  createdAt: string;
  author?: SourceUser;
  comment: string;
}

export interface SourceComment {
  legacyId: string;
  parentLegacyId: string | null;
  body: string;
  author?: SourceUser;
  createdAt: string;
  updatedAt?: string;
  inlineText?: string;
  resolved: boolean;
}

export interface SourceRestriction {
  kind: 'view' | 'edit';
  principalType: 'user' | 'group';
  principal: SourceUser | { name: string };
}

export interface SourceAdapter {
  readonly name: string;
  listSpaces(keys?: string[]): Promise<SourceSpace[]>;
  listPages(spaceKey: string): AsyncIterable<SourcePageMeta>;
  /** 버전 목록(오래된 순). withHistory=false 이면 최신 버전만 */
  getVersions(page: SourcePageMeta, withHistory: boolean): Promise<SourceVersion[]>;
  listAttachments(page: SourcePageMeta, withHistory: boolean): Promise<SourceAttachment[]>;
  downloadAttachment(page: SourcePageMeta, att: SourceAttachment): Promise<Buffer>;
  listComments(page: SourcePageMeta): Promise<SourceComment[]>;
  getRestrictions(page: SourcePageMeta): Promise<SourceRestriction[]>;
  listGroups?(): Promise<{ name: string; members: SourceUser[] }[]>;
  /** 멘션 등에서만 등장하는 사용자 정보 조회 (선택) */
  getUser?(legacyId: string): Promise<SourceUser | null>;
}
