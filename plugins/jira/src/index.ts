import { defineMacro, definePlugin } from '@ic/plugin-sdk';

/**
 * Jira 이슈 매크로. Confluence 의 "jira" 매크로(ac:name="jira")를 대체한다.
 * config: { baseUrl: "https://jira.example.com" }
 * 서버측에서 Jira API를 호출하지 않고 링크/라벨만 렌더링한다(자격 증명 불필요).
 * JQL 표 형태는 링크로 대체한다.
 */
export default definePlugin({
  id: 'jira',
  name: 'Jira 연동',
  version: '0.1.0',
  macros: [
    defineMacro({
      name: 'jira',
      aliases: ['jiraissues'],
      title: 'Jira 이슈',
      category: 'integration',
      bodyType: 'none',
      params: [
        { name: 'key', type: 'string', label: '이슈 키' },
        { name: 'jqlQuery', type: 'string', label: 'JQL' },
        { name: 'server', type: 'string' },
      ],
      render: ({ params, services, escape }) => {
        const base = String(services.config('jira').baseUrl ?? '').replace(/\/$/, '');
        if (params.key) {
          const href = base ? `${base}/browse/${encodeURIComponent(params.key)}` : '#';
          return `<a class="ic-jira-issue" href="${escape(href)}">${escape(params.key)}</a>`;
        }
        if (params.jqlQuery) {
          const href = base ? `${base}/issues/?jql=${encodeURIComponent(params.jqlQuery)}` : '#';
          return `<div class="ic-jira-query"><a href="${escape(href)}">Jira 검색: ${escape(params.jqlQuery)}</a></div>`;
        }
        return '<span class="ic-macro-error">Jira 이슈 키 또는 JQL이 필요합니다.</span>';
      },
    }),
  ],
});
