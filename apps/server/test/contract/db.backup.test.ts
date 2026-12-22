import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { storeCapture } from '../../src/captures';
import { openSqlite, toDrizzle, type Sqlite } from '../../src/db/client';
import { BackupError, backupDatabase } from '../../src/db/backup';
import { MigrationError, migrateWithBackup, pendingMigrations } from '../../src/db/migrate';
import { recoverInterruptedRestore, RestoreError, restoreBackup } from '../../src/db/restore';
import { startupRecovery } from '../../src/startupRecovery';
import { API_MODELS, PRICE_VERSION } from '../../src/byok/prices';
import { monthUsage, utcMonth } from '../../src/byok/billing';
import { acquireInstanceLock } from '../../src/instanceLock';
import { dataPaths, ensureDataDirs } from '../../src/paths';
import { migrationsWithExtra } from '../helpers/migrations';
import { makeTestPngBase64 } from '../helpers/png';
import { tempDir } from '../helpers/tmp';

/** DB at v1 whose newest rows are only in the -wal file (auto-checkpoint disabled). */
async function walOnlyDb() {
  const root = tempDir();
  const paths = dataPaths(root);
  ensureDataDirs(paths);
  const sqlite = openSqlite(paths.dbFile, { walAutocheckpoint: 0 });
  await migrateWithBackup(sqlite, { backupsDir: paths.backupsDir });
  sqlite.pragma('wal_checkpoint(TRUNCATE)');
  sqlite.prepare(`INSERT INTO papers (id, source, title, ingestStatus, createdAt, updatedAt) VALUES ('p-latest','arxiv','Latest','done',1,1)`).run();
  sqlite.prepare(`INSERT INTO threads (id, paperId, kind, title, createdAt, updatedAt) VALUES ('t-latest','p-latest','chat','x',1,1)`).run();
  // The main file alone does not contain the rows yet.
  const mainOnly = join(root, 'main-only.sqlite');
  copyFileSync(paths.dbFile, mainOnly);
  const probe = openSqlite(mainOnly, { readonly: true });
  expect((probe.prepare(`SELECT count(*) AS n FROM papers`).get() as { n: number }).n).toBe(0);
  probe.close();
  expect(statSync(`${paths.dbFile}-wal`).size).toBeGreaterThan(0);
  return { root, paths, sqlite };
}

const rowCount = (db: ReturnType<typeof openSqlite>, sql: string) => (db.prepare(sql).get() as { n: number }).n;

