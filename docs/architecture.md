# 아키텍처

## 1. 구성

```mermaid
flowchart LR
  subgraph Client
    W[웹 SPA<br/>React + TipTap]
    M[이관 CLI<br/>tools/migrator]
    X[외부 연동<br/>CI·봇·스크립트]
  end
  subgraph Server[apps/server · Fastify]
    A[인증<br/>세션·API 토큰·SSO 헤더]
    R[REST API]
    S[서비스 계층<br/>pages·render·search]
    P[플러그인 호스트<br/>매크로·이벤트·라우트]
  end
  DB[(PostgreSQL<br/>pg_trgm)]
  B[(첨부 저장소<br/>Local / S3)]
  C[(Confluence<br/>Cloud / DC)]
  W --> A --> R --> S
  X --> A
  M -- import API --> A
  M -- REST v1 / XML --> C
  S --> DB
  S --> B
  S <--> P
  P -- webhook --> X
```

- **단일 배포 단위**: 서버가 API와 빌드된 웹 정적 파일을 함께 제공한다. 상태는 PostgreSQL과 첨부 저장소에만 있으므로 서버는 수평 확장할 수 있다.
- **모노레포**: npm workspaces. `packages/*`는 서버·웹·이관 도구가 공유한다(특히 저장 포맷).

## 2. 데이터 모델

| 테이블 | 역할 |
|---|---|
| `users`, `groups`, `group_members` | 사용자 디렉터리 |
| `sessions`, `api_tokens` | 인증 (토큰은 SHA-256 해시로만 저장) |
| `spaces`, `space_permissions` | 공간과 역할 기반 권한 |
| `pages` | 페이지 현재 상태 (최신 본문 캐시, 검색용 텍스트, 계층, 정렬) |
| `page_versions` | **불변 버전 이력** (제목·본문·작성자·시각·설명·복원 출처) |
| `page_drafts` | 사용자별 자동 저장 초안 |
| `page_restrictions` | 페이지 보기/편집 제한 |
| `page_links` | 페이지 간 링크 (역링크, 링크 무결성) |
| `labels`, `comments`, `watches`, `favorites`, `notifications`, `templates` | 협업 기능 |
| `attachments`, `attachment_versions` | 첨부 메타데이터와 버전 (바이너리는 저장소에 SHA-256 키로) |
| `audit_log` | 감사 로그 |
| `plugin_settings`, `plugin_kv` | 플러그인 활성화/설정/저장소 |
| `legacy_map` | 원본 시스템 ID ↔ 신규 ID (이관 멱등성, 링크 재작성, 구 URL 리다이렉트) |

## 3. 형상관리(버전) 설계

- 페이지 저장 = `page_versions`에 새 행 INSERT + `pages` 캐시 UPDATE를 **한 트랜잭션**에서 수행. 버전은 절대 수정/삭제하지 않는다(영구 삭제 제외).
- **복원**은 과거 내용으로 새 버전을 만든다(`restored_from` 기록). 이력은 선형으로 유지된다.
- **동시 편집**: 클라이언트는 편집 시작 버전(`baseVersion`)을 보낸다.
  - 같으면 그대로 저장.
  - 다르면 `base`·`내 변경`·`현재`로 **블록 단위 3-way 병합**(`mergeStorage`). 서로 다른 블록이면 자동 병합 후 저장(`merged: true`), 같은 블록을 고쳤으면 `409`와 최신 본문을 돌려준다.
  - 행 잠금(`select ... for update`)으로 버전 번호 경쟁을 막는다.
- **비교(diff)**: 블록 요소를 한 줄로 정규화한 소스 줄 diff + 텍스트 단어 diff를 함께 제공한다.
- 변경 없는 저장은 버전을 만들지 않는다(편집기 정규화로 인한 무의미한 버전 방지 — 클라이언트도 dirty 추적).
- 첨부도 같은 이름 업로드 시 버전이 증가하며 과거 버전을 내려받을 수 있다.

