// Shared by the Settings preflight, version check and the model runner. Resolve the same regular file in the
// launcher's environment before the child changes to its private working directory. No subprocess is started here.
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { envValue } from '../security/platform';

export interface SpawnPlan {
  command: string;
  args: string[];
  /** Only .cmd/.bat shims require the Windows command interpreter. Prefer native images for multi-line argv. */
  shell: boolean;
}

export interface ResolveSpawnOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** Models an executable regular file on the selected OS, for tests on other platforms. */
  fileExists?: (path: string) => boolean;
}

function isExecutableFile(path: string, windows: boolean): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!windows) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const direct = new Set(['.exe', '.com']);
const batch = new Set(['.cmd', '.bat']);

export function resolveClaudeSpawn(bin: string, args: string[], opts: ResolveSpawnOptions = {}): SpawnPlan | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const windows = platform === 'win32';
  const executable = opts.fileExists ?? ((path: string) => isExecutableFile(path, windows));
  const path = envValue(env, 'PATH', platform);
  if (!windows) {
    const candidates = bin.includes('/') ? [posix.resolve(bin)]
      : (path ?? '/usr/bin:/bin').split(posix.delimiter).map(dir => posix.resolve(dir, bin));
    const command = candidates.find(executable);
    return command ? { command, args, shell: false } : null;
  }

  const explicit = /[\\/]/.test(bin) || /^[A-Za-z]:/.test(bin);
  const bases = explicit ? [win32.resolve(bin)] : (path ?? '').split(win32.delimiter)
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean).map(dir => win32.resolve(dir, bin));
  const ext = win32.extname(bin);
  const suffixes = ext ? [''] : (envValue(env, 'PATHEXT', platform) ?? '.COM;.EXE;.BAT;.CMD').split(';').map(s => s.trim());
  let shim: string | undefined;
  for (const base of bases) {
    for (const suffix of suffixes) {
      const kind = (ext || suffix).toLowerCase();
      if (!direct.has(kind) && !batch.has(kind)) continue;
      const command = base + suffix;
      if (!executable(command)) continue;
      if (direct.has(kind)) return { command, args, shell: false };
      shim ??= command;
    }
  }
  // In shell mode Node joins the command and argv into one line. Keep a shim's path with spaces a single word.
  return shim ? { command: '"' + shim + '"', args, shell: true } : null;
}
