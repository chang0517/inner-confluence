# Inner Confluence

사내 위키 플랫폼 — Atlassian Confluence 대체를 목표로 직접 구축한 문서 협업 시스템과, 기존 Confluence 데이터를 손실 없이 옮기기 위한 이관 도구입니다.

| 영역 | 구성 요소 | 위치 |
|---|---|---|
| 서버 | Fastify + PostgreSQL REST API | `apps/server` |
| 웹 | React + TipTap WYSIWYG 편집기 | `apps/web` |
| 저장 포맷 | 본문 포맷 정의, 정제(sanitize), 렌더링, diff/3-way 병합 | `packages/storage-format` |
| 플러그인 SDK | 매크로·이벤트·REST 라우트 확장 API | `packages/plugin-sdk` |
| 기본 플러그인 | 기본 매크로 23종, 감시자 알림, 웹훅, Jira | `plugins/*` |
| 이관 도구 | Confluence REST/XML → 변환 → 적재 → 검증 CLI | `tools/migrator` |
| 문서 | 아키텍처, 운영, 이관 계획, 프로젝트 관리 | `docs/` |

## 주요 기능

- **공간(Space)·페이지 계층**: 트리 탐색, 이동/복사, 정렬, 휴지통(복원/영구 삭제), 템플릿
- **형상관리**: 모든 저장이 불변 버전으로 남음, 버전 보기·비교(텍스트/소스 diff)·복원(이력 보존), 변경 설명/사소한 수정, 자동 저장 초안
- **동시 편집 보호**: 낙관적 잠금 + 블록 단위 3-way 자동 병합, 같은 블록 충돌 시 409와 최신 본문 제공
- **권한**: 공간 역할(보기/댓글/편집/관리) × 사용자/그룹/로그인 사용자 전체/익명, 페이지 보기 제한(하위 상속)·편집 제한 — Confluence 권한 모델과 동일한 의미
- **협업**: 댓글 스레드/해결, 멘션, 레이블, 감시(watch) 알림, 즐겨찾기, 역링크
- **첨부파일**: 버전 관리, 내용 주소(SHA-256) 저장으로 중복 제거, 로컬 디스크 또는 S3 호환 스토리지
- **검색**: 한국어 부분 일치(pg_trgm), 공간/레이블/유형 필터, 권한 필터링
- **플러그인**: 매크로/이벤트 훅/REST 라우트, 관리자 화면에서 활성화·설정, KV 저장소
- **운영/보안**: 감사 로그, API 토큰, CSRF 방어, XSS 정제(저장 시 + 렌더 후 2중), 리버스 프록시 SSO 헤더 연동
- **이관 호환**: 구 Confluence URL(`/wiki/spaces/.../pages/{id}`, `viewpage.action?pageId=`, `/display/KEY/Title`, `/x/tiny`) 자동 리다이렉트

## 빠른 시작

### Docker Compose

```bash
docker compose up -d --build
```

http://localhost:8080 접속 → `admin@example.com` / `change-me-now` (환경 변수로 변경)

### 로컬 개발

Node.js 22 이상과 PostgreSQL 16 이상이 필요합니다.

```bash
npm install
```

```bash
cp .env.example .env   # DATABASE_URL 등 수정
```

```bash
npm run dev:server      # http://localhost:8080 (마이그레이션 자동 적용)
```

```bash
npm run dev:web         # http://localhost:5173 (API 프록시)
```

### 테스트

```bash
TEST_DATABASE_URL=postgres://ic:ic@localhost:5432/inner_confluence_test npm test
```

단위 테스트 + 실제 PostgreSQL을 사용하는 통합 테스트 + 가짜 Confluence 서버를 상대로 한 이관 E2E 테스트가 포함됩니다.

## Confluence 이관

```bash
export CONFLUENCE_BASE_URL=https://acme.atlassian.net/wiki CONFLUENCE_USER=bot@acme.com CONFLUENCE_TOKEN=...
export IC_BASE_URL=https://wiki.acme.internal IC_TOKEN=ic_...
npm run migrate:confluence -- assess
npm run migrate:confluence -- migrate --spaces DEV,OPS
npm run migrate:confluence -- verify --spaces DEV,OPS
```

전체 전략과 절차는 [docs/migration/README.md](docs/migration/README.md)를 참고하세요.

## 문서

- [아키텍처](docs/architecture.md)
- [플러그인 개발 가이드](docs/plugin-development.md)
- [운영 가이드](docs/operations.md)
- [이관 계획](docs/migration/README.md) · [실행 런북](docs/migration/runbook.md) · [매크로 매핑](docs/migration/macro-mapping.md) · [체크리스트](docs/migration/checklist.md)
- [프로젝트 관리](docs/project/README.md) · [로드맵](docs/project/roadmap.md) · [WBS](docs/project/wbs.md) · [리스크](docs/project/risks.md)
- [아키텍처 결정 기록(ADR)](docs/adr/)
