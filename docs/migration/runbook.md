# 이관 실행 런북

## 0. 준비물

| 항목 | 내용 |
|---|---|
| Confluence 계정 | 모든 대상 공간을 **보기 가능한** 전용 서비스 계정 (제한 페이지 포함 → 사이트 관리자 권장) |
| Confluence 자격 증명 | Cloud: 이메일 + API 토큰 / DC: Personal Access Token |
| 대상 계정 | 새 위키 **시스템 관리자** 계정의 API 토큰 (`/api/auth/tokens` 또는 화면) |
| 실행 서버 | 원본·대상 모두 접근 가능한 서버. 첨부를 메모리로 다루므로 RAM 4GB+ |
| 사용자 매핑 | `users.csv`: `원본ID,email` (Cloud는 admin.atlassian.com 사용자 내보내기로 accountId↔이메일 확보) |

```bash
export CONFLUENCE_BASE_URL=https://acme.atlassian.net/wiki
export CONFLUENCE_USER=migration-bot@acme.com
export CONFLUENCE_TOKEN=***            # DC 라면 CONFLUENCE_PAT=***
export IC_BASE_URL=https://wiki-new.acme.internal
export IC_TOKEN=ic_***
```

## 1. 사전 분석

```bash
npm run migrate:confluence -- assess --state-dir ./mig
```

- `mig/assessment.json`: 공간별 페이지 수, 누적 버전 수, 첨부 수/용량, 작성자 수, **매크로 사용 현황**, 변환 불가 요소.
- 산출물로 웨이브 편성과 [매크로 매핑](macro-mapping.md) 우선순위를 정한다.
- 소요 시간 추정: (누적 버전 수 + 첨부 수 + 페이지 수 × 4) ÷ (초당 요청 ≈ 동시성 × 3)

## 2. 파일럿/웨이브 이관

```bash
npm run migrate:confluence -- migrate --spaces DEV,OPS \
  --state-dir ./mig --user-map users.csv \
  --legacy-hosts acme.atlassian.net,wiki.acme.com --concurrency 4
```

- 공간 → 페이지(부모 우선) → 버전 → 첨부 → 댓글 → **finalize**(계층 보정·링크 재작성) 순으로 진행.
- 중단돼도 같은 명령을 다시 실행하면 이어서 진행한다(체크포인트 + 서버 측 `legacy_map` 멱등성).
- 결과: `mig/{KEY}.report.md` / `.report.json` (건수, 매크로, 실패, 미해결 링크)
- 종료 코드 2 = 일부 실패. 리포트 확인 후 재실행하면 실패 항목만 재시도된다.

옵션 요약: `--no-history`(최신 버전만, 빠름), `--attachment-history`, `--no-comments`, `--no-restrictions`, `--private`, `--force`

### XML 내보내기 경로

```bash
unzip Confluence-space-export-OPS.xml.zip -d ./export-ops
npm run migrate:confluence -- migrate --xml ./export-ops --spaces OPS --state-dir ./mig
```

## 3. 검증

```bash
npm run migrate:confluence -- verify --spaces DEV,OPS --state-dir ./mig
```

- `mig/{KEY}.verify.json`의 `mismatches`가 비어 있어야 한다. 종료 코드 3 = 불일치 존재.
- 수동 확인: 홈 페이지, 매크로 많은 페이지 5개, 제한 페이지 3개, 첨부 많은 페이지 3개, 구 URL 3개.

## 4. 증분(델타) 동기화

웨이브 이후 컷오버까지 매일 실행 (cron 예시):

```bash
0 2 * * * cd /opt/ic && npm run migrate:confluence -- migrate --spaces DEV,OPS --state-dir ./mig --user-map users.csv >> mig/delta.log 2>&1
```

## 5. 컷오버

1. (D-1) 최종 델타 리허설, 소요 시간 측정
2. (D 09:00) Confluence 전 공간 쓰기 권한 회수(읽기 전용), 공지 배너
3. 최종 델타 실행 → 전 공간 `verify`
4. 리버스 프록시/DNS를 새 위키로 전환 (`wiki.acme.com` → 새 서버)
5. 구 URL 샘플 리다이렉트 확인, 검색 확인, 권한 샘플 확인
6. (D 13:00) 전환 완료 공지
7. 하이퍼케어 2주: 문의 채널 운영, 일일 이슈 리뷰

## 6. 해지

1. Confluence 전체 사이트 XML 백업 → 장기 보관 스토리지 (보존 기간은 법무/보안 정책)
2. 이관 체크포인트(`mig/`)와 리포트 보관 (원본 ID 추적용)
3. Marketplace 앱 구독 해지 → Confluence 라이선스 해지

## 장애 대응

| 증상 | 원인/조치 |
|---|---|
| `HTTP 429` 반복 | 동시성 낮춤(`--concurrency 2`, `CONFLUENCE_CONCURRENCY=2`), 야간 실행 |
| `Confluence API 404 ... /rest/api/content/...` | v1 엔드포인트 폐기 가능성 → XML 경로로 전환, MIG-09(v2 어댑터) 우선 처리 |
| `원본 페이지 X 가 아직 이관되지 않았습니다` (첨부/댓글) | 페이지 단계 실패 → 리포트 확인 후 재실행 |
| 제목 중복 | 대상에 같은 제목이 이미 있으면 `제목 (2)`로 들어간다. 리포트 확인 후 정리 |
| 멘션이 `@알 수 없는 사용자` | 사용자 매핑 누락 → `users.csv` 보완 후 `--force`로 해당 공간 재실행 |
| 미해결 링크 | 다른 공간 참조 → 그 공간 이관 후 다시 `migrate`(finalize 재실행) |
