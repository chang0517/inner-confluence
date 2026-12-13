# ADR-0001 기술 스택: TypeScript 모노레포 + Fastify + PostgreSQL + React

- 상태: 승인 · 날짜: 2026-12-13

## 결정
서버·웹·이관 도구·플러그인을 TypeScript 하나로 작성하고 npm workspaces 모노레포로 관리한다. 서버는 Fastify, DB는 PostgreSQL 16, 웹은 React + TipTap.

## 근거
- 저장 포맷 처리(정제·렌더·diff)를 서버/이관 도구/웹이 공유해야 한다 → 단일 언어가 유리.
- PostgreSQL: 트랜잭션 버전 관리, 재귀 CTE(계층·권한 상속), pg_trgm(한국어 부분 검색), 운영 경험 풍부.
- ORM 대신 SQL 직접 작성: 권한 함수·재귀 쿼리 등 복잡한 SQL이 많고 성능 튜닝이 쉽다.

## 결과
- 런타임은 Node 22. 서버는 esbuild로 번들해 배포 이미지에 소스가 필요 없다.
