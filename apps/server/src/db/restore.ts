// Migration DB restores and their undo sets are installed under the same lock as server startup.
import { createHash } from 'node:crypto';
import { constants, copyFileSync, cpSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { reconcileRestoreBilling } from '../byok/restoreBilling';
import { acquireInstanceLock, InstanceLockError } from '../instanceLock';
import { fsyncDir } from '../ingest/files';
import type { DataPaths } from '../paths';
import { isWindows, pathEquals } from '../security/platform';
import { restrictDirToCurrentUser } from '../security/winAcl';
import { MIGRATIONS_TABLE } from './migrate';
import { openSqlite, type Sqlite } from './client';

export class RestoreError extends Error {}

function verifyDatabase(db: Sqlite, file: string): void {
  const integrity = db.pragma('integrity_check', { simple: true });
  if (integrity !== 'ok') throw new RestoreError(`${file}: integrity_check returned ${String(integrity)}`);
  const fk = db.pragma('foreign_key_check') as unknown[];
  if (fk.length > 0) throw new RestoreError(`${file}: foreign_key_check returned ${fk.length} row(s)`);
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(MIGRATIONS_TABLE))
    throw new RestoreError(`${file} is not a study_paper database (no ${MIGRATIONS_TABLE} table)`);
}

export function verifyDatabaseFile(file: string): void {
  let source: Sqlite | undefined;
  try {
    source = openSqlite(file, { readonly: true });
    verifyDatabase(source, file);
  } catch (e) {
    throw e instanceof RestoreError ? e : new RestoreError(`${file} is not a readable SQLite database: ${(e as Error).message}`);
  } finally { source?.close(); }
}

// SQLite's online backup reads the main file and its WAL through one connection, preserving the
// logical image (including rowids). Other connections may share the input, so SQLite alone manages its sidecars.
async function stageDatabase(src: string, dest: string): Promise<void> {
  let source: Sqlite | undefined;
  try {
    source = openSqlite(src, { readonly: true });
    verifyDatabase(source, src);
    await source.backup(dest);
  } catch (e) {
    throw e instanceof RestoreError ? e : new RestoreError(`cannot stage backup ${src}: ${(e as Error).message}`);
  } finally { source?.close(); }
}

async function stagePapers(src: string, dest: string, db: Sqlite, paired: boolean): Promise<void> {
  // An undo set preserves the entire previous tree (including ancillary files). For a standalone DB,
  // only its indexed files belong to the desired point in time; newly uploaded PDFs stay in the undo set.
  if (paired && existsSync(src)) {
    cpSync(src, dest, {
      recursive: true, mode: constants.COPYFILE_FICLONE,
      filter: (path) => {
        const st = lstatSync(path);
        if (!st.isFile() && !st.isDirectory()) throw new RestoreError('paper backup contains a link or a non-regular entry');
        return true;
      },
    });
  } else {
    mkdirSync(dest, { mode: 0o700 });
  }
  const rows = db.prepare('SELECT paperId, relPath, bytes, sha256 FROM files').iterate() as Iterable<{
    paperId: string; relPath: string; bytes: number; sha256: string;
  }>;
  for (const row of rows) {
    const parts = row.relPath.split('/');
    if (parts.length < 3 || parts[0] !== 'papers' || parts[1] !== row.paperId ||
        parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00]/.test(part)))
      throw new RestoreError('invalid paper file path in the backup database');
    const file = join(dest, ...parts.slice(1));
    if (!paired) {
      const original = join(src, ...parts.slice(1));
      if (!existsSync(original) || !pathEquals(realpathSync(original), resolve(original)) || !lstatSync(original).isFile())
        throw new RestoreError(`paper file missing or linked: ${row.relPath}; use a matching paper backup`);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      // Multiple historical rows can refer to the same path. All must pass the hash check below.
      if (!existsSync(file)) copyFileSync(original, file, constants.COPYFILE_FICLONE);
    }
    if (!existsSync(file) || !lstatSync(file).isFile() || statSync(file).size !== row.bytes)
      throw new RestoreError(`missing or mismatched paper file: ${row.relPath}; use a matching paper backup`);
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(file)) hash.update(bytes);
    if (hash.digest('hex') !== row.sha256)
      throw new RestoreError(`paper file hash mismatch: ${row.relPath}; use a matching paper backup`);
  }
}

const members = ['db', 'wal', 'shm', 'papers'] as const;
const undoName = /^failed\.\d+-[a-zA-Z0-9]{6}$/;
const journalSchema = z.object({ undo: z.string().regex(undoName), present: z.array(z.enum(members)) });
const journalPath = (p: DataPaths) => join(p.dbDir, 'restore-pending.json');
export const hasInterruptedRestore = (p: DataPaths): boolean => existsSync(journalPath(p));
const liveMembers = (p: DataPaths) => ({ db: p.dbFile, wal: p.dbFile + '-wal', shm: p.dbFile + '-shm', papers: p.papersDir });