## 4. 저장 포맷 (IC Storage Format)

제한된 HTML 하위 집합 + 확장 요소. Confluence storage format(XHTML + `ac:`/`ri:`)을 손실 없이 옮길 수 있도록 설계했다.

| 개념 | 표현 |
|---|---|
| 매크로 | `<ic-macro data-name="info" data-params='{"title":"참고"}'>본문</ic-macro>` |
| 페이지 링크 | `<a data-ic-page="{uuid}">` (이관 중: `data-ic-space`+`data-ic-title`, `data-ic-legacy-page`) |
| 첨부 | `<img data-ic-attachment="a.png">`, `<a data-ic-attachment="spec.pdf">` |
| 멘션 | `<span data-ic-user="{uuid}"></span>` |
| 작업 목록 | `<ul data-ic-tasklist><li data-ic-task="complete">` |

- 링크는 **ID 기반**이므로 페이지 제목 변경/이동에도 깨지지 않는다.
- 렌더링: 제목 앵커 부여 → 링크/첨부/멘션 해석(권한 고려) → 매크로(안쪽부터) → 최종 sanitize.
- 저장 시(`sanitizeStorage`)와 렌더 후(`sanitizeRendered`) 두 번 정제하여 매크로 플러그인이 만든 HTML도 XSS 안전하다.

## 5. 권한 모델

Confluence와 같은 의미를 갖도록 설계했다.

1. **시스템 관리자**: 모든 공간/페이지 접근.
2. **공간 역할**: viewer(1) < commenter(2) < editor(3) < admin(4). 주체: 사용자, 그룹, 로그인 사용자 전체(`all_users`), 익명(`anonymous`). 여러 항목 중 **최댓값**.
3. **페이지 보기 제한**: 자신과 **모든 상위 페이지**의 보기 제한을 각각 만족해야 한다(상속).
4. **페이지 편집 제한**: 해당 페이지에만 적용.

DB 함수 `ic_space_rank`, `ic_page_visible`, `ic_page_editable`로 구현되어 목록·검색·매크로(하위 페이지, 포함 등) 모든 경로에서 동일하게 필터링된다. 접근 불가 페이지는 403이 아니라 404로 응답해 존재 여부를 숨긴다.

## 6. 플러그인 시스템

[플러그인 개발 가이드](plugin-development.md) 참고. 핵심 원칙:

- 플러그인 오류는 격리된다(매크로 오류 → 해당 매크로 자리만 오류 표시, 이벤트 오류 → 로그만).
- 매크로는 플랫폼이 제공하는 **권한 필터링된** 서비스(`RenderServices`)로만 다른 데이터에 접근한다.
- 이관 호환: 매크로 `aliases`로 Confluence 매크로 이름을 매핑한다.

## 7. 검색

- `pages.body_text`(본문 텍스트)와 `title`에 `pg_trgm` GIN 인덱스. 한국어 형태소 분석기 없이도 부분 일치가 동작한다.
- 점수: 제목 완전 일치 > 제목 유사도 > 제목 포함 > 본문 포함.
- 규모가 커지면(수십만 페이지 이상, 고급 질의 필요) OpenSearch + nori 분석기로 전환한다 ([ADR-0004](adr/0004-search.md)).

## 8. 보안

- 비밀번호: scrypt. 세션/API 토큰: 난수 토큰의 SHA-256 해시만 저장.
- 쿠키 인증 요청의 상태 변경에는 `X-Requested-With` 헤더 필요(CSRF). 세션 쿠키 `HttpOnly`, `SameSite=Lax`, HTTPS 시 `Secure`.
- 첨부 다운로드: `X-Content-Type-Options: nosniff`, 이미지/PDF 외에는 `attachment`로 내려 HTML 업로드를 통한 XSS 차단.
- 모든 변경 작업은 `audit_log`에 기록.
