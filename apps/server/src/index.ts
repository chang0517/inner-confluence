import { buildApp } from './app';
import { loadConfig } from './config';

const cfg = loadConfig();
const { app } = await buildApp();
await app.listen({ port: cfg.port, host: cfg.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    app.log.info(`${sig} 수신, 종료합니다.`);
    app.close().then(() => process.exit(0));
  });
}
