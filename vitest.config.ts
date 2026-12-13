import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'plugins/*/test/**/*.test.ts', 'apps/server/test/**/*.test.ts', 'tools/*/test/**/*.test.ts'],
    // 서버 통합 테스트는 같은 DB를 공유하므로 파일 단위 병렬 실행을 끈다.
    fileParallelism: false,
    testTimeout: 20000,
  },
});
