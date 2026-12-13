# Confluence → Inner Confluence 이관 계획

> 작성일: 2026-12-13 · 상태: 초안(검토 필요) · 담당: 이관 TF

## 1. 배경과 목표

- **배경**: Confluence 라이선스 비용 부담. 또한 Atlassian은 Data Center 제품의 **신규 판매를 2026-03-30에 종료**했고, **기존 고객 판매는 2028-03-30 종료, 2029-03-28 EOL(읽기 전용 전환)** 을 발표했다. Data Center를 쓰고 있다면 어차피 Cloud 전환 또는 대체가 필요하다. ([Atlassian Data Center EOL](https://www.atlassian.com/licensing/data-center-end-of-life))
- **목표**
  1. 모든 공간·페이지·**전체 버전 이력**·첨부·댓글·레이블·권한/제한을 손실 없이 이관
  2. 기존 링크(문서·메신저·코드에 박힌 Confluence URL)가 계속 동작
  3. 업무 중단(쓰기 동결) 시간 **반나절 이하**
  4. Confluence 라이선스 갱신일 전에 해지

## 2. 이관 방식 결정

| 방식 | 장점 | 단점 | 채택 |
|---|---|---|---|
| **REST API (v1)** 직접 추출 | 버전 이력·작성자·제한까지 정밀 추출, 증분(delta) 이관 가능, 공간 단위 병렬 | 요청 수 많음(레이트 리밋), Cloud v1 일부 엔드포인트 폐기 일정 존재 | ✅ 기본 |
| **XML 공간 내보내기** | 오프라인 처리, API 리밋 무관 | 공간당 수동 내보내기, 대용량 시 메모리 부담, 증분 불가 | ✅ 보조 (API 불가 공간, 아카이브 공간) |
| HTML/PDF 내보내기 | 간단 | 이력·매크로·링크 손실 | ❌ |
| 상용 이관 도구 | 지원 | 비용, 사내 포맷 미지원 | ❌ |

`tools/migrator`는 두 방식을 같은 인터페이스(`SourceAdapter`)로 지원하므로 공간별로 섞어 쓸 수 있다.

### 확인된 외부 제약 (2026-12 기준)

- **Cloud REST v1 폐기**: Atlassian은 RFC-19 이후 v2가 있는 v1 엔드포인트를 단계적으로 폐기 중이다. 일정이 여러 번 연기되었고 일부 v1(검색 등)은 유지된다. ([RFC-19](https://community.developer.atlassian.com/t/rfc-19-deprecation-of-confluence-cloud-rest-api-v1-endpoints/71752), [일정 업데이트](https://community.developer.atlassian.com/t/update-to-confluence-v1-api-deprecation-timeline/79687/1))
  → **대응**: 착수 즉시 `assess`로 우리 사이트에서 사용 엔드포인트 동작 확인. 실패 시 XML 경로로 전환하고 v2 어댑터(백로그 MIG-09)를 우선 구현한다.
- **Cloud 레이트 리밋**: 2026-03-02부터 앱(Forge/Connect/OAuth)에 포인트 기반 리밋이 시행됐지만 **API 토큰 트래픽은 대상이 아니며 기존 버스트 리밋**을 따른다. ([Atlassian 블로그](https://www.atlassian.com/blog/platform/evolving-api-rate-limits), [Rate limiting](https://developer.atlassian.com/cloud/confluence/rate-limiting))
  → 이관 도구는 API 토큰을 쓰고, 429 시 `Retry-After` 준수 + 지수 백오프, 동시성 4(조정 가능)로 동작한다.
- **Data Center**: 관리자 레이트 리밋 설정을 이관 계정에 한해 완화 요청. PAT(`CONFLUENCE_PAT`) 사용.

## 3. 이관 대상과 매핑

| Confluence | Inner Confluence | 비고 |
|---|---|---|
| Space (key, 이름, 설명, 홈) | `spaces` | 키 동일 유지 → URL 호환 |
| Space 권한 | `space_permissions` (viewer/commenter/editor/admin) | 기본은 `--private` 또는 전사 편집. 상세 매핑은 웨이브별 수동 검토 |
| Page + 계층 + 순서 | `pages` | 원본 ID는 `legacy_map`에 보존 |
| Page 버전 이력 | `page_versions` | **작성자·시각·버전 메시지 보존** |
| Storage format 본문 | IC storage format | [매크로 매핑](macro-mapping.md) |
| 페이지 링크 (`ri:page`, 절대 URL) | `data-ic-page` (ID 링크) | finalize 단계에서 일괄 재작성 |
| 첨부 + 버전 | `attachments`/`attachment_versions` | SHA-256 중복 제거 |
| 댓글 (스레드, 인라인 선택 텍스트, 해결 상태) | `comments` | 인라인 위치는 선택 텍스트만 보존 |
| 레이블 | `labels` | 소문자·하이픈 정규화 |
| 페이지 보기/편집 제한 (사용자·그룹) | `page_restrictions` | 그룹은 이름 기준 생성 |
| 사용자 | `users` | 이메일 기준 병합. Cloud는 이메일 비공개가 많아 **사용자 CSV 매핑** 필요 |
| 블로그 게시물 | – | 1차 범위 제외 (백로그 MIG-07) |
| 보관(archived) 페이지 | – | `status=current`만 이관. 필요 시 XML로 별도 보관 |
| Marketplace 앱 데이터 | – | 앱별 검토 (draw.io 등 [매크로 매핑](macro-mapping.md)) |

## 4. 단계별 계획 (웨이브 방식)

```mermaid
gantt
  dateFormat YYYY-MM-DD
  title 이관 일정 (예시: 2027-01-04 착수)
  section 준비
  사전 분석(assess)·인벤토리       :p0, 2027-01-04, 10d
  플랫폼 보강(M1)                  :p1, 2027-01-04, 30d
  section 파일럿
  파일럿 2~3개 공간 이관·검증      :p2, after p0, 15d
  파일럿 사용자 피드백 반영         :p3, after p2, 10d
  section 본 이관
  웨이브 1 (개발/기술)             :w1, after p3, 10d
  웨이브 2 (사업/지원)             :w2, after w1, 10d
  웨이브 3 (나머지·아카이브)        :w3, after w2, 10d
  section 전환
  컷오버(쓰기 동결·최종 델타·DNS)   :crit, c1, after w3, 2d
  안정화·하이퍼케어                 :c2, after c1, 14d
  Confluence 읽기 전용 보관 후 해지  :c3, after c2, 30d
```

| 단계 | 목표 | 완료 기준(Exit) |
|---|---|---|
| **P0 사전 분석** | 규모·매크로·사용자 파악 | `assess` 결과(공간별 페이지/버전/첨부/매크로) 확보, 미지원 매크로 대응 결정 |
| **P1 파일럿** | 방법 검증 | 파일럿 공간 `verify` 불일치 0, 실패 0, 사용자 만족도 조사 |
| **P2 웨이브 이관** | 팀 단위 순차 이관 | 웨이브별 이관 리포트 승인, 공간 담당자 확인 서명 |
| **P3 컷오버** | 전사 전환 | 최종 델타 완료, DNS 전환, 구 URL 리다이렉트 확인 |
| **P4 해지** | 비용 절감 실현 | XML 전체 백업 보관, 라이선스 해지 |

### 병행 운영 + 증분 이관 (다운타임 최소화)

1. 웨이브 기간에는 Confluence를 **계속 사용**한다. 이관 도구는 체크포인트(`.migrator-state/`)를 남긴다.
2. 매일 밤 `migrate`를 재실행하면 **변경된 페이지만**(버전 번호 비교) 새 버전으로 추가되고, 새 첨부/댓글만 반영된다.
3. 웨이브가 끝난 공간은 Confluence에서 **읽기 전용**으로 바꾸고 상단 배너로 새 위키 안내.
4. 컷오버 당일: 전체 쓰기 동결 → 최종 델타(보통 수십 분) → `verify` → DNS/리버스 프록시 전환.

## 5. 링크 호환

- 새 위키를 **기존 도메인**(예: `wiki.acme.com`)으로 서비스하면 아래 URL이 자동 301 리다이렉트된다.
  - `/wiki/spaces/{KEY}/pages/{id}/...`, `/spaces/{KEY}/pages/{id}`
  - `/pages/viewpage.action?pageId={id}`, `?spaceKey=&title=`
  - `/display/{KEY}/{제목}`, `/display/{KEY}`
  - `/x/{tinyId}` (짧은 링크)
- Cloud(`acme.atlassian.net`)는 도메인을 가져올 수 없으므로, 사내 메신저/문서의 링크는 **검색-치환 스크립트** + 새 위키의 리다이렉트 경로(`https://wiki.acme.com/wiki/spaces/...`)로 바꾼다. 본문 안의 절대 URL은 이관 시 `--legacy-hosts`로 자동 내부 링크화된다.

## 6. 품질 검증

| 검증 | 방법 | 기준 |
|---|---|---|
| 건수 | 이관 리포트 vs `assess` | 페이지·첨부·댓글 100% (실패는 재시도) |
| 내용 | `verify` (원본 최신 본문 텍스트 == 대상 텍스트) | 불일치 0 |
| 링크 | finalize `unresolvedLinks` | 공간 외부 참조만 남음, 공간 내부 0 |
| 권한 | 제한 페이지 샘플 20개를 일반 계정으로 접근 | 모두 404 |
| 이력 | 샘플 페이지 버전 수/작성자 비교 | 100% |
| 사용자 체감 | 공간 담당자 확인 + 설문 | 승인 |

## 7. 위험과 롤백

주요 위험은 [리스크 관리](../project/risks.md) 참고. 롤백 원칙:

- 컷오버 전까지 Confluence가 원본이다. 문제가 생기면 해당 공간 이관을 중단하고 Confluence 사용을 계속한다(새 위키 쪽 공간 삭제 후 재이관 가능 — 멱등).
- 컷오버 후 2주(하이퍼케어) 동안 Confluence를 읽기 전용으로 유지. 치명적 문제 시 DNS 원복(새 위키에서 작성된 내용은 별도 내보내기).
- 해지 전 **전체 XML 백업**을 장기 보관 스토리지에 보관.

## 8. 커뮤니케이션

| 시점 | 대상 | 내용 |
|---|---|---|
| D-60 | 전사 | 전환 배경·일정 공지, 파일럿 참여 모집 |
| D-30 | 공간 관리자 | 웨이브 일정, 미지원 매크로 목록, 정리 요청(불필요 공간 아카이브) |
| 웨이브 시작/종료 | 해당 팀 | 읽기 전용 전환 안내, 새 위키 사용 가이드 |
| D-7, D-1 | 전사 | 컷오버 쓰기 동결 시간 공지 |
| D+0 | 전사 | 전환 완료, 문의 채널, FAQ |

관련 문서: [실행 런북](runbook.md) · [매크로 매핑](macro-mapping.md) · [체크리스트](checklist.md)
