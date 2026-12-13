import path from 'node:path';

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback === undefined) throw new Error(`환경 변수 ${name} 가 필요합니다.`);
    return fallback;
  }
  return v;
}

export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  sessionSecret: string;
  sessionTtlHours: number;
  publicBaseUrl: string;
  storage: { driver: 'local' | 's3'; localDir: string; s3Bucket?: string; s3Region?: string; s3Endpoint?: string };
  bootstrapAdmin?: { email: string; password: string };
  /** 리버스 프록시 SSO 연동: 이 헤더의 이메일을 신뢰하여 로그인 처리 */
  trustedAuthHeader?: string;
  extraPlugins: string[];
  pluginConfig: Record<string, Record<string, unknown>>;
  webDistDir?: string;
  maxUploadBytes: number;
  allowSignup: boolean;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const admin = process.env.BOOTSTRAP_ADMIN_EMAIL && process.env.BOOTSTRAP_ADMIN_PASSWORD
    ? { email: process.env.BOOTSTRAP_ADMIN_EMAIL, password: process.env.BOOTSTRAP_ADMIN_PASSWORD }
    : undefined;
  let pluginConfig: Record<string, Record<string, unknown>> = {};
  if (process.env.IC_PLUGIN_CONFIG) pluginConfig = JSON.parse(process.env.IC_PLUGIN_CONFIG);
  return {
    port: Number(env('PORT', '8080')),
    host: env('HOST', '0.0.0.0'),
    databaseUrl: env('DATABASE_URL', 'postgres://ic:ic@localhost:5432/inner_confluence'),
    sessionSecret: env('SESSION_SECRET', 'dev-only-secret-change-me-please-0123456789'),
    sessionTtlHours: Number(env('SESSION_TTL_HOURS', '168')),
    publicBaseUrl: env('PUBLIC_BASE_URL', 'http://localhost:8080').replace(/\/$/, ''),
    storage: {
      driver: env('STORAGE_DRIVER', 'local') as 'local' | 's3',
      localDir: path.resolve(env('STORAGE_LOCAL_DIR', './storage')),
      s3Bucket: process.env.S3_BUCKET,
      s3Region: process.env.S3_REGION,
      s3Endpoint: process.env.S3_ENDPOINT,
    },
    bootstrapAdmin: admin,
    trustedAuthHeader: process.env.TRUSTED_AUTH_HEADER?.toLowerCase() || undefined,
    extraPlugins: env('IC_PLUGINS', '').split(',').map((s) => s.trim()).filter(Boolean),
    pluginConfig,
    webDistDir: process.env.WEB_DIST_DIR,
    maxUploadBytes: Number(env('MAX_UPLOAD_MB', '200')) * 1024 * 1024,
    allowSignup: env('ALLOW_SIGNUP', 'false') === 'true',
    ...overrides,
  };
}
