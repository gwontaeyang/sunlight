import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ClaudeCliAdapter } from '../../src/llm/claudeCli';
import { tempDir } from '../helpers/tmp';
import { alive, collect, LONG_TIMEOUTS, makeRequest } from './fakeCli';

describe.skipIf(process.platform !== 'win32')('Windows CLI process tree', () => {
  it.each(['cancelled', 'first_content_timeout', 'health timeout'] as const)('%s stops the shim and its descendants', async reason => {
    const dir = tempDir('sp-cli-tree-');
    const claudeBin = join(dir, 'fixture.cmd');
    const record = join(dir, 'pids.json');
    writeFileSync(claudeBin, '@echo off\r\n"%TEST_NODE%" "%~dp0probe.cjs" %*\r\n');
    // cmd.exe → fake CLI → worker. The worker deliberately does not hold the CLI pipes open:
    // receiving 'close' from the launcher alone is not evidence that the whole tree has stopped.
    writeFileSync(join(dir, 'probe.cjs'), `
      const fs = require('node:fs');
      const { join } = require('node:path');
      setTimeout(() => process.exit(1), 30000);
      setInterval(() => { if (fs.existsSync(join(__dirname, 'stop'))) process.exit(0); }, 50);
      if (process.argv[2] !== '--worker') {
        const worker = require('node:child_process').spawn(process.execPath, [__filename, '--worker'], { stdio: 'ignore', windowsHide: true });
        if (!worker.pid) process.exit(1);
        fs.writeFileSync(join(__dirname, 'pids.json'), JSON.stringify([process.ppid, process.pid, worker.pid]));
        process.stdin.resume();
        console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], apiKeySource: 'none' }));
      }
    `);
    const opts = { claudeBin, cwd: dir, env: { ...process.env, TEST_NODE: process.execPath } };
    const pids = () => JSON.parse(readFileSync(record, 'utf8')) as number[];
    try {
      if (reason === 'health timeout') {
        const health = await new ClaudeCliAdapter(opts).health();
        expect(health).toMatchObject({ cliFound: true, cliVersion: null, detail: 'claude --version timed out' });
      } else {
        const ac = new AbortController();
        const req = makeRequest({ signal: ac.signal, timeouts: { ...LONG_TIMEOUTS, firstContentMs: 300 } });
        const result = await collect(opts, req, event => {
          if (event.type === 'started' && reason === 'cancelled') ac.abort();
        });
        expect(result.events.map(e => e.type)).toEqual(['started', 'error']);
        expect(result.terminal).toMatchObject({ code: reason });
        expect(result.pids).toEqual([pids()[0]]);
      }
      expect(pids().map(alive)).toEqual([false, false, false]);
    } finally {
      // A failing assertion must not leave this fixture running or target a recycled PID.
      writeFileSync(join(dir, 'stop'), '');
      if (existsSync(record)) await vi.waitFor(() => expect(pids().some(alive)).toBe(false));
    }
  }, 20_000);
});
