/** Inner Confluence 이관 API 클라이언트 */
export class TargetClient {
  constructor(
    private baseUrl: string,
    private token: string,
    private source = 'confluence',
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  private async req<T = any>(method: string, path: string, body?: unknown, attempt = 0): Promise<T> {
    const isForm = body instanceof FormData;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(isForm || body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      });
    } catch (err) {
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        return this.req(method, path, body, attempt + 1);
      }
      throw err;
    }
    if (res.status >= 500 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      return this.req(method, path, body, attempt + 1);
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = new Error(`IC ${method} ${path} → ${res.status}: ${json?.message ?? text}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return json as T;
  }

  get<T = any>(path: string) {
    return this.req<T>('GET', path);
  }

  importUser(u: { legacyId: string; email?: string; displayName: string; active?: boolean }) {
    return this.req<{ id: string }>('POST', '/api/admin/import/user', { source: this.source, ...u });
  }
  importGroup(g: { name: string; memberLegacyIds: string[] }) {
    return this.req<{ id: string }>('POST', '/api/admin/import/group', { source: this.source, ...g });
  }
  importSpace(s: Record<string, unknown>) {
    return this.req<{ id: string; key: string }>('POST', '/api/admin/import/space', { source: this.source, ...s });
  }
  importPage(p: Record<string, unknown>) {
    return this.req<{ id: string; versionsImported: number; skipped: number }>('POST', '/api/admin/import/page', { source: this.source, ...p });
  }
  importComment(c: Record<string, unknown>) {
    return this.req<{ id: string }>('POST', '/api/admin/import/comment', { source: this.source, ...c });
  }
  importAttachment(meta: Record<string, unknown>, data: Buffer) {
    const fd = new FormData();
    fd.append('meta', JSON.stringify({ source: this.source, ...meta }));
    fd.append('file', new Blob([new Uint8Array(data)]), String(meta.fileName ?? 'file'));
    return this.req<{ id: string; skipped: boolean; sha256?: string }>('POST', '/api/admin/import/attachment', fd);
  }
  finalize(spaceKey: string) {
    return this.req<any>('POST', '/api/admin/import/finalize', { source: this.source, spaceKey });
  }
  async lookup(entity: string, legacyId: string): Promise<string | null> {
    try {
      const r = await this.get<{ new_id: string }>(
        `/api/admin/import/map?source=${encodeURIComponent(this.source)}&entity=${encodeURIComponent(entity)}&legacyId=${encodeURIComponent(legacyId)}`,
      );
      return r.new_id;
    } catch (err: any) {
      if (err.status === 404) return null;
      throw err;
    }
  }
}
