import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configFilePath, resolveDataDir } from '../apps/server/src/security/runtimePaths';

/** The user launcher and its restore command must always select the same library. */
export function applyUserDataDefaults(env = process.env): void {
  if (['SP_DATA_DIR', 'SP_CONFIG_PATH', 'SP_SECRETS_DIR'].some(key => env[key] !== undefined)) return;
  const data = resolveDataDir(env);
  const config = join(dirname(data), 'study_paper-config', 'config.json');
  if (existsSync(configFilePath(env)) && !existsSync(config))
    throw new Error('Move your previous config.json into study_paper-config beside your data directory, then restart.');
  env.SP_DATA_DIR = data;
  env.SP_CONFIG_PATH = config;
  env.SP_SECRETS_DIR = join(dirname(data), 'study_paper-secrets');
}