describe('backup before migration (PLAN 6, db.backup.test)', () => {
  it('backs up rows that are only in the WAL, with FKs intact, then migrates', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const folder = migrationsWithExtra(root, '0002_test_add_column', 'ALTER TABLE `papers` ADD `extraTest` text;');
    const r = await migrateWithBackup(sqlite, { backupsDir: paths.backupsDir, migrationsFolder: folder });
    expect(r.applied).toEqual(['0002_test_add_column']);
    expect(r.backupPath).toMatch(/study_paper\.0002_test_add_column\.\d+\.sqlite$/);
    const b = openSqlite(r.backupPath!, { readonly: true });
    expect(b.prepare(`SELECT t.id AS tid, p.title FROM threads t JOIN papers p ON p.id = t.paperId`).all()).toEqual([{ tid: 't-latest', title: 'Latest' }]);
    expect(b.pragma('foreign_key_check')).toEqual([]);
    expect(b.pragma('integrity_check', { simple: true })).toBe('ok');
    expect((b.prepare(`SELECT name FROM pragma_table_info('papers') WHERE name='extraTest'`).all() as unknown[]).length).toBe(0);
    b.close();
    expect((sqlite.prepare(`SELECT name FROM pragma_table_info('papers') WHERE name='extraTest'`).all() as unknown[]).length).toBe(1);
    expect(readdirSync(paths.backupsDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    sqlite.close();
  });

  it('a failing migration leaves the DB unchanged, and the backup restores the latest rows', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const folder = migrationsWithExtra(root, '0002_test_broken', 'ALTER TABLE `papers` ADD `willRollBack` text;\n--> statement-breakpoint\nALTER TABLE `no_such_table` ADD `x` text;');
    let err: unknown;
    try {
      await migrateWithBackup(sqlite, { backupsDir: paths.backupsDir, migrationsFolder: folder });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MigrationError);
    const backupPath = (err as MigrationError).backupPath!;
    expect(existsSync(backupPath)).toBe(true);
    expect((err as Error).message).toContain(process.platform === 'win32'
      ? 'Restore in PowerShell: npm.cmd run db:restore --' : 'Restore with: npm run db:restore --');
    // Original unchanged: rows present, partial DDL rolled back, still 8 applied migrations.
    expect(rowCount(sqlite, `SELECT count(*) AS n FROM papers WHERE id='p-latest'`)).toBe(1);
    expect((sqlite.prepare(`SELECT name FROM pragma_table_info('papers') WHERE name='willRollBack'`).all() as unknown[]).length).toBe(0);
    expect(rowCount(sqlite, `SELECT count(*) AS n FROM __drizzle_migrations`)).toBe(8);
    sqlite.close();

    // Simulate a damaged DB, then restore.
    const r = await restoreBackup(paths, backupPath);
    expect(existsSync(join(r.movedTo, 'study_paper.sqlite'))).toBe(true);
    const restored = openSqlite(paths.dbFile);
    expect(restored.prepare(`SELECT id FROM threads`).all()).toEqual([{ id: 't-latest' }]);
    expect(restored.pragma('integrity_check', { simple: true })).toBe('ok');
    restored.close();
  });

  it('restores a backup set whose newest committed rows exist only in its WAL', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const input = join(root, 'incoming.sqlite');
    copyFileSync(paths.dbFile, input);
    copyFileSync(paths.dbFile + '-wal', input + '-wal');
    sqlite.close();
    const target = dataPaths(join(root, 'new-data'));
    ensureDataDirs(target);
    const installing = restoreBackup(target, input);
    const reader = openSqlite(input, { readonly: true });
    try {
      const index = statSync(input + '-shm');
      await installing;
      expect(rowCountOf(target.dbFile, "SELECT count(*) AS n FROM threads WHERE id = 't-latest'")).toBe(1);
      expect(rowCount(reader, "SELECT count(*) AS n FROM threads WHERE id = 't-latest'")).toBe(1);
      expect(statSync(input + '-shm').ino).toBe(index.ino);
    } finally { reader.close(); }
    expect(rowCountOf(input, "SELECT count(*) AS n FROM threads WHERE id = 't-latest'")).toBe(1);
  });

  it('leaves an external reader attached to the same WAL index when restoring a checkpointed source', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    sqlite.close(); // closed WAL-mode file, no sidecars
    const target = dataPaths(join(root, 'other-data'));
    ensureDataDirs(target);
    expect(existsSync(paths.dbFile + '-shm')).toBe(false);
    const installing = restoreBackup(target, paths.dbFile);
    const reader = openSqlite(paths.dbFile, { readonly: true });
    try {
      const index = statSync(paths.dbFile + '-shm');
      await installing;
      expect(statSync(paths.dbFile + '-shm').ino).toBe(index.ino);
      expect(rowCount(reader, "SELECT count(*) AS n FROM papers WHERE id='p-latest'")).toBe(1);
    } finally { reader.close(); }
  });

  it('can undo a restore after startup cleanup with the original PDF and capture hashes, without rolling back the monthly bill', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    function put(paper: string, id: string, kind: 'capture' | 'pdf', name: string, data: string) {
      const bytes = Buffer.from(data);
      const rel = 'papers/' + paper + '/' + name;
      const file = join(root, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
      sqlite.prepare('INSERT INTO files (id,paperId,kind,relPath,sha256,bytes,mime,createdAt) VALUES(?,?,?,?,?,?,?,1)')
        .run(id, paper, kind, rel, hash(bytes), bytes.length, kind === 'pdf' ? 'application/pdf' : 'image/png');
      return { rel, hash: hash(bytes) };
    }
    const original = put('p-latest', 'pdf-one', 'pdf', 'paper.pdf', 'paper available before backup');
    const before = join(root, 'before.sqlite');
    await sqlite.backup(before);
    sqlite.prepare("INSERT INTO papers(id,source,title,ingestStatus,createdAt,updatedAt) VALUES('new-upload','upload','New','done',2,2)").run();
    const added = put('new-upload', 'pdf-two', 'pdf', 'paper.pdf', 'later user PDF');
    const image = put('p-latest', 'area', 'capture', 'captures/area.png', 'later user capture');
    sqlite.prepare("UPDATE threads SET imageFileId=? WHERE id=?").run('area', 't-latest');
    sqlite.prepare("INSERT INTO api_charges (callId,month,model,generation,priceVersion,kind,spent,held,status) VALUES(?,?,?,?,?,'message',1200000,0,'settled')")
      .run('post-backup-call', utcMonth(), API_MODELS.opus, 'generation', PRICE_VERSION);
    sqlite.close();

    const { movedTo } = await restoreBackup(paths, before);
    expect(existsSync(join(root, added.rel))).toBe(false);
    expect(existsSync(join(root, image.rel))).toBe(false);
    const old = openSqlite(paths.dbFile);
    try {
      startupRecovery(old, paths);
      expect(old.prepare('SELECT id FROM papers').all()).toEqual([{ id: 'p-latest' }]);
      expect(monthUsage(old).spentMicroUsd).toBe(1_200_000);
    } finally { old.close(); }
    expect(hash(readFileSync(join(root, original.rel)))).toBe(original.hash);
    expect(existsSync(join(root, added.rel))).toBe(false);
    expect(existsSync(join(root, image.rel))).toBe(false);
    for (const entry of [original, added, image]) expect(hash(readFileSync(join(movedTo, entry.rel)))).toBe(entry.hash);

    await restoreBackup(paths, join(movedTo, basename(paths.dbFile)));
    const afterUndo = openSqlite(paths.dbFile);
    try {
      startupRecovery(afterUndo, paths);
      expect(monthUsage(afterUndo).spentMicroUsd).toBe(1_200_000);
      expect(afterUndo.prepare('SELECT imageFileId FROM threads WHERE id=?').pluck().get('t-latest')).toBe('area');
      expect(afterUndo.prepare('SELECT id FROM papers WHERE id=?').pluck().get('new-upload')).toBe('new-upload');
      for (const entry of [original, added, image]) {
        expect(hash(readFileSync(join(root, entry.rel)))).toBe(entry.hash);
        expect(afterUndo.prepare('SELECT sha256 FROM files WHERE relPath=?').pluck().get(entry.rel)).toBe(entry.hash);
      }
    } finally { afterUndo.close(); }
  });

  it('restores Windows captures from both a standalone backup and its undo set, normalizing only staging', async () => {
    const { paths, sqlite } = await walOnlyDb();
    mkdirSync(paths.paperDir('p-latest'));
    const png = makeTestPngBase64({ width: 20, height: 10 });
    const capture = storeCapture({ paths, sqlite }, 'p-latest', png);
    const canonical = `papers/p-latest/captures/${capture.fileId}.png`;
    const legacy = canonical.replaceAll('/', '\\');
    toDrizzle(sqlite).transaction((tx) => capture.insertRow(tx));
    sqlite.prepare('UPDATE files SET relPath=? WHERE id=?').run(legacy, capture.fileId);
    sqlite.prepare("UPDATE threads SET imageFileId=? WHERE id='t-latest'").run(capture.fileId);
    const backup = await backupDatabase(sqlite, paths.backupsDir, 'windows');
    const original = readFileSync(backup);
    sqlite.prepare("UPDATE papers SET title='After' WHERE id='p-latest'").run();
    sqlite.close();

    const check = (title: string) => {
      const db = openSqlite(paths.dbFile, { readonly: true });
      try {
        expect(db.prepare('SELECT title FROM papers').pluck().get()).toBe(title);
        expect(db.prepare('SELECT relPath FROM files JOIN threads ON files.id=threads.imageFileId').pluck().get()).toBe(canonical);
        expect(readFileSync(join(paths.root, canonical)).toString('base64')).toBe(png);
      } finally { db.close(); }
    };
    const { movedTo } = await restoreBackup(paths, backup);
    check('Latest');
    expect(readFileSync(backup).equals(original)).toBe(true);
    await restoreBackup(paths, join(movedTo, basename(paths.dbFile)));
    check('After');
  });

  it('still rejects non-capture, mismatched, mixed, and unsafe backup paths before swapping data', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const backup = join(root, 'invalid.sqlite');
    await sqlite.backup(backup);
    sqlite.close();
    const id = '00000000-0000-4000-8000-000000000123';
    const legacy = `papers\\p-latest\\captures\\${id}.png`;
    for (const [kind, fileId, rel] of [
      ['pdf', id, legacy],
      ['capture', id, legacy.replace('p-latest', 'other')],
      ['capture', id, legacy.replace('123.png', '124.png')],
      ['capture', 'bad', legacy.replace(id, 'bad')],
      ['capture', id, legacy.replace('captures', 'other')],
      ['capture', id, legacy.replace('\\captures', '/captures')],
      ['capture', id, legacy.replace('captures', '..')],
      ['capture', id, 'papers/p-latest/../bad.png'],
      ['capture', id, 'papers/p-latest/captures/C:bad.png'],
      ['capture', id, 'papers/p-latest/captures/bad\\name.png'],
    ]) {
      const db = openSqlite(backup);
      try {
        db.exec('DELETE FROM files');
        db.prepare("INSERT INTO files (id,paperId,kind,relPath,sha256,bytes,mime,createdAt) VALUES(?,'p-latest',?,?,'x',1,'image/png',1)").run(fileId, kind, rel);
      } finally { db.close(); }
      await expect(restoreBackup(paths, backup), rel).rejects.toThrow('invalid paper file path in the backup database');
    }
    expect(rowCountOf(paths.dbFile, 'SELECT count(*) AS n FROM files')).toBe(0);
    expect(readdirSync(paths.backupsDir)).toEqual([]);
    expect(readdirSync(paths.tmpDir)).toEqual([]);
  });

  it('refuses a standalone database with a different same-length PDF before the live database or files are moved', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const file = join(paths.paperDir('p-latest'), 'paper.pdf');
    mkdirSync(dirname(file));
    writeFileSync(file, 'old');
    const sha = (data: string) => createHash('sha256').update(data).digest('hex');
    sqlite.prepare("INSERT INTO files (id,paperId,kind,relPath,sha256,bytes,mime,createdAt) VALUES('pdf','p-latest','pdf','papers/p-latest/paper.pdf',?,3,'application/pdf',1)").run(sha('old'));
    const backup = join(root, 'previous.sqlite');
    await sqlite.backup(backup);
    writeFileSync(file, 'new');
    sqlite.prepare('UPDATE files SET sha256=?').run(sha('new'));
    sqlite.close();
    await expect(restoreBackup(paths, backup)).rejects.toThrow(/paper file hash mismatch/);
    expect(readFileSync(file, 'utf8')).toBe('new');
    const db = openSqlite(paths.dbFile, { readonly: true });
    try { expect(db.prepare('SELECT sha256 FROM files').pluck().get()).toBe(sha('new')); }
    finally { db.close(); }
    expect(readdirSync(paths.backupsDir)).toEqual([]);
    expect(readdirSync(paths.tmpDir)).toEqual([]);
  });

  it('the next lock owner recovers the previous database and papers after the restore process exits during the exchange', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const old = join(root, 'before.sqlite');
    await sqlite.backup(old);
    sqlite.prepare("UPDATE papers SET title='Current' WHERE id='p-latest'").run();
    sqlite.close();
    const paper = join(paths.papersDir, 'p-latest', 'paper.pdf');
    mkdirSync(dirname(paper));
    writeFileSync(paper, 'preserve');
    const restoreUrl = pathToFileURL(join(import.meta.dirname, '../../src/db/restore.ts')).href;
    const pathsUrl = pathToFileURL(join(import.meta.dirname, '../../src/paths.ts')).href;
    const script = `import { restoreBackup } from ${JSON.stringify(restoreUrl)};
      import { dataPaths } from ${JSON.stringify(pathsUrl)};
      await restoreBackup(dataPaths(process.argv[1]),process.argv[2],Date.now(),{beforeSwap:()=>process.exit(73)});`;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root, old], { encoding: 'utf8', timeout: 15_000 });
    expect(child.status, child.stderr).toBe(73);
    const server = acquireInstanceLock(paths.lockFile, 'server');
    try {
      recoverInterruptedRestore(paths);
      recoverInterruptedRestore(paths); // idempotent startup
      expect(rowCountOf(paths.dbFile, "SELECT count(*) AS n FROM papers WHERE title='Current'")).toBe(1);
      expect(readFileSync(paper, 'utf8')).toBe('preserve');
    } finally { server.release(); }
  });

  it('when the backup cannot be written, the migration does not run', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const folder = migrationsWithExtra(root, '0002_test_add_column', 'ALTER TABLE `papers` ADD `extraTest` text;');
    chmodSync(paths.backupsDir, 0o500);
    try {
      await expect(migrateWithBackup(sqlite, { backupsDir: paths.backupsDir, migrationsFolder: folder })).rejects.toBeInstanceOf(BackupError);
    } finally {
      chmodSync(paths.backupsDir, 0o700);
    }
    expect(pendingMigrations(sqlite, folder).map((m) => m.tag)).toEqual(['0002_test_add_column']);
    expect((sqlite.prepare(`SELECT name FROM pragma_table_info('papers') WHERE name='extraTest'`).all() as unknown[]).length).toBe(0);
    sqlite.close();
  });

  it('restore refuses while the data directory lock is held (server or another restore)', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const backup = join(root, 'b.sqlite');
    await sqlite.backup(backup);
    sqlite.close();
    const held = acquireInstanceLock(paths.lockFile, 'server'); // this test process plays the running server
    try {
      await expect(restoreBackup(paths, backup)).rejects.toThrow(/server is running/);
      expect(rowCountOf(paths.dbFile, `SELECT count(*) AS n FROM papers`)).toBe(1); // untouched
    } finally {
      held.release();
    }
    await restoreBackup(paths, backup); // free again → works, and releases its own lock
    expect(existsSync(paths.lockFile)).toBe(false);
  });

  it('restore verifies the backup before touching the current DB', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
    sqlite.close();
    const garbage = join(root, 'garbage.sqlite');
    writeFileSync(garbage, 'this is not a database');
    const empty = join(root, 'empty.sqlite');
    openSqlite(empty).close(); // valid SQLite file, but not a study_paper DB
    for (const bad of [garbage, empty]) {
      await expect(restoreBackup(paths, bad)).rejects.toThrow(RestoreError);
      expect(rowCountOf(paths.dbFile, `SELECT count(*) AS n FROM papers`)).toBe(1);
    }
    await expect(restoreBackup(paths, paths.dbFile)).rejects.toThrow(/live database file/);
    expect(readdirSync(paths.dbDir).filter((f) => f.includes('.restore.'))).toEqual([]);
    expect(existsSync(paths.lockFile)).toBe(false);
  });

  it('a failed swap puts the original DB files back', async () => {
    const { root, paths, sqlite } = await walOnlyDb();
    const backup = join(root, 'b.sqlite');
    await sqlite.backup(backup);
    sqlite.prepare(`INSERT INTO papers (id, source, title, ingestStatus, createdAt, updatedAt) VALUES ('p-after-backup','arxiv','After','done',2,2)`).run();
    sqlite.close();
    await expect(
      restoreBackup(paths, backup, Date.now(), {
        beforeSwap: () => {
          throw new Error('disk full (simulated)');
        },
      }),
    ).rejects.toThrow(/original database was put back/);
    expect(rowCountOf(paths.dbFile, `SELECT count(*) AS n FROM papers`)).toBe(2); // the newer original, not the backup
    expect(readdirSync(paths.dbDir).filter((f) => f.includes('.restore.'))).toEqual([]);
    expect(existsSync(paths.lockFile)).toBe(false);
  });
});

