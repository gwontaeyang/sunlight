// Exclusive lock per data directory. Owner: supervisor.
// It must be held BEFORE the DB is opened, migrated or recovered and before any token/pid file is written:
// a second process on the same SP_DATA_DIR would otherwise run startupRecovery against a live server
// (marking its running rows `interrupted`, emptying tmp/) or restore a DB that is in use.
// The server holds it until exit; `npm run db:restore` takes the same lock.
//
// A persistent SQLite file supplies the OS lock. Its name stays outside the data directory so the same
// lock also covers a snapshot restore's two directory renames. Never unlink the guard, even after release:
// another process may already have its inode open. The JSON marker is for diagnostics and old installations.
import Database from 'better-sqlite3';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { recoverSnapshotSwap } from './db/snapshotSwap';

export type LockRole = 'server' | 'restore';
export interface LockInfo {
  pid: number;
  /** /proc/<pid>/stat start time (clock ticks since boot) — distinguishes a recycled pid. null without /proc. */
  startTime: string | null;
  role: LockRole;
  acquiredAt: number;
}

export class InstanceLockError extends Error {
  constructor(
    readonly holder: LockInfo | null,
    readonly lockFile: string,
  ) {
    super(
      holder
        ? `this data directory is in use by a study_paper ${holder.role} (pid ${holder.pid}). Stop it first, or set SP_DATA_DIR to a different directory. Lock file: ${lockFile}`
        : `could not take the data directory lock ${lockFile} (another process is starting at the same time); try again`,
    );
  }
}

export function processStartTime(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Fields after the last ')' start at field 3 (state); starttime is field 22.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch {
    return null;
  }
}

/** The holder is alive when its pid exists and (where /proc is available) is still the same process. */
export function isHolderAlive(info: LockInfo): boolean {
  try {
    process.kill(info.pid, 0);
  } catch (error) {
    // EPERM means a process can exist but cannot be signalled. Only ESRCH proves it is gone.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
  const now = processStartTime(info.pid);
  if (now === null || info.startTime === null) return true;
  return now === info.startTime;
}

function readLock(lockFile: string): { raw: string; info: LockInfo | null } | null {
  let raw: string;
  try {
    raw = readFileSync(lockFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const v = JSON.parse(raw) as LockInfo;
    if (Number.isInteger(v.pid) && v.pid > 0 && (v.role === 'server' || v.role === 'restore')) return { raw, info: v };
  } catch {
    /* garbage → stale */
  }
  return { raw, info: null };
}

export interface InstanceLock {
  file: string;
  info: LockInfo;
  /** Removes the lock only while it is still ours. Safe to call twice. */
  release(markerFile?: string, removeEmptyRunDir?: boolean): void;
}

export interface AcquireOptions {
  pid?: number;
  isAlive?: (info: LockInfo) => boolean;
  now?: number;
}

export function acquireInstanceLock(lockFile: string, role: LockRole, opts: AcquireOptions = {}): InstanceLock {
  const pid = opts.pid ?? process.pid;
  const isAlive = opts.isAlive ?? isHolderAlive;
  const info: LockInfo = { pid, startTime: processStartTime(pid), role, acquiredAt: opts.now ?? Date.now() };
  const mine = JSON.stringify(info);
  const runDir = dirname(lockFile);
  const dataDir = dirname(runDir);
  const guardFile = basename(runDir) === 'run'
    ? join(dirname(dataDir), `.${basename(dataDir)}.instance-guard.sqlite`)
    : `${lockFile}.guard.sqlite`;
  mkdirSync(dirname(guardFile), { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(guardFile, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const st = lstatSync(guardFile);
  if (!st.isFile() || st.nlink !== 1 || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077) !== 0))) {
    throw new Error('instance guard must be a private regular file');
  }
  const guard = new Database(guardFile, { timeout: 0, fileMustExist: true });
  try {
    try {
      // The guard stores no rows; keep the transaction journal in memory so only one fixed inode is needed.
      guard.pragma('journal_mode = MEMORY');
      guard.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_BUSY') throw new InstanceLockError(readLock(lockFile)?.info ?? null, lockFile);
      throw error;
    }
    // Honour a live marker from versions that did not take the SQLite lock. Only the OS lock owner
    // can replace a stale marker; no contender can enter while this owner or its release is active.
    // Recreating run/ during the gap between the two renames would create an empty library.
    if (basename(runDir) === 'run') recoverSnapshotSwap(dataDir);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const existing = readLock(lockFile);
    if (existing?.info && isAlive(existing.info)) throw new InstanceLockError(existing.info, lockFile);
    const tmp = `${lockFile}.${pid}.${process.hrtime.bigint()}.tmp`;
    try {
      writeFileSync(tmp, mine, { mode: 0o600, flag: 'wx' });
      renameSync(tmp, lockFile);
    } finally {
      rmSync(tmp, { force: true });
    }
    return {
      file: lockFile, info,
      release(markerFile = lockFile, removeEmptyRunDir = false) {
        if (!guard.open) return;
        try {
          if (readLock(markerFile)?.raw === mine) rmSync(markerFile);
          if (removeEmptyRunDir) {
            try { rmdirSync(dirname(markerFile)); } catch (e) {
              if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
            }
          }
        } finally {
          guard.close(); // also released by the OS after a crash
        }
      },
    };
  } catch (error) {
    guard.close();
    throw error;
  }
}
