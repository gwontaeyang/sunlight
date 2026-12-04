// Environment check: Node, npm, better-sqlite3 (load + online backup), claude CLI.
// Usage: npm run doctor  (exit code 1 when any check fails)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { resolveClaudeSpawn } from '../apps/server/src/llm/claudeSpawn';
import { childEnv } from '../apps/server/src/security/subscriptionEnv';
import { meetsMinimumMajor, versionMajor } from './lib/nodeVersion.mjs';

const recommendedNode = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trimEnd().replace(/^v/, '');
const requiredNodeMajor = versionMajor(recommendedNode);
if (requiredNodeMajor === undefined) throw new Error('Expected a numeric Node.js release or major in .nvmrc.');
const REQUIRED_NPM_MAJOR = 10;
type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

add('node', meetsMinimumMajor(process.version, requiredNodeMajor), `found ${process.version}; requires Node ≥${requiredNodeMajor}; recommended v${recommendedNode}`);

function npmVersion(): string | null {
  const ua = process.env.npm_config_user_agent ?? '';
  const m = /\bnpm\/(\d+\.\d+\.\d+)/.exec(ua);
  if (m) return m[1];
  try {
    return execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}
const npmV = npmVersion();
add('npm', !!npmV && meetsMinimumMajor(npmV, REQUIRED_NPM_MAJOR), `${npmV ?? 'not found'} (requires npm ≥${REQUIRED_NPM_MAJOR})`);

const require = createRequire(join(process.cwd(), 'apps/server/package.json'));
const dir = mkdtempSync(join(tmpdir(), 'sp-doctor-'));
try {
  const Database = require('better-sqlite3');
  const db = new Database(join(dir, 'a.sqlite'));
  db.pragma('journal_mode = WAL');
  db.exec('create table t(x integer); insert into t values (42);');
  await db.backup(join(dir, 'b.sqlite'));
  db.close();
  const b = new Database(join(dir, 'b.sqlite'), { readonly: true });
  const row = b.prepare('select x from t').get() as { x: number } | undefined;
  const integrity = b.pragma('integrity_check', { simple: true });
  const version = (b.prepare('select sqlite_version() as v').get() as { v: string }).v;
  b.close();
  add('better-sqlite3', row?.x === 42 && integrity === 'ok', `load + backup() ok, sqlite ${version}`);
} catch (e) {
  add('better-sqlite3', false, String(e));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// Verified platform. Dependency install scripts are disabled (.npmrc ignore-scripts): native packages must ship
// a prebuilt binary for the platform, which has only been checked here.
const platform = `${process.platform}-${process.arch}`;
add('platform', true, platform === 'linux-x64' ? `${platform} (verified on glibc)` : `${platform} needs verification; native binding checks below run on this machine`);
for (const mod of ['lightningcss', 'esbuild']) {
  try {
    const m = createRequire(join(process.cwd(), 'package.json'))(mod) as { version?: string };
    add(mod, true, `native binding loads${m.version ? ` (${m.version})` : ''}`);
  } catch (e) {
    add(mod, false, `native binding failed to load: ${(e as Error).message.split('\n')[0]}`);
  }
}

const claudeBin = process.env.SP_CLAUDE_BIN ?? 'claude';
if (process.env.SP_LLM === 'mock') add('claude', true, 'optional in API or mock mode');
else try {
  const plan = resolveClaudeSpawn(claudeBin, ['--version']);
  if (!plan) throw new Error('Claude Code is not installed');
  const v = execFileSync(plan.command, plan.args, { encoding: 'utf8', timeout: 20_000, shell: plan.shell, env: childEnv(process.env) }).trim();
  add('claude', /\d+\.\d+\.\d+/.test(v), v + ' (optional for API key users)');
} catch (e) {
  add('claude', true, 'optional for Anthropic API key users; install Claude Code for subscription mode');
}

for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'}  ${c.name.padEnd(15)} ${c.detail}`);
if (checks.some((c) => !c.ok)) {
  console.error('doctor: some checks failed');
  process.exit(1);
}
