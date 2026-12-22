import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { meetsMinimumMajor, versionMajor } from '../../../../scripts/lib/nodeVersion.mjs';
import { REPO_ROOT } from '../helpers/proc';
import { tempDir } from '../helpers/tmp';

const pin = readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
const major = Number(pin.split('.')[0]);
const windows = process.platform === 'win32';

it('derives the npm and lock engine floors from the recommended .nvmrc release', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
  expect(pkg.engines.node).toBe(`>=${major}`);
  expect(lock.packages[''].engines.node).toBe(`>=${major}`);
  expect(readFileSync(join(REPO_ROOT, '.npmrc'), 'utf8')).toMatch(/^engine-strict=true\s*$/m);
});

it.each(['README.md', 'README.ko.md'])('%s points installers at the recommendation and uses its major for any stated floor', file => {
  const readme = readFileSync(join(REPO_ROOT, file), 'utf8');
  const quickStart = readme.split(/^## /m)[1]!;
  expect(quickStart).toContain('[.nvmrc](.nvmrc)');
  for (const match of quickStart.matchAll(/\bnode(?:\.js)?\s+v?(\d+(?:\.\d+)*)/gi)) {
    expect([String(major), pin]).toContain(match[1]);
  }
});

it.each([
  ['v22.23.5', true], ['22.24.0', true], ['24.1.0', true],
  ['20.19.0', false], ['v21.7.0', false], ['unknown', false],
])('checks Node %s against minimum major 22', (version, ok) => {
  expect(meetsMinimumMajor(version, 22)).toBe(ok);
});
it('accepts a later npm major and rejects broken or too-old versions', () => {
  expect(meetsMinimumMajor('11.4.0', 10)).toBe(true);
  expect(meetsMinimumMajor('10.9.8', 10)).toBe(true);
  expect(meetsMinimumMajor('9.8.0', 10)).toBe(false);
  expect(versionMajor('lts/*')).toBeUndefined();
});

it.each(['77', '77.8', '77.8.9'])('syncs only the root npm engine for recommendation %s and leaves matching manifests untouched', recommended => {
  const checkout = tempDir();
  const scripts = join(checkout, 'scripts');
  mkdirSync(join(scripts, 'lib'), { recursive: true });
  copyFileSync(join(REPO_ROOT, 'scripts/lib/nodeVersion.mjs'), join(scripts, 'lib/nodeVersion.mjs'));
  const script = join(scripts, 'sync-node-engine.mjs');
  copyFileSync(join(REPO_ROOT, 'scripts/sync-node-engine.mjs'), script);
  const pkg = { name: 'fixture', engines: { node: '1.0.0', npm: '10' } };
  const lock = { packages: { '': { ...pkg }, 'node_modules/example': { engines: { node: '>=18' } } } };
  const files = [join(checkout, 'package.json'), join(checkout, 'package-lock.json')];
  writeFileSync(files[0]!, JSON.stringify(pkg));
  writeFileSync(files[1]!, JSON.stringify(lock));
  writeFileSync(join(checkout, '.nvmrc'), recommended + '\r\n');
  const sync = () => {
    const r = spawnSync(process.execPath, [script], { cwd: scripts, encoding: 'utf8', timeout: 10_000 });
    if (r.error) throw r.error;
    expect(r.status, r.stderr).toBe(0);
  };
  sync();
  const expected = { ...pkg, engines: { node: '>=77', npm: '10' } };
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
  if (windows) copyFileSync(join(REPO_ROOT, 'start.cmd'), join(checkout, 'start.cmd'));
  writeFileSync(join(checkout, '.nvmrc'), nvmrc);
  writeFileSync(join(bin, windows ? 'node.cmd' : 'node'), windows
    ? '@echo off\r\necho v%TEST_NODE_VERSION%\r\n'
    : '#!/bin/sh\nprintf "v%s\\n" "$TEST_NODE_VERSION"\n', { mode: 0o755 });
  writeFileSync(join(bin, windows ? 'npm.cmd' : 'npm'), windows
    ? '@echo off\r\n>>"%TEST_NPM_CALLS%" echo %*\r\n'
    : '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TEST_NPM_CALLS"\n', { mode: 0o755 });

  const env = { ...process.env, TEST_NODE_VERSION: installed, TEST_NPM_CALLS: calls };
  const pathKey = Object.keys(process.env).find(k => windows ? k.toUpperCase() === 'PATH' : k === 'PATH') ?? 'PATH';
  const args = windows ? ['/d', '/c', 'start.cmd'] : [join(checkout, script)];
  const r = spawnSync(windows ? 'cmd.exe' : 'bash', args, {
    cwd: windows ? checkout : cwd, env: { ...env, [pathKey]: bin + delimiter + (process.env[pathKey] ?? '') },
    encoding: 'utf8', timeout: 10_000, input: '\r\n', // dismiss start.cmd's pause on failure
  });
  if (r.error) throw r.error;
  return { status: r.status, output: r.stdout + r.stderr, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split(/\r?\n/) : [] };
}

it.each([[pin, pin], ['77.8.9', '77.0.0'], ['77', '78.0.0'], ['22.23.5', '22.24.0'], ['22.23.5', '24.1.0']])('reads recommendation %s including CRLF, and proceeds to npm for installed Node %s', (recommended, installed) => {
  const r = launch(recommended + '\r\n', installed);
  expect(r.status, r.output).toBe(0);
  expect(r.calls.filter(args => args !== '--version')).toEqual(['ci', 'run build', 'run start:user -- --user-data']);
});

it.each([`${major - 2}.14.0`, `${major - 1}.7.0`])('rejects installed Node %s before npm', installed => {
  const r = launch(pin + '\n', installed);
  expect(r.status).toBe(1);
  expect(r.output).toContain(`Node.js ${major} or later`);
  expect(r.output).toContain(`recommended v${pin}`);
  expect(r.output).toContain(installed);
  expect(r.calls).toEqual([]);
});

it('refuses an invalid .nvmrc before npm', () => {
  const r = launch('lts/*\n', pin);
  expect(r.status).toBe(1);
  expect(r.output).toContain('.nvmrc');
  expect(r.calls).toEqual([]);
});
