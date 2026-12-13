# 운영 가이드

## 권장 구성

| 규모 | 구성 |
|---|---|
| ~500명 | 앱 1대(2 vCPU/4GB) + PostgreSQL 1대 + 로컬 디스크 첨부(백업 필수) |
| ~3,000명 | 앱 2~3대(로드밸런서) + PostgreSQL Primary/Replica + S3 호환 오브젝트 스토리지 |
| 그 이상 | 위 + OpenSearch(검색 분리), 읽기 복제본 활용, CDN(첨부) |

앱은 무상태(stateless)라 수평 확장 가능하다. 세션은 DB에 저장된다.

## 환경 변수

| 변수 | 설명 | 기본값 |
|---|---|---|
| `DATABASE_URL` | PostgreSQL 연결 문자열 | `postgres://ic:ic@localhost:5432/inner_confluence` |
| `PORT`, `HOST` | 리슨 주소 | `8080`, `0.0.0.0` |
| `PUBLIC_BASE_URL` | 외부 접속 URL (알림 링크, Secure 쿠키 판단) | `http://localhost:8080` |
| `SESSION_SECRET` | 쿠키 서명 키 (**운영 필수 변경**) | 개발용 값 |
| `SESSION_TTL_HOURS` | 세션 유효 시간 | `168` |
| `STORAGE_DRIVER` | `local` 또는 `s3` | `local` |
| `STORAGE_LOCAL_DIR` | 로컬 첨부 경로 | `./storage` |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` | S3 호환 저장소 (`@aws-sdk/client-s3` 설치 필요) | |
| `BOOTSTRAP_ADMIN_EMAIL/PASSWORD` | 관리자가 없을 때 최초 관리자 생성 | |
| `TRUSTED_AUTH_HEADER` | SSO 리버스 프록시가 넣는 이메일 헤더 (예: `x-auth-request-email`) | |
| `ALLOW_SIGNUP` | 자체 가입 허용 | `false` |
| `MAX_UPLOAD_MB` | 첨부 최대 크기 | `200` |
| `IC_PLUGINS` | 추가 플러그인 모듈 (쉼표 구분) | |
| `IC_PLUGIN_CONFIG` | 플러그인 설정 JSON (예: `{"jira":{"baseUrl":"https://jira.acme.com"}}`) | |
| `DB_POOL_SIZE` | DB 커넥션 풀 크기 | `20` |

## SSO

현재는 **리버스 프록시 방식**을 지원한다. oauth2-proxy, Keycloak Gatekeeper, 사내 SSO 게이트웨이 등이 인증 후 이메일 헤더를 전달하면 해당 사용자로 로그인(없으면 자동 생성)된다.

> ⚠️ `TRUSTED_AUTH_HEADER`를 쓰면 앱 포트는 반드시 프록시에서만 접근 가능해야 한다(헤더 위조 방지).

네이티브 OIDC/SAML, SCIM/LDAP 동기화는 [로드맵](project/roadmap.md) M2 항목이다.

## 백업/복구

- **DB**: `pg_dump -Fc` 일 1회 + WAL 아카이빙(PITR). 복구 리허설 분기 1회.
- **첨부**: 로컬이면 `STORAGE_LOCAL_DIR` 스냅샷/rsync, S3면 버킷 버전 관리 + 교차 리전 복제.
- 첨부는 내용 주소 저장이므로 DB 백업 시점 이후의 파일만 증분 백업하면 된다(파일은 덮어쓰지 않음).

## 업그레이드

1. 새 이미지 배포 → 기동 시 `migrations/*.sql` 자동 적용(advisory lock으로 다중 인스턴스 안전).
2. 스키마 변경은 항상 **하위 호환(expand → migrate → contract)** 으로 작성해 무중단 롤링 배포를 유지한다.

## 모니터링

- `GET /api/health` (DB 연결 포함) — 로드밸런서 헬스체크
- 로그: JSON(pino) → 사내 로그 수집기
- 주요 지표: 응답 시간 p95, 5xx 비율, DB 커넥션, 첨부 저장소 용량, 검색 응답 시간

## 데이터 보존

- 휴지통 페이지는 공간 관리자가 영구 삭제하기 전까지 보존된다. 정책(예: 90일 후 자동 영구 삭제)은 스케줄러 작업으로 추가 예정.
- `audit_log`는 최소 1년 보존 권장(파티셔닝 고려).
