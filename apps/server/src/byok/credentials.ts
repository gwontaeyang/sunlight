import {
  type BigIntStats,
  constants,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PutSecretRequest } from '@study-paper/shared/contracts/api';
import { existingRealpath, realDataDirMatcher } from '../security/realDataDir';
import { activePath, isWindows, pathEquals } from '../security/platform';
import { CredentialAclError, verifyCredentialAcl } from '../security/winAcl';

type Env = Record<string, string | undefined>;
type Stored = { generation: string; updatedAt: number; key: string | null };
const unsafe = () => new Error('credential storage is unavailable');
const missing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOENT';
// NTFS updates change time on a DACL edit even when the contents and write time stay the same.
const sameEntry = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size;
// O_NOFOLLOW / O_NONBLOCK / O_DIRECTORY do not exist on win32 (undefined → NaN in a bitwise OR); fall back to 0 there.
// On POSIX they keep their real values, so the open flags are byte-identical to before.
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;

/** Validate all paths before creating directories or opening a DB. Existing app data stays in place. */
export function credentialDirectory(env: Env, userLauncher: boolean): string {
  const { SP_SECRETS_DIR: raw, SP_DATA_DIR: data, SP_CONFIG_PATH: config } = env;
  if (!raw?.trim() || !data?.trim() || !config?.trim()) throw new Error('SP_DATA_DIR, SP_CONFIG_PATH and SP_SECRETS_DIR are required');
  const { dirname, resolve } = activePath();
  const configFile = resolve(config);
  const roots = [resolve(data), dirname(configFile), resolve(raw)];
  if (roots.some((dir, i) => roots.slice(0, i).some(other => pathEquals(dir, other))) ||
      !roots.every(dir => pathEquals(dirname(dir), dirname(roots[0]!))))
    throw new Error('data, config and secrets must be separate sibling directories');
  if ([...roots, configFile].some((path) => !pathEquals(existingRealpath(path), path)))
    throw new Error('linked application paths are forbidden');
  try {
    const st = lstatSync(configFile);
    if (!st.isFile() || st.nlink !== 1) throw new Error('config must be an unlinked regular file');
  } catch (e) {
    if (!missing(e)) throw e;
  }
  if (!userLauncher && roots.some(realDataDirMatcher(env))) throw new Error('scratch paths overlap user data');
  return roots[2]!;
}

