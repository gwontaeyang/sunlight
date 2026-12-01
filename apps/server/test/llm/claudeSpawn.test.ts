// Windows PATH and PATHEXT discovery runs on any host using the executable-file probe.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveClaudeSpawn } from '../../src/llm/claudeSpawn';
import { ClaudeCliAdapter } from '../../src/llm/claudeCli';
import { startTestServer } from '../helpers/server';
import { tempDir } from '../helpers/tmp';
import { FAKE_CLAUDE, collect, makeRequest, writeScript } from './fakeCli';

const ARGS = ['-p', '--model', 'haiku', '--system-prompt', 'a multi line\nprompt with spaces'];
const existsIn = (present: string[]) => (p: string) => present.some(x => x.toLowerCase() === p.toLowerCase());

describe('resolveClaudeSpawn', () => {
  it('posix: a bare name and an explicit file run the same absolute executable without a shell', () => {
    const opts = { platform: 'linux' as const, env: { PATH: '/other:/opt/bin' }, fileExists: (p: string) => p === '/opt/bin/claude' };
    for (const bin of ['claude', '/opt/bin/claude']) {
      expect(resolveClaudeSpawn(bin, ARGS, opts)).toEqual({ command: '/opt/bin/claude', args: ARGS, shell: false });
    }
  });

  it('a directory and a data file are never reported as an executable on POSIX', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'directory'));
    writeFileSync(join(dir, 'data'), 'text', { mode: 0o600 });
    for (const name of ['directory', 'data']) {
      expect(resolveClaudeSpawn(name, ARGS, { platform: 'linux', env: { PATH: dir } })).toBeNull();
    }
  });

  it('win32: an explicit native path with spaces, with or without its suffix, runs directly', () => {
    const command = 'C:\\Program Files\\claude\\claude.exe';
    const opts = { platform: 'win32' as const, env: { PATHEXT: '.exe' }, fileExists: existsIn([command]) };
    for (const bin of [command, command.slice(0, -4)]) {
      expect(resolveClaudeSpawn(bin, ARGS, opts)).toEqual({ command, args: ARGS, shell: false });
    }
    expect(resolveClaudeSpawn('C:\\other\\claude.exe', ARGS, opts)).toBeNull();
  });

  it('win32: explicit .cmd and .bat shims get a quoted command path and keep the argv', () => {
    for (const ext of ['cmd', 'bat']) {
      const bin = 'C:\\npm tools\\claude.' + ext;
      expect(resolveClaudeSpawn(bin, ARGS, { platform: 'win32', fileExists: existsIn([bin]) }))
        .toEqual({ command: '"' + bin + '"', args: ARGS, shell: true });
    }
  });

  it('win32: a native image wins over an earlier shim in PATH, including a quoted directory', () => {
    const env = { PATH: 'C:\\npm;"C:\\Native Tools"', PATHEXT: '.CMD;.EXE' };
    const fileExists = existsIn(['C:\\npm\\claude.cmd', 'C:\\Native Tools\\claude.exe']);
    for (const name of ['claude', 'claude.EXE'])
      expect(resolveClaudeSpawn(name, ARGS, { platform: 'win32', env, fileExists }))
        .toEqual({ command: 'C:\\Native Tools\\claude.EXE', args: ARGS, shell: false });
  });

  it('win32: the first existing batch shim is used if no native image is available', () => {
    const env = { PATH: 'C:\\npm', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    const plan = resolveClaudeSpawn('claude', ARGS, { platform: 'win32', env, fileExists: existsIn(['C:\\npm\\claude.cmd']) });
    expect(plan).toEqual({ command: '"C:\\npm\\claude.CMD"', args: ARGS, shell: true });
  });

  it('win32: a missing name or unsupported suffix does not fall back to a shell search', () => {
    const opts = { platform: 'win32' as const, env: { PATH: 'C:\\empty', PATHEXT: '.JS;.EXE' }, fileExists: existsIn(['C:\\empty\\claude.js']) };
    expect(resolveClaudeSpawn('missing', ARGS, opts)).toBeNull();
    expect(resolveClaudeSpawn('claude', ARGS, opts)).toBeNull();
    expect(resolveClaudeSpawn('C:\\empty\\claude.js', ARGS, opts)).toBeNull();
  });

  it('win32: PATH and PATHEXT names ignore case; absent PATHEXT uses the native default', () => {
    const fileExists = existsIn(['C:\\tools\\claude.exe']);
    for (const env of [{ Path: 'C:\\tools' }, { PATH: undefined, path: 'C:\\tools', pAtHeXt: '.EXE' }]) {
      expect(resolveClaudeSpawn('claude', ARGS, { platform: 'win32', env, fileExists }))
        .toEqual({ command: 'C:\\tools\\claude.EXE', args: ARGS, shell: false });
    }
  });

  it('Settings and subscription selection recognize a Windows PATH containing only claude.exe', async () => {
    let installed = true;
    const cli = new ClaudeCliAdapter({
      claudeBin: 'claude', platform: 'win32', env: { Path: 'C:\\Program Files\\CLI', PathExt: '.EXE' },
      fileExists: path => installed && path === 'C:\\Program Files\\CLI\\claude.EXE',
    });
    const server = await startTestServer({ env: 'test', llm: cli });
    try {
      const settings = async () => {
        const r = await server.req('/api/settings', { headers: { 'X-SP-Token': server.token } });
        expect(r.status).toBe(200);
        return JSON.parse(r.text) as { aiAvailable: boolean };
      };
      expect((await settings()).aiAvailable).toBe(true);
      expect(server.deps.backends.select('chat').adapter).toBe(cli);
      installed = false;
      expect((await settings()).aiAvailable).toBe(false);
      expect(await cli.health()).toMatchObject({ cliFound: false, cliVersion: null });
      const event = await server.deps.backends.select('chat').adapter.run(makeRequest())[Symbol.asyncIterator]().next();
      expect(event.value).toMatchObject({ type: 'error', code: 'cli_missing' });
    } finally {
      await server.close();
    }
  });

  it('the version check and run use the executable from the supplied PATH after changing cwd', async () => {
    const dir = tempDir('sp-cli-path-');
    writeScript(dir, 'claude-test', 'if [ "$1" = "--version" ]; then echo 1.2.3; exit 0; fi\n' +
      `exec "${process.execPath}" "${FAKE_CLAUDE}" "$@"`);
    const opts = { claudeBin: 'claude-test', cwd: join(dir, 'private-cwd'), env: { ...process.env, PATH: dir, FAKE_CLAUDE_SCENARIO: 'ok' } };
    const cli = new ClaudeCliAdapter(opts);
    expect(cli.available()).toBe(true);
    expect(await cli.health()).toMatchObject({ cliFound: true, cliVersion: '1.2.3' });
    expect((await collect(opts, makeRequest())).terminal.type).toBe('result');
  });
});
