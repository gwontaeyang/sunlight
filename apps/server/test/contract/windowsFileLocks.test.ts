import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BACKUP_KEEP, backupDatabase, pruneBackups } from '../../src/db/backup';
import { openSqlite } from '../../src/db/client';
import { migrateWithBackup, pendingMigrations } from '../../src/db/migrate';
import { dataPaths, ensureDataDirs } from '../../src/paths';
import { startupRecovery } from '../../src/startupRecovery';
import { m1MigrationsFolder } from '../helpers/migrations';
import { tempDir } from '../helpers/tmp';

function scratch() {
  const paths = dataPaths(tempDir());
  ensureDataDirs(paths);
  return { paths, sqlite: openSqlite(paths.dbFile) };
}

// SQLite on Windows holds its file without FILE_SHARE_DELETE, like a PDF viewer that blocks deletion.
const withWindowsLock = it.runIf(process.platform === 'win32');

withWindowsLock('retries only orphan directories after sharing violations, without counting failed removals', async () => {
  const { paths, sqlite } = scratch();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await migrateWithBackup(sqlite, { backupsDir: paths.backupsDir });
    sqlite.exec("INSERT INTO papers (id, source, title, ingestStatus, createdAt, updatedAt) VALUES ('live','arxiv','Live','done',1,1)");
    for (const id of ['LIVE', 'locked', 'unlocked']) mkdirSync(paths.paperDir(id));
    const live = join(paths.paperDir('LIVE'), 'paper.pdf');
    writeFileSync(live, 'keep');
    const pdf = join(paths.paperDir('locked'), 'paper.pdf');
    await sqlite.backup(pdf);
    const held = openSqlite(pdf, { readonly: true });
    try {
      expect(startupRecovery(sqlite, paths).orphanPaperDirs).toBe(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('locked'));
      expect(existsSync(pdf)).toBe(true);
      expect(existsSync(paths.paperDir('unlocked'))).toBe(false);
    } finally { held.close(); }
    expect(startupRecovery(sqlite, paths).orphanPaperDirs).toBe(1);
    expect(existsSync(paths.paperDir('locked'))).toBe(false);
    expect(readFileSync(live, 'utf8')).toBe('keep');
  } finally { warn.mockRestore(); sqlite.close(); }
});

withWindowsLock('migrates despite a locked expired backup and retries retention after unlock', async () => {
  const { paths, sqlite } = scratch();
  const { backupsDir } = paths;
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await migrateWithBackup(sqlite, { backupsDir, migrationsFolder: m1MigrationsFolder(paths.root) });
    const prior = Array.from({ length: BACKUP_KEEP + 1 }, (_, i) => join(backupsDir, `study_paper.old.${i}.sqlite`));
    await sqlite.backup(prior[0]!);
    for (const file of prior.slice(1)) copyFileSync(prior[0]!, file);
    const held = openSqlite(prior[0]!, { readonly: true });
    try {
      const { backupPath } = await migrateWithBackup(sqlite, { backupsDir });
      expect(pendingMigrations(sqlite)).toEqual([]);
      expect(existsSync(backupPath!)).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('study_paper.old.0.sqlite'));
      expect(existsSync(prior[0]!)).toBe(true);
      expect(existsSync(prior[1]!)).toBe(false);
      expect(prior.slice(2).every(existsSync)).toBe(true);
    } finally { held.close(); }
    pruneBackups(backupsDir);
    expect(existsSync(prior[0]!)).toBe(false);
    expect(readdirSync(backupsDir).filter(f => f.endsWith('.sqlite'))).toHaveLength(BACKUP_KEEP);
  } finally { warn.mockRestore(); sqlite.close(); }
});

it('keeps the just-verified backup even after the clock moves backwards', async () => {
  const { paths, sqlite } = scratch();
  try {
    await migrateWithBackup(sqlite, { backupsDir: paths.backupsDir });
    for (let i = 1; i <= BACKUP_KEEP; i++) writeFileSync(join(paths.backupsDir, `study_paper.old.${i}.sqlite`), '');
    const file = await backupDatabase(sqlite, paths.backupsDir, 'new', 0);
    expect(existsSync(file)).toBe(true);
    expect(readdirSync(paths.backupsDir)).toHaveLength(BACKUP_KEEP);
  } finally { sqlite.close(); }
});

it('still stops migration when the new backup cannot be created', async () => {
  const { paths, sqlite } = scratch();
  try {
    await migrateWithBackup(sqlite, { backupsDir: paths.backupsDir, migrationsFolder: m1MigrationsFolder(paths.root) });
    const before = pendingMigrations(sqlite);
    expect(before.length).toBeGreaterThan(0);
    const blocked = join(paths.root, 'not-a-directory');
    writeFileSync(blocked, '');
    await expect(migrateWithBackup(sqlite, { backupsDir: blocked })).rejects.toThrow();
    expect(pendingMigrations(sqlite)).toEqual(before);
  } finally { sqlite.close(); }
});
