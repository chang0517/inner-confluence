import { definePlugin, type PageRef, type PluginRuntime } from '@ic/plugin-sdk';

/**
 * 감시(watch) 중인 사용자에게 페이지 변경/댓글/첨부 알림을 보낸다.
 * 이메일 발송은 config.email 이 설정된 경우 SMTP 게이트웨이(HTTP)로 위임한다.
 */
async function fanOut(rt: PluginRuntime, page: PageRef, actorId: string | null, title: string, body?: string) {
  const watchers = await rt.watchersOf(page.id);
  const link = `${rt.publicBaseUrl}/spaces/${encodeURIComponent(page.spaceKey)}/pages/${page.id}`;
  await Promise.all(
    watchers.filter((u) => u !== actorId).map((u) => rt.notify(u, { title, body, link })),
  );
}

export default definePlugin({
  id: 'notifications',
  name: '감시자 알림',
  version: '0.1.0',
  description: '페이지/공간을 감시하는 사용자에게 변경 사항을 알립니다.',
  on: {
    'page.updated': (e, rt) => fanOut(rt, e.page, e.actorId, `"${e.page.title}" 페이지가 v${e.page.version}로 수정되었습니다.`, e.message),
    'comment.created': (e, rt) => fanOut(rt, e.page, e.actorId, `"${e.page.title}" 페이지에 새 댓글이 달렸습니다.`),
    'attachment.created': (e, rt) => fanOut(rt, e.page, e.actorId, `"${e.page.title}" 페이지에 ${e.fileName} 파일이 첨부되었습니다.`),
    'page.trashed': (e, rt) => fanOut(rt, e.page, e.actorId, `"${e.page.title}" 페이지가 휴지통으로 이동했습니다.`),
    'page.moved': (e, rt) => fanOut(rt, e.page, e.actorId, `"${e.page.title}" 페이지가 이동되었습니다.`),
  },
});
