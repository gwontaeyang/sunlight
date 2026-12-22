// Shared by the Settings preflight, version check and the model runner. Resolve the same regular file in the
// launcher's environment before the child changes to its private working directory. No subprocess is started here.
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { envKey, envValue } from '../security/platform';
import { childEnv } from '../security/subscriptionEnv';

export interface SpawnPlan {
  command: string;
  args: string[];
  shell: false;
  batch?: { shim: string; argv: string };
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

// The program launched by the shim parses a Windows command line. Quote even empty arguments,
// doubling backslashes before a literal quote or the closing delimiter.
function quoteArg(arg: string): string {
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

export function claudeSpawnOptions(plan: SpawnPlan, source: NodeJS.ProcessEnv = process.env) {
  const env = childEnv(source);
  if (!plan.batch) return { shell: plan.shell, env };
  const { shim, argv } = plan.batch;
  // cmd silently ignores oversized environment variables. Leave room for the shim's executable
  // and script paths on the expanded line, and fail before starting a partially configured CLI.
  if (argv.length + shim.length + 512 > 8191) throw new Error('Claude arguments exceed the batch limit. Use claude.exe.');
  for (const key of Object.keys(env)) {
    if (['COMSPEC', 'SUNLIGHT_CLI_SHIM', 'SUNLIGHT_CLI_ARGV'].includes(envKey(key, 'win32'))) delete env[key];
  }
  Object.assign(env, { ComSpec: plan.command, SUNLIGHT_CLI_SHIM: shim, SUNLIGHT_CLI_ARGV: argv });
  return { shell: plan.shell, env, windowsHide: true, windowsVerbatimArguments: true };
}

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
  if (!shim) return null;
  // npm shims assign SET dp0=%~dp0 without quotes. Parsing that directory as commands or
  // expanding !name! can run a different script. A native image, if present, already won above.
  if (/[!&^]/.test(win32.dirname(shim))) return null;
  const root = envValue(env, 'SystemRoot', platform) ?? process.env.SystemRoot;
  if (!root || !win32.isAbsolute(root)) return null;
  // Keep /c entirely constant. Delayed expansion inserts the shim path after cmd parses operators.
  // The paired carets defer !SUNLIGHT_CLI_ARGV! one more pass: only the shim's %* forwarding
  // line expands it, after %, quotes, newlines and command separators can affect shell syntax.
  return {
    command: win32.join(root, 'System32', 'cmd.exe'), shell: false,
    args: ['/d', '/s', '/v:on', '/c', '""!SUNLIGHT_CLI_SHIM!" ^^!SUNLIGHT_CLI_ARGV^^!"'],
    batch: { shim, argv: args.map(quoteArg).join(' ') },
  };
}
