# ADR-0002 본문 저장 포맷: 제한된 HTML + ic-macro

- 상태: 승인 · 날짜: 2026-12-13

## 결정
본문을 허용 목록 기반 HTML + `<ic-macro>` 및 `data-ic-*` 속성으로 저장한다 (ProseMirror JSON이나 Markdown이 아님).

## 근거
- Confluence storage format(XHTML)과 구조가 같아 **손실 없는 1:1 변환**이 가능하다(매크로 파라미터·본문, 링크, 첨부, 작업 목록).
- 편집기 교체(TipTap → 다른 편집기)와 독립적이다.
- 블록 단위 줄 정규화로 사람이 읽을 수 있는 diff와 3-way 병합이 가능하다.
- 미지원 매크로도 원형 그대로 보존 → 나중에 플러그인만 추가하면 렌더링된다.

## 결과
- 저장 시/렌더 후 2중 sanitize 필수.
- 편집기는 저장 포맷 ↔ 편집기 HTML 변환 계층(`apps/web/src/editor/convert.ts`)을 둔다. 손실 우려 시 소스 편집 모드 제공.