function rowCountOf(file: string, sql: string): number {
  const db = openSqlite(file, { readonly: true });
  try {
    return (db.prepare(sql).get() as { n: number }).n;
  } finally {
    db.close();
  }
}

// S2b-R1-07 (a): the read-only check of the `.tmp` copy creates `<tmp>-shm` / `<tmp>-wal` next to it; pruneBackups never
// matches them, so backupDatabase itself must leave no `.tmp*` file, on success and on failure.
describe('backupDatabase leaves no temporary files in backups/ (S2b-R1-07)', () => {
  const tmpLeftovers = (dir: string) => readdirSync(dir).filter((f) => f.includes('.tmp'));

  it('a WAL-mode source with writes only in its -wal → backups/ holds exactly the final .sqlite, no *.tmp* file', async () => {
    const { root, sqlite } = await walOnlyDb();
    const dir = join(root, 'backups-r1-07');
    const finalPath = await backupDatabase(sqlite, dir, 'test');
    expect(readdirSync(dir)).toEqual([basename(finalPath)]);
    expect(tmpLeftovers(dir)).toEqual([]);
    const b = openSqlite(finalPath, { readonly: true });
    expect(b.prepare(`SELECT id FROM threads`).all()).toEqual([{ id: 't-latest' }]); // the -wal-only rows are in the copy
    b.close();
    sqlite.close();
  });

  it('a failing verification (foreign_key_check violation) → BackupError, no final file and no *.tmp* file', async () => {
    const { root, sqlite } = await walOnlyDb();
    sqlite.pragma('foreign_keys = OFF');
    sqlite.prepare(`INSERT INTO threads (id, paperId, kind, title, createdAt, updatedAt) VALUES ('t-orphan','no-such-paper','chat','x',1,1)`).run();
    sqlite.pragma('foreign_keys = ON');
    const dir = join(root, 'backups-r1-07-fail');
    await expect(backupDatabase(sqlite, dir, 'test')).rejects.toThrow(/foreign_key_check/);
    expect(readdirSync(dir)).toEqual([]);
    expect(tmpLeftovers(dir)).toEqual([]);
    sqlite.close();
  });

  it('a <tmp>-wal with content after the read-only check (the copy was written by another connection) → BackupError, no final file and no *.tmp* file', async () => {
    const { root, sqlite } = await walOnlyDb();
    const dir = join(root, 'backups-r1-07-wal');
    // The backup itself is the real one; right after it, another connection writes to the .tmp copy (auto-checkpoint
    // off) and stays open, so the copy's -wal still holds that write when the read-only check closes.
    let writer: Sqlite | undefined;
    const wrapped = {
      backup: async (p: string) => {
        await sqlite.backup(p);
        writer = openSqlite(p, { walAutocheckpoint: 0 });
        writer.prepare(`UPDATE threads SET title = 'written after the backup'`).run(); // a new value: an unchanged row writes no page
      },
    } as unknown as Sqlite;
    try {
      await expect(backupDatabase(wrapped, dir, 'test')).rejects.toThrow(/-wal holds \d+ byte/);
      expect(readdirSync(dir)).toEqual([]);
      expect(tmpLeftovers(dir)).toEqual([]);
    } finally {
      writer?.close();
      sqlite.close();
    }
    expect(writer).toBeDefined();
    expect(readdirSync(dir)).toEqual([]); // closing the writer does not bring a file back
  });
});
