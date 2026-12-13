# Confluence 매크로 매핑

이관 도구는 `ac:structured-macro`를 `<ic-macro data-name="...">`로 그대로 옮긴다(파라미터·본문 보존). 아래 표는 렌더링 지원 현황이다. **미지원 매크로도 데이터는 보존**되며 화면에는 "지원하지 않는 매크로" 상자와 본문이 표시된다 → 나중에 플러그인을 추가하면 재이관 없이 바로 렌더링된다.

| Confluence 매크로 | IC 매크로 | 상태 | 비고 |
|---|---|---|---|
| info / note / warning / tip | 동일 | ✅ | 제목 파라미터 지원 |
| panel | panel | ✅ | 배경색(hex) 지원 |
| code | code | ✅ | language, title, linenumbers, collapse |
| noformat | noformat | ✅ | |
| expand | expand | ✅ | |
| status | status | ✅ | 6색, subtle |
| toc | toc | ✅ | minLevel/maxLevel, flat |
| children | children | ✅ | depth, sort, excerpt |
| pagetree | pagetree | ⚠️ | 현재 페이지 기준 하위 트리로 단순화 |
| excerpt / excerpt-include | 동일 | ✅ | name, nopanel |
| include | include | ✅ | 깊이 3 제한, 권한 필터 |
| recently-updated | recently-updated | ✅ | spaces, max, labels |
| contentbylabel | contentbylabel | ⚠️ | labels/spaces 파라미터 지원, CQL 고급 조건 미지원 |
| attachments | attachments | ✅ | patterns |
| anchor | anchor | ✅ | |
| jira / jiraissues | jira | ⚠️ | 이슈 키 → 링크, JQL → 검색 링크 (표 렌더링은 M2) |
| section / column | layout-section / layout-cell | ✅ | |
| 페이지 레이아웃 (`ac:layout`) | layout-section/cell | ✅ | |
| 이모티콘 (`ac:emoticon`) | emoticon | ✅ | 유니코드 이모지 |
| 작업 목록 (`ac:task-list`) | `ul[data-ic-tasklist]` | ✅ | 완료 상태 보존 |
| Cloud ADF 패널 (`ac:adf-extension` panel) | info/note/warning/tip | ✅ | |
| 기타 ADF 노드 | fallback HTML | ⚠️ | 결정 목록 등은 fallback 내용으로 |
| details (페이지 속성) | panel | ⚠️ | 내용은 보존, **page properties report는 미지원 (M2)** |
| detailssummary (속성 보고서) | – | ❌ | M2: 레이블 기반 표 매크로로 구현 예정 |
| view-file / viewpdf | attachments | ⚠️ | 파일 링크 목록으로 표시 |
| drawio / gliffy | – | ❌ | **최우선 과제(MIG-05)**: 첨부된 PNG 미리보기 렌더링 플러그인 + 원본 파일 다운로드 |
| user macros (사용자 정의) | – | ❌ | assess 결과로 개별 검토, 필요한 것만 플러그인화 |
| chart, roadmap, team calendars | – | ❌ | 사용량 확인 후 결정 |

## 미지원 매크로 대응 절차

1. `assess` 결과의 `macros` 상위 항목 중 ❌/⚠️를 추린다.
2. 사용 페이지 수 기준으로 분류: 많음 → 플러그인 개발(백로그 등록), 적음 → 공간 담당자가 이관 후 수동 정리.
3. 플러그인은 `aliases`에 Confluence 이름을 넣어 이관 데이터와 자동 연결한다.