export class CredentialStore {
  private listeners = new Set<() => void>();
  // Only the directory and installed file are cached. Never cache key contents or temporary paths.
  private readonly verified = new Map<string, BigIntStats>();
  constructor(readonly dir: string, private readonly windowsAcl = isWindows() ? verifyCredentialAcl : undefined) {}
  private checkDirPath() {
    if (!pathEquals(existingRealpath(this.dir), this.dir)) throw this.windowsAcl ? new CredentialAclError() : unsafe();
  }
  private checkAcl(path: string, kind: 'directory' | 'file'): BigIntStats {
    try {
      const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (kind === 'file' ? !before?.isFile() || before.nlink !== 1n : before && !before.isDirectory())
        throw new CredentialAclError();
      const cached = this.verified.get(path);
      if (cached && before && sameEntry(cached, before)) return before;
      this.windowsAcl!(path, kind);
      const after = lstatSync(path, { bigint: true });
      // The directory inspector may create a missing directory. Only reuse proofs for stable entries.
      if (before && !sameEntry(before, after)) throw new CredentialAclError();
      if (kind === 'directory' ? !after.isDirectory() : !after.isFile() || after.nlink !== 1n)
        throw new CredentialAclError();
      if (before) this.verified.set(path, after);
      else this.verified.delete(path);
      return after;
    } catch {
      this.verified.delete(path);
      throw new CredentialAclError();
    }
  }
  private ensureDir() {
    this.checkDirPath();
    if (this.windowsAcl) {
      this.checkAcl(this.dir, 'directory');
      return;
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(this.dir);
    if (!st.isDirectory()) throw unsafe();
    if (st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700) throw unsafe();
  }
  read(): Stored | null {
    if (!this.windowsAcl) this.ensureDir();
    let verifiedFile: BigIntStats | undefined;
    let fd: number;
    try {
      const target = join(this.dir, 'anthropic.json');
      if (this.windowsAcl) {
        this.checkDirPath();
        if (!lstatSync(target, { throwIfNoEntry: false })) {
          this.verified.delete(target);
          return null;
        }
        this.checkAcl(this.dir, 'directory');
        verifiedFile = this.checkAcl(target, 'file');
      }
      fd = openSync(target, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    } catch (e) {
      if (missing(e)) return null;
      if (this.windowsAcl) throw new CredentialAclError();
      throw unsafe();
    }
    try {
      if (verifiedFile && !sameEntry(verifiedFile, fstatSync(fd, { bigint: true }))) throw new CredentialAclError();
      const st = fstatSync(fd);
      // win32: no POSIX uid/mode, but the single-hard-link and size checks still hold, and O_NOFOLLOW is unavailable.
      if (!st.isFile() || st.size > 2048 || st.nlink !== 1 || (!isWindows() && (st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o600)))
        throw unsafe();
      const v = JSON.parse(readFileSync(fd, 'utf8')) as Stored;
      if (
        typeof v.generation !== 'string' ||
        !Number.isSafeInteger(v.updatedAt) ||
        (v.key !== null && !PutSecretRequest.safeParse({ key: v.key }).success)
      )
        throw unsafe();
      return { generation: v.generation, updatedAt: v.updatedAt, key: v.key };
    } catch (error) {
      if (error instanceof CredentialAclError) throw error;
      throw unsafe();
    } finally {
      closeSync(fd);
    }
  }
  status() {
    try {
      const v = this.read();
      return { keyConfigured: Boolean(v?.key), generation: v?.generation ?? null, updatedAt: v?.updatedAt ?? null };
    } catch (error) {
      // Reading papers and subscription mode still work while BYOK is unavailable.
      if (!(error instanceof CredentialAclError)) throw error;
      return { keyConfigured: false, generation: null, updatedAt: null };
    }
  }
  change(key: string | null) {
    if (key !== null && !PutSecretRequest.safeParse({ key }).success) throw new Error('invalid inference credential');
    if (this.windowsAcl) this.ensureDir(); // A missing key no longer creates or verifies its directory on read.
    this.read(); // Validate any existing destination before replacing it.
    const target = join(this.dir, 'anthropic.json');
    const tmp = join(this.dir, '.anthropic-' + process.pid + '-' + randomUUID() + '.tmp');
    const next: Stored = { key, generation: randomUUID(), updatedAt: Date.now() };
    try {
      const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | O_NOFOLLOW, 0o600);
      try {
        // Verify the empty file before the first secret byte is written. Same-directory rename preserves its ACL.
        this.windowsAcl?.(tmp, 'file');
        writeFileSync(fd, JSON.stringify(next));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, target);
      this.verified.delete(target);
      try {
        if (this.windowsAcl) this.checkAcl(target, 'file');
      } catch (error) {
        rmSync(target, { force: true });
        throw error;
      } finally {
        for (const listener of this.listeners) listener();
      }
      // Directory fsync for durability of the rename (POSIX only): win32 cannot open a directory as a file descriptor
      // and has no O_DIRECTORY, so this step is skipped there (the rename itself is still atomic via MoveFileEx).
      if (!isWindows()) {
        const directory = openSync(this.dir, constants.O_RDONLY | constants.O_DIRECTORY);
        try {
          fsyncSync(directory);
        } finally {
          closeSync(directory);
        }
      }
    } catch (e) {
      if (this.windowsAcl && ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw new CredentialAclError();
      throw e;
    } finally {
      if (existsSync(tmp)) rmSync(tmp);
    }
    return { keyConfigured: next.key !== null, generation: next.generation, updatedAt: next.updatedAt };
  }
  recoverTemps() {
    if (this.windowsAcl && !existsSync(this.dir)) return;
    try {
      this.ensureDir();
    } catch (error) {
      if (error instanceof CredentialAclError) return; // Never walk an untrusted secrets directory.
      throw error;
    }
    for (const name of readdirSync(this.dir)) {
      const match = /^\.anthropic-(\d+)-[\da-f-]{36}\.tmp$/.exec(name);
      if (!match) continue;
      try {
        process.kill(Number(match[1]), 0);
        continue;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') continue;
      }
      const path = join(this.dir, name);
      const st = lstatSync(path);
      // win32: no POSIX uid/mode; the single-hard-link and regular-file checks still hold.
      if (!st.isFile() || st.nlink !== 1 || (!isWindows() && (st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o600))) throw unsafe();
      rmSync(path);
    }
  }
  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}
