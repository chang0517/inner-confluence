import type { PluginLogger } from '@ic/plugin-sdk';
import type { Config } from './config';
import type { Db } from './db';
import type { PluginHost } from './plugins/host';
import type { BlobStorage } from './storage/blob';

export interface AppCtx {
  db: Db;
  cfg: Config;
  plugins: PluginHost;
  blobs: BlobStorage;
  log: PluginLogger;
}
