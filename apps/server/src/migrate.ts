import { loadConfig } from './config';
import { Db, migrate } from './db';

const cfg = loadConfig();
const db = new Db(cfg.databaseUrl);
migrate(db, (m) => console.log(m))
  .then((done) => console.log(done.length ? `${done.length}개 마이그레이션 적용 완료` : '적용할 마이그레이션이 없습니다.'))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.close());