/** Caller holds the instance lock. Before opening SQLite, undo any exchange interrupted before its commit marker cleared. */
export function recoverInterruptedRestore(paths: DataPaths): void {
  const marker = journalPath(paths);
  if (!hasInterruptedRestore(paths)) return;
  const { undo, present } = journalSchema.parse(JSON.parse(readFileSync(marker, 'utf8')));
  const previous = join(paths.backupsDir, undo);
  if (!lstatSync(previous).isDirectory()) throw new RestoreError('missing restore rollback directory');
  const live = liveMembers(paths);
  for (const key of members) {
    const target = live[key];
    const saved = join(previous, basename(target));
    if (existsSync(saved)) {
      // Saved exists until this atomic rename succeeds. Repeating after a second interruption is safe.
      rmSync(target, { recursive: key === 'papers', force: true });
      renameSync(saved, target);
    } else if (!present.includes(key)) {
      rmSync(target, { recursive: key === 'papers', force: true });
    } else if (!existsSync(target)) {
      throw new RestoreError(`original ${key} missing from both data and rollback directory ${previous}`);
    }
  }
  finishExchange(paths, previous);
}

function finishExchange(paths: DataPaths, previous: string): void {
  for (const dir of [previous, paths.root, paths.dbDir]) fsyncDir(dir);
  rmSync(journalPath(paths));
  fsyncDir(paths.dbDir);
}

export interface RestoreHooks {
  /** Test hook: all original files are in the undo set and staged papers are in place. */
  beforeSwap?: () => void;
}

/** Store the previous DB and its entire papers tree in movedTo. Passing movedTo/study_paper.sqlite restores that pair. */
export async function restoreBackup(paths: DataPaths, backupPath: string, now = Date.now(), hooks: RestoreHooks = {}): Promise<{ movedTo: string }> {
  let lock;
  try {
    lock = acquireInstanceLock(paths.lockFile, 'restore');
  } catch (e) {
    if (e instanceof InstanceLockError) throw new RestoreError(e.holder ? `a study_paper ${e.holder.role} is running (pid ${e.holder.pid}); stop it first` : e.message);
    throw e;
  }
  let stage: string | undefined;
  try {
    recoverInterruptedRestore(paths);
    if (!existsSync(backupPath)) throw new RestoreError(`backup not found: ${backupPath}`);
    const source = realpathSync(backupPath);
    if (existsSync(paths.dbFile) && pathEquals(source, realpathSync(paths.dbFile))) throw new RestoreError('the backup path is the live database file');
    for (const dir of [paths.dbDir, paths.backupsDir, paths.tmpDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    stage = mkdtempSync(join(paths.tmpDir, 'restore-'));
    const staged = join(stage, 'study_paper.sqlite');
    const papers = join(stage, 'papers');
    await stageDatabase(source, staged);
    const fromUndo = basename(source) === basename(paths.dbFile) && undoName.test(basename(dirname(source)));
    // Old standalone migration backups contain only the DB. Never assume today's files match that older DB.
    const db = openSqlite(staged, { readonly: true });
    try {
      await stagePapers(fromUndo ? join(dirname(source), 'papers') : paths.papersDir, papers, db, fromUndo);
    } finally {
      db.close();
    }
    reconcileRestoreBilling(paths.dbFile, staged);
    verifyDatabaseFile(staged);
    // Only the standalone main file is installed. Reconciliation must already have checkpointed its writes.
    if ((statSync(staged + '-wal', { throwIfNoEntry: false })?.size ?? 0) > 0)
      throw new RestoreError('staged database has uncheckpointed changes');

    const previous = mkdtempSync(join(paths.backupsDir, `failed.${now}-`));
    if (isWindows()) restrictDirToCurrentUser(previous);
    fsyncDir(paths.backupsDir);
    const live = liveMembers(paths);
    const present = members.filter(key => existsSync(live[key]));
    const marker = join(stage, 'restore-pending.json');
    writeFileSync(marker, JSON.stringify({ undo: basename(previous), present }), { mode: 0o600, flush: true });
    renameSync(marker, journalPath(paths));
    fsyncDir(paths.dbDir);
    try {
      for (const key of present) renameSync(live[key], join(previous, basename(live[key])));
      renameSync(papers, paths.papersDir);
      hooks.beforeSwap?.();
      renameSync(staged, paths.dbFile);
      finishExchange(paths, previous);
    } catch (e) {
      recoverInterruptedRestore(paths);
      throw new RestoreError(`restore failed, the original database was put back with its papers: ${(e as Error).message}`);
    }
    return { movedTo: previous };
  } finally {
    try { if (stage) rmSync(stage, { recursive: true, force: true }); }
    finally { lock.release(); }
  }
}
