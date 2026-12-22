import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSqlite } from '../../src/db/client';
import { migrateWithBackup } from '../../src/db/migrate';
import { dataPaths, ensureDataDirs } from '../../src/paths';
import { m1MigrationsFolder } from '../helpers/migrations';
import { REPO_ROOT, runCommand, runProbe, startServerProcess, stopProcess, waitFor } from '../helpers/proc';
import { freePort } from '../helpers/server';
import { tempDir } from '../helpers/tmp';

const launcher = join(REPO_ROOT, 'scripts', 'start-user.ts');
const restore = join(REPO_ROOT, 'scripts', 'db-restore.ts');
const windows = process.platform === 'win32';

function fakeUserHome() {
  const home = realpathSync(tempDir("Sunlight user's library "));
  const appData = join(home, 'AppData', 'Roaming');
  const env: NodeJS.ProcessEnv = {
    HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined, XDG_RUNTIME_DIR: undefined,
    SP_DATA_DIR: undefined, SP_CONFIG_PATH: undefined, SP_SECRETS_DIR: undefined,
    SP_ENV: 'prod', SP_LLM: 'mock', SP_NETWORK: 'off',
  };
  const paths = dataPaths(windows ? join(appData, 'Sunlight') : join(home, '.local', 'share', 'study_paper'));
  return { home, env, paths };
}

describe('user library migration recovery CLI', () => {
  it('restores the pre-migration row using the exact command printed by start:user', async () => {
    const { home, paths, env } = fakeUserHome();
    ensureDataDirs(paths);
    const old = openSqlite(paths.dbFile);
    try {
      await migrateWithBackup(old, { backupsDir: paths.backupsDir, migrationsFolder: m1MigrationsFolder(home) });
      old.exec("INSERT INTO papers(id,source,title,ingestStatus,createdAt,updatedAt) VALUES('p','arxiv','before','done',1,1)");
      old.exec('ALTER TABLE citations ADD equationId text'); // conflict in pending migration 0002
    } finally { old.close(); }

    const failed = await runProbe(launcher, { ...env, SP_PORT: String(await freePort()) }, ['--user-data'], 12_000);
    expect(failed.status).toBe(1);
    const recovery = windows ? /Restore in PowerShell: (npm\.cmd run db:restore -- --user-data [^\r\n]+)/
      : /Restore with: (npm run db:restore -- --user-data [^\r\n]+)/;
    const command = failed.stderr.match(recovery)?.[1];
    expect(command, failed.stderr).toBeDefined();
    const changed = openSqlite(paths.dbFile);
    try { changed.exec("UPDATE papers SET title='after' WHERE id='p'"); } finally { changed.close(); }
    const result = await runCommand(windows ? 'powershell.exe' : '/bin/sh',
      windows ? ['-NoProfile', '-Command', command!] : ['-c', command!], { cwd: REPO_ROOT, env });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(paths.dbFile);
    const restored = openSqlite(paths.dbFile, { readonly: true });
    try { expect(restored.prepare("SELECT title FROM papers WHERE id='p'").get()).toEqual({ title: 'before' }); }
    finally { restored.close(); }
  }, 60_000);

  it('refuses a restore while start:user holds the library, then restores to that library after shutdown', async () => {
    const { home, paths, env } = fakeUserHome();
    const backup = join(home, 'backup copy.sqlite');
    const source = openSqlite(backup);
    try {
      await migrateWithBackup(source, { backupsDir: join(home, 'source-backups') });
      source.exec("INSERT INTO papers(id,source,title,ingestStatus,createdAt,updatedAt) VALUES('p','arxiv','from backup','done',1,1)");
    } finally { source.close(); }
    const p = startServerProcess({ ...env, SP_PORT: String(await freePort()) }, launcher, ['--user-data']);
    try {
      await waitFor(() => p.output().includes('listening on') || p.child.exitCode !== null, 'start:user');
      expect(p.output()).toContain('listening on');
      const busy = await runProbe(restore, env, ['--user-data', backup]);
      expect(busy.status).toBe(1);
      expect(busy.stderr).toContain('server is running');
      expect(readdirSync(paths.backupsDir)).toEqual([]);
    } finally { await stopProcess(p.child); }
    const unapproved = await runProbe(restore, env, [backup]);
    expect(unapproved.status).toBe(1);
    expect(unapproved.stderr).toContain('SP_DATA_DIR is required');
    const ok = await runProbe(restore, env, ['--user-data', backup]);
    expect(ok.status, ok.stderr).toBe(0);
    const db = openSqlite(paths.dbFile, { readonly: true });
    try { expect(db.prepare('SELECT title FROM papers').all()).toEqual([{ title: 'from backup' }]); }
    finally { db.close(); }

    // Existing scratch callers need only their data and config paths.
    const scratch = join(home, 'scratch');
    const scratchResult = await runProbe(restore, { ...env, SP_DATA_DIR: scratch, SP_CONFIG_PATH: join(home, 'scratch-config.json') }, [backup]);
    expect(scratchResult.status, scratchResult.stderr).toBe(0);
    expect(scratchResult.stdout).toContain(dataPaths(scratch).dbFile);
  }, 40_000);
});
