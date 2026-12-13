# 플러그인 개발 가이드

플러그인은 `@ic/plugin-sdk`의 `definePlugin`으로 정의하는 ES 모듈이다. 세 가지 확장점을 제공한다.

| 확장점 | 용도 | 예 |
|---|---|---|
| `macros` | 본문의 `<ic-macro data-name="...">`를 HTML로 렌더링 | 목차, 하위 페이지, Jira 이슈 |
| `on` | 도메인 이벤트 처리 | 알림, 웹훅, 검색 색인 동기화 |
| `routes` | `/api/plugins/{id}/...` REST 엔드포인트 | 웹훅 구독 관리, 외부 연동 콜백 |

## 예제

```ts
import { definePlugin, defineMacro } from '@ic/plugin-sdk';

export default definePlugin({
  id: 'oncall',
  name: '당직자 표시',
  version: '1.0.0',
  macros: [
    defineMacro({
      name: 'oncall',
      title: '오늘의 당직자',
      category: 'integration',
      bodyType: 'none',
      params: [{ name: 'team', type: 'string', required: true }],
      async render({ params, services, escape }) {
        const base = String(services.config('oncall').apiUrl);
        const res = await fetch(`${base}/oncall?team=${encodeURIComponent(params.team)}`);
        const { name } = await res.json();
        return `<span class="oncall">📟 ${escape(name)}</span>`;
      },
    }),
  ],
  on: {
    'page.updated': async (e, rt) => {
      rt.logger.info('페이지 수정', { id: e.page.id, version: e.page.version });
    },
  },
  routes: [
    { method: 'GET', path: '/status', access: 'admin', handler: async (_req, rt) => ({ ok: true, config: rt.config }) },
  ],
});
```

## 매크로 규칙

- `bodyType`: `none`(본문 없음), `rich`(HTML 본문 — 이미 렌더링된 `body` 전달), `plain`(텍스트 — `bodyText` 전달).
- 사용자 입력은 반드시 `escape()` 하라. 단, 출력은 플랫폼이 한 번 더 정제하므로 `<script>`, 이벤트 핸들러 등은 어차피 제거된다.
- 다른 페이지/첨부 조회는 `services`만 사용하라. 현재 사용자 권한으로 자동 필터링된다.
- `aliases`에 Confluence 매크로 이름을 넣으면 이관된 본문이 자동으로 이 매크로로 렌더링된다.
- 예외를 던지면 해당 위치에 오류 박스가 표시되고 페이지 나머지는 정상 렌더링된다.

## 이벤트

`page.created`, `page.updated`, `page.moved`, `page.trashed`, `page.restored`, `page.purged`, `comment.created`, `attachment.created`, `space.created`

- 이벤트 핸들러는 요청 처리 흐름 안에서 `await` 되므로 오래 걸리는 작업은 `void promise`로 비동기 처리하라(웹훅 플러그인 참고).
- 이관(import) 중에는 이벤트가 발생하지 않는다(대량 알림 방지).

## 런타임(`rt`)

- `rt.config`: 환경 변수 `IC_PLUGIN_CONFIG`(JSON) + 관리자 화면 설정 병합 결과
- `rt.kv`: 플러그인 전용 key-value 저장소 (`plugin_kv`)
- `rt.notify(userId, {title, body, link})`: 사용자 알림
- `rt.watchersOf(pageId)`: 페이지/공간 감시자
- `rt.logger`

## 배포

- 사내 공용 플러그인: 이 저장소 `plugins/<id>`에 추가하고 `apps/server/src/plugins/host.ts`의 `BUILTIN_PLUGINS`에 등록.
- 외부 플러그인: npm 패키지/파일 경로를 `IC_PLUGINS=@acme/ic-plugin-x,/opt/plugins/y.js`로 지정하면 기동 시 동적 import 된다.
- 관리자 화면(시스템 관리 → 플러그인)에서 재기동 없이 활성/비활성 및 설정 변경 가능.

## 테스트

`apps/server/test/features.test.ts`의 `customPlugin` 예제처럼 `buildApp({ plugins: [myPlugin] })`로 통합 테스트를 작성한다.
