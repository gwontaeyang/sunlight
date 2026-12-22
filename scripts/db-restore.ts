import { resolve } from 'node:path';
import { credentialDirectory } from '../apps/server/src/byok/credentials';
import { restoreBackup } from '../apps/server/src/db/restore';
import { dataPaths } from '../apps/server/src/paths';
import { assertStartupPaths } from '../apps/server/src/security/startupPaths';
import { resolveDataDir } from '../apps/server/src/security/runtimePaths';
import { applyUserDataDefaults } from './user-data-paths';

const args = process.argv.slice(2);
const userData = args[0] === '--user-data';
const backup = args[userData ? 1 : 0];
if (args.length !== (userData ? 2 : 1) || !backup || backup.startsWith('--')) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  console.error(`usage: ${npm} run db:restore -- [--user-data] <backup file>`);
  process.exit(2);
}
try {
  if (userData) applyUserDataDefaults();
  assertStartupPaths(process.env, userData);
  if (userData) credentialDirectory(process.env, true);
  const paths = dataPaths(resolveDataDir());
  const r = await restoreBackup(paths, resolve(backup));
  console.log(`restored ${backup} -> ${paths.dbFile}\nprevious DB and papers moved to ${r.movedTo}`);
} catch (e) {
  console.error(`db:restore failed: ${(e as Error).message}`);
  process.exit(1);
}
