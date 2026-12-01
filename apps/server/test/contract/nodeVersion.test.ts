import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { REPO_ROOT } from '../helpers/proc';
import { tempDir } from '../helpers/tmp';

const pin = readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
const windows = process.platform === 'win32';

it('pins the npm engine and lock metadata to the exact .nvmrc release', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
  expect(pkg.engines.node).toBe(pin);
  expect(lock.packages[''].engines.node).toBe(pin);
  expect(readFileSync(join(REPO_ROOT, '.npmrc'), 'utf8')).toMatch(/^engine-strict=true\s*$/m);
});

it.each(['README.md', 'README.ko.md'])('%s points installers at the pin instead of naming a separate Node version', file => {
  const readme = readFileSync(join(REPO_ROOT, file), 'utf8');
  const quickStart = readme.split(/^## /m)[1]!;
  expect(quickStart).toContain('[.nvmrc](.nvmrc)');
  expect(quickStart).not.toMatch(/\bnode(?:\.js)?\s+v?\d+/i);
});

it('syncs only the root npm engine on a pin change and leaves matching manifests untouched', () => {
  const checkout = tempDir();
  const scripts = join(checkout, 'scripts');
  mkdirSync(scripts);
  const script = join(scripts, 'sync-node-engine.mjs');
  copyFileSync(join(REPO_ROOT, 'scripts/sync-node-engine.mjs'), script);
  const pkg = { name: 'fixture', engines: { node: '1.0.0', npm: '10' } };
  const lock = { packages: { '': { ...pkg }, 'node_modules/example': { engines: { node: '>=18' } } } };
  const files = [join(checkout, 'package.json'), join(checkout, 'package-lock.json')];
  writeFileSync(files[0]!, JSON.stringify(pkg));
  writeFileSync(files[1]!, JSON.stringify(lock));
  writeFileSync(join(checkout, '.nvmrc'), '77.8.9\r\n');
  const sync = () => {
    const r = spawnSync(process.execPath, [script], { cwd: scripts, encoding: 'utf8', timeout: 10_000 });
    if (r.error) throw r.error;
    expect(r.status, r.stderr).toBe(0);
  };
  sync();
  const expected = { ...pkg, engines: { node: '77.8.9', npm: '10' } };
  expect(JSON.parse(readFileSync(files[0]!, 'utf8'))).toEqual(expected);
  expect(JSON.parse(readFileSync(files[1]!, 'utf8'))).toEqual({ packages: { ...lock.packages, '': expected } });
  for (const file of files) utimesSync(file, 1, 1);
  sync();
  for (const file of files) expect(statSync(file).mtimeMs).toBe(1000);
});

// Invoke the native first-run launcher. The stubs make npm calls observable without
// installing packages, building bundles or starting a server.
function launch(nvmrc: string, installed: string) {
  const cwd = tempDir();
  const checkout = join(cwd, 'sample checkout');
  const bin = join(cwd, 'bin');
  const calls = join(cwd, 'npm-calls');
  mkdirSync(checkout);
  mkdirSync(bin);
  const script = windows ? 'start.ps1' : 'start.sh';
  copyFileSync(join(REPO_ROOT, script), join(checkout, script));
  writeFileSync(join(checkout, '.nvmrc'), nvmrc);
  writeFileSync(join(bin, windows ? 'node.cmd' : 'node'), windows
    ? '@echo off\r\necho v%TEST_NODE_VERSION%\r\n'
    : '#!/bin/sh\nprintf "v%s\\n" "$TEST_NODE_VERSION"\n', { mode: 0o755 });
  writeFileSync(join(bin, windows ? 'npm.cmd' : 'npm'), windows
    ? '@echo off\r\n>>"%TEST_NPM_CALLS%" echo %*\r\n'
    : '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TEST_NPM_CALLS"\n', { mode: 0o755 });

  const env = { ...process.env, TEST_NODE_VERSION: installed, TEST_NPM_CALLS: calls };
  const pathKey = Object.keys(process.env).find(k => windows ? k.toUpperCase() === 'PATH' : k === 'PATH') ?? 'PATH';
  const args = windows ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(checkout, script)] : [join(checkout, script)];
  const r = spawnSync(windows ? 'powershell.exe' : 'bash', args, {
    cwd, env: { ...env, [pathKey]: bin + delimiter + (process.env[pathKey] ?? '') }, encoding: 'utf8', timeout: 10_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, output: r.stdout + r.stderr, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split(/\r?\n/) : [] };
}

it.each([pin, '77.8.9'])('reads release %s from the checkout, including CRLF, and proceeds to npm', release => {
  const r = launch(release + '\r\n', release);
  expect(r.status, r.output).toBe(0);
  expect(r.calls.filter(args => args !== '--version')).toEqual(['ci', 'run build', 'run start:user -- --user-data']);
});

const [major, minor, patch] = pin.split('.').map(Number);
it.each([`${major}.${minor}.${patch! + 1}`, `${major! + 1}.0.0`])('rejects installed Node %s before npm', installed => {
  const r = launch(pin + '\n', installed);
  expect(r.status).toBe(1);
  expect(r.output).toContain(pin);
  expect(r.output).toContain(installed);
  expect(r.calls).toEqual([]);
});

it('refuses an invalid .nvmrc before npm', () => {
  const r = launch('lts/*\n', pin);
  expect(r.status).toBe(1);
  expect(r.output).toContain('.nvmrc');
  expect(r.calls).toEqual([]);
});
