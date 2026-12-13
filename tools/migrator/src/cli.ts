#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConfluenceApiSource } from './confluence/api';
import { ConfluenceXmlSource } from './confluence/xml-export';
import { assess, Migrator, verify } from './pipeline';
import type { SourceAdapter } from './source';
import { TargetClient } from './target';

const HELP = `Confluence → Inner Confluence 이관 도구

사용법:
  ic-migrate assess  [--spaces KEY1,KEY2]            이관 전 규모/매크로 분석 (원본만 필요)
  ic-migrate migrate --spaces KEY1,KEY2 [옵션]        이관 실행 (재실행 시 변경분만 증분 이관)
  ic-migrate verify  --spaces KEY1                    이관 결과 검증 (원본 ↔ 대상 본문 비교)

원본 지정 (택 1):
  REST API: 환경변수 CONFLUENCE_BASE_URL, CONFLUENCE_USER + CONFLUENCE_TOKEN (Cloud/DC basic)
            또는 CONFLUENCE_PAT (Data Center Personal Access Token)
  XML 내보내기: --xml <압축 해제한 디렉터리>

대상:
  IC_BASE_URL, IC_TOKEN (시스템 관리자 API 토큰)

옵션:
  --no-history            버전 이력 없이 최신 버전만 이관
  --attachment-history    첨부 이력까지 이관
  --no-comments           댓글 제외
  --no-restrictions       페이지 제한 제외
  --concurrency N         동시 처리 페이지 수 (기본 4)
  --state-dir DIR         체크포인트/리포트 디렉터리 (기본 .migrator-state)
  --legacy-hosts h1,h2    구 위키 호스트 (절대 URL 링크를 내부 링크로 변환)
  --user-map FILE         사용자 이메일 매핑 CSV (legacyId,email)
  --private               공간을 비공개로 생성 (기본: 로그인 사용자 전체 편집 가능)
  --force                 변경 여부와 무관하게 모든 페이지 재처리
`;

function env(name: string): string | undefined {
  return process.env[name] || undefined;
}

async function loadUserMap(file?: string): Promise<Record<string, string>> {
  if (!file) return {};
  const text = await fs.readFile(file, 'utf8');
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const [id, email] = line.split(',').map((s) => s?.trim());
    if (id && email && email.includes('@')) out[id] = email;
  }
  return out;
}

function makeSource(xmlDir: string | undefined, log: (m: string) => void): SourceAdapter {
  if (xmlDir) return new ConfluenceXmlSource(path.resolve(xmlDir));
  const baseUrl = env('CONFLUENCE_BASE_URL');
  if (!baseUrl) throw new Error('CONFLUENCE_BASE_URL 또는 --xml 이 필요합니다.');
  const pat = env('CONFLUENCE_PAT');
  const auth = pat
    ? ({ type: 'bearer', token: pat } as const)
    : ({ type: 'basic', username: env('CONFLUENCE_USER') ?? '', password: env('CONFLUENCE_TOKEN') ?? '' } as const);
  return new ConfluenceApiSource({ baseUrl, auth, concurrency: Number(env('CONFLUENCE_CONCURRENCY') ?? 4), log });
}

function makeTarget(): TargetClient {
  const base = env('IC_BASE_URL');
  const token = env('IC_TOKEN');
  if (!base || !token) throw new Error('IC_BASE_URL, IC_TOKEN 환경변수가 필요합니다.');
  return new TargetClient(base, token);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      spaces: { type: 'string' },
      xml: { type: 'string' },
      'no-history': { type: 'boolean' },
      'attachment-history': { type: 'boolean' },
      'no-comments': { type: 'boolean' },
      'no-restrictions': { type: 'boolean' },
      concurrency: { type: 'string' },
      'state-dir': { type: 'string' },
      'legacy-hosts': { type: 'string' },
      'user-map': { type: 'string' },
      private: { type: 'boolean' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const cmd = positionals[0];
  if (!cmd || values.help) {
    console.log(HELP);
    return;
  }
  const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
  const spaceKeys = values.spaces?.split(',').map((s) => s.trim()).filter(Boolean);
  const source = makeSource(values.xml, log);
  const stateDir = path.resolve(values['state-dir'] ?? '.migrator-state');
  const legacyHosts = (values['legacy-hosts'] ?? (env('CONFLUENCE_BASE_URL') ? new URL(env('CONFLUENCE_BASE_URL')!).host : ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (cmd === 'assess') {
    const result = await assess(source, spaceKeys, log);
    await fs.mkdir(stateDir, { recursive: true });
    const file = path.join(stateDir, 'assessment.json');
    await fs.writeFile(file, JSON.stringify(result, null, 2));
    console.table(result.map((r) => ({ key: r.key, pages: r.pages, versions: r.versions, attachments: r.attachments, MB: (r.attachmentBytes / 1048576).toFixed(1), authors: r.authors })));
    log(`분석 결과 저장: ${file}`);
    return;
  }

  if (cmd === 'migrate') {
    if (!spaceKeys?.length) throw new Error('--spaces 를 지정하세요.');
    const target = makeTarget();
    const migrator = new Migrator(source, target, {
      history: !values['no-history'],
      attachmentHistory: !!values['attachment-history'],
      comments: !values['no-comments'],
      restrictions: !values['no-restrictions'],
      concurrency: Number(values.concurrency ?? 4),
      stateDir,
      legacyHosts,
      force: !!values.force,
      userEmailMap: await loadUserMap(values['user-map']),
      defaultSpaceAccess: values.private ? 'private' : 'all_users',
      log,
    });
    const spaces = await source.listSpaces(spaceKeys);
    if (spaces.length !== spaceKeys.length) log(`경고: 일부 공간을 찾지 못했습니다. 요청 ${spaceKeys.join(',')} / 발견 ${spaces.map((s) => s.key).join(',')}`);
    let failed = 0;
    for (const s of spaces) {
      const r = await migrator.migrateSpace(s);
      failed += r.pages.failed + r.attachments.failed + r.comments.failed;
    }
    if (failed) {
      log(`완료 (실패 ${failed}건). 리포트를 확인하고 다시 실행하면 실패 항목만 재시도합니다.`);
      process.exitCode = 2;
    }
    return;
  }

  if (cmd === 'verify') {
    if (!spaceKeys?.length) throw new Error('--spaces 를 지정하세요.');
    const target = makeTarget();
    let bad = 0;
    for (const k of spaceKeys) {
      const r = await verify(source, target, k, legacyHosts, log);
      await fs.mkdir(stateDir, { recursive: true });
      await fs.writeFile(path.join(stateDir, `${k}.verify.json`), JSON.stringify(r, null, 2));
      log(`[${k}] 검증 ${r.checked}건, 불일치 ${r.mismatches.length}건`);
      bad += r.mismatches.length;
    }
    if (bad) process.exitCode = 3;
    return;
  }

  console.log(HELP);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
