import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { Config } from '../config';

/** 첨부파일 바이너리 저장소. 키는 sha256 기반 내용 주소(content-addressed)라 중복 저장되지 않는다. */
export interface BlobStorage {
  put(data: Buffer): Promise<{ key: string; sha256: string; size: number }>;
  get(key: string): Promise<Readable>;
  exists(key: string): Promise<boolean>;
}

export class LocalBlobStorage implements BlobStorage {
  constructor(private dir: string) {}

  private pathOf(key: string) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('잘못된 저장소 키');
    return path.join(this.dir, key.slice(0, 2), key.slice(2, 4), key);
  }

  async put(data: Buffer) {
    const sha = createHash('sha256').update(data).digest('hex');
    const p = this.pathOf(sha);
    await fs.mkdir(path.dirname(p), { recursive: true });
    try {
      await fs.access(p);
    } catch {
      const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, p);
    }
    return { key: sha, sha256: sha, size: data.length };
  }

  async get(key: string) {
    return createReadStream(this.pathOf(key));
  }

  async exists(key: string) {
    try {
      await fs.access(this.pathOf(key));
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * S3 호환 저장소 (AWS S3, MinIO, NCP Object Storage 등).
 * @aws-sdk/client-s3 는 선택 의존성으로, S3 드라이버 사용 시에만 설치하면 된다.
 */
export class S3BlobStorage implements BlobStorage {
  private clientP: Promise<any>;
  constructor(private bucket: string, region?: string, endpoint?: string) {
    const modName = '@aws-sdk/client-s3';
    this.clientP = import(modName).then((m: any) => ({ m, c: new m.S3Client({ region, endpoint, forcePathStyle: !!endpoint }) }));
  }
  async put(data: Buffer) {
    const { m, c } = await this.clientP;
    const sha = createHash('sha256').update(data).digest('hex');
    if (!(await this.exists(sha))) await c.send(new m.PutObjectCommand({ Bucket: this.bucket, Key: `blobs/${sha}`, Body: data }));
    return { key: sha, sha256: sha, size: data.length };
  }
  async get(key: string) {
    const { m, c } = await this.clientP;
    const r = await c.send(new m.GetObjectCommand({ Bucket: this.bucket, Key: `blobs/${key}` }));
    return r.Body as Readable;
  }
  async exists(key: string) {
    const { m, c } = await this.clientP;
    try {
      await c.send(new m.HeadObjectCommand({ Bucket: this.bucket, Key: `blobs/${key}` }));
      return true;
    } catch {
      return false;
    }
  }
}

export function createBlobStorage(cfg: Config): BlobStorage {
  if (cfg.storage.driver === 's3') {
    if (!cfg.storage.s3Bucket) throw new Error('S3_BUCKET 이 필요합니다.');
    return new S3BlobStorage(cfg.storage.s3Bucket, cfg.storage.s3Region, cfg.storage.s3Endpoint);
  }
  return new LocalBlobStorage(cfg.storage.localDir);
}
