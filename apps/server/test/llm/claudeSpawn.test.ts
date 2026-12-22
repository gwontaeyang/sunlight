// Windows PATH and PATHEXT discovery runs on any host using the executable-file probe.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeSpawnOptions, resolveClaudeSpawn } from '../../src/llm/claudeSpawn';
import { buildArgs, ClaudeCliAdapter } from '../../src/llm/claudeCli';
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

  it('win32: the interpreter command never includes shim paths or argument data', () => {
    const env = { SystemRoot: 'C:\\Windows' };
    for (const ext of ['cmd', 'bat']) {
      const bin = 'C:\\npm tools\\claude.' + ext;
      const opts = { platform: 'win32' as const, env, fileExists: existsIn([bin]) };
      const plan = resolveClaudeSpawn(bin, ARGS, opts)!;
      expect(plan.command).toBe('C:\\Windows\\System32\\cmd.exe');
      expect(plan.args.join(' ')).not.toContain(bin);
      expect(plan.args).toEqual(resolveClaudeSpawn(bin, ['--version'], opts)!.args);
      const launch = claudeSpawnOptions(plan, { ...env, COMSPEC: 'fake', sunlight_cli_argv: 'wrong', ANTHROPIC_API_KEY: 'secret' });
      expect(launch).toMatchObject({ windowsVerbatimArguments: true, shell: false, env: {
        ComSpec: plan.command, SUNLIGHT_CLI_SHIM: bin, SUNLIGHT_CLI_ARGV: '"-p" "--model" "haiku" "--system-prompt" "a multi line\nprompt with spaces"',
      } });
      expect(Object.keys(launch.env)).not.toContain('sunlight_cli_argv');
      expect(Object.keys(launch.env)).not.toContain('ANTHROPIC_API_KEY');
      expect(() => claudeSpawnOptions(resolveClaudeSpawn(bin, ['x'.repeat(8192)], opts)!, env)).toThrow(/batch limit/);
    }
  });

  it('win32: a native image wins over an earlier shim in PATH, including a quoted directory', () => {
    const env = { PATH: 'C:\\npm;"C:\\Native Tools"', PATHEXT: '.CMD;.EXE' };
    const fileExists = existsIn(['C:\\npm\\claude.cmd', 'C:\\Native Tools\\claude.exe']);
    for (const name of ['claude', 'claude.EXE'])
      expect(resolveClaudeSpawn(name, ARGS, { platform: 'win32', env, fileExists }))
        .toEqual({ command: 'C:\\Native Tools\\claude.EXE', args: ARGS, shell: false });
  });

  it('win32: refuses directories that npm shims reinterpret in SET dp0, without blocking native images', () => {
    for (const dir of ['!name!', 'R&D', 'a^b']) {
      const bin = 'C:\\' + dir + '\\claude';
      const opts = { platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows' }, fileExists: existsIn([bin + '.cmd', bin + '.exe']) };
      expect(resolveClaudeSpawn(bin + '.cmd', ARGS, opts)).toBeNull();
      expect(resolveClaudeSpawn(bin, ARGS, opts)?.command).toBe(bin + '.EXE');
    }
  });

  it('win32: the first existing batch shim is used if no native image is available', () => {
    const env = { PATH: 'C:\\npm', PATHEXT: '.COM;.EXE;.BAT;.CMD', SystemRoot: 'C:\\Windows' };
    const plan = resolveClaudeSpawn('claude', ARGS, { platform: 'win32', env, fileExists: existsIn(['C:\\npm\\claude.cmd']) });
    expect(plan).toMatchObject({ batch: { shim: 'C:\\npm\\claude.CMD' }, shell: false });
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

  it.runIf(process.platform === 'win32').each(['cmd', 'bat'])('win32: .%s forwards argv literally and keeps user text on stdin', async ext => {
    const dir = tempDir('sp-cli 한글 ');
    const bin = join(dir, 'test & cli.' + ext);
    const record = join(dir, 'record.json');
    // Exercise both a simple shim and the forwarding line used by npm-generated shims.
    const prefix = ext === 'cmd' ? 'setlocal\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ' : '';
    writeFileSync(bin, '@echo off\r\n' + prefix + '"%TEST_NODE%" "%TEST_CLI%" %*\r\n');
    const env = {
      ...process.env, TEST_NODE: process.execPath, TEST_CLI: FAKE_CLAUDE, FAKE_CLAUDE_RECORD: record,
      sunlight_cli_shim: 'wrong', sunlight_cli_argv: 'wrong', ANTHROPIC_API_KEY: 'secret',
    };
    const req = makeRequest({
      system: '한글\t two  words\n%PATH% !PATH! ^ & | < > ( )\r\n" & echo BAD>injected.txt & echo " \\\\" tail\\',
      jsonSchema: { type: 'object', properties: { title: { type: 'string', description: 'a "quote" & a \\ path' } } },
    });
    const result = await collect({ claudeBin: bin, cwd: dir, env }, req);
    expect(existsSync(join(dir, 'injected.txt'))).toBe(false);
    expect(result.terminal.type).toBe('result');
    const rec = JSON.parse(readFileSync(record, 'utf8'));
    expect(rec.argv).toEqual(buildArgs(req));
    expect(rec.stdin).toContain('USER-SECRET-SELECTION');
    expect(rec.envKeys).not.toContain('ANTHROPIC_API_KEY');
  });

  it('the version check and run use the executable from the supplied PATH after changing cwd', async () => {
    const dir = tempDir('sp-cli-path-');
    if (process.platform === 'win32') {
      writeFileSync(join(dir, 'claude-test.cmd'), '@echo off\r\n"%TEST_NODE%" "%~dp0version.cjs" %*\r\n');
      writeFileSync(join(dir, 'version.cjs'), "if (process.argv[2] === '--version') console.log('1.2.3'); else import(require('node:url').pathToFileURL(process.env.TEST_CLI));");
    } else {
      writeScript(dir, 'claude-test', 'if [ "$1" = "--version" ]; then echo 1.2.3; exit 0; fi\n' +
        `exec "${process.execPath}" "${FAKE_CLAUDE}" "$@"`);
    }
    const opts = { claudeBin: 'claude-test', cwd: join(dir, 'private-cwd'), env: {
      ...process.env, PATH: dir, TEST_NODE: process.execPath, TEST_CLI: FAKE_CLAUDE, FAKE_CLAUDE_SCENARIO: 'ok',
    } };
    const cli = new ClaudeCliAdapter(opts);
    expect(cli.available()).toBe(true);
    expect(await cli.health()).toMatchObject({ cliFound: true, cliVersion: '1.2.3' });
    expect((await collect(opts, makeRequest())).terminal.type).toBe('result');
  });
});
