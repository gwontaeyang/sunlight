// The live checks (src/liveChecks/: spending limits while a release is being accepted) stay out of the product. Only
// liveCheckHook.ts may load them, on request, and every entry point that can reach Claude or the network asks it to.
// When the environment asks for the limits but nothing loaded them, calls are refused — never made without the limits.
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installLiveChecks, liveChecks, loadLiveChecks } from '../../src/liveCheckHook';
import type { LlmEvent } from '../../src/llm/adapter';
import { ClaudeCliAdapter } from '../../src/llm/claudeCli';
import { guardedFetch } from '../../src/security/network';
import { REPO_ROOT } from '../helpers/proc';
import { sourceFiles, stripComments } from '../helpers/sourceScan';
import { tempDir } from '../helpers/tmp';
import { makeRequest } from '../llm/fakeCli';

const scan = (dir: string) =>
  sourceFiles(join(REPO_ROOT, dir)).map((f) => ({ rel: relative(REPO_ROOT, f).split(sep).join('/'), code: stripComments(readFileSync(f, 'utf8')) }));

afterEach(() => {
  installLiveChecks(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('live checks stay out of the product', () => {
  it('product code names liveChecks/ once: the import on request in liveCheckHook.ts', () => {
    const users = scan('apps/server/src').filter((f) => !f.rel.includes('/liveChecks/') && /['"`][^'"`\n]*liveChecks\//.test(f.code));
    expect(users.map((f) => f.rel)).toEqual(['apps/server/src/liveCheckHook.ts']);
    expect(users[0]!.code.match(/liveChecks\//g)).toHaveLength(1);
    expect(users[0]!.code).toMatch(/if \(!liveChecksRequested\(\)\) return;\s*const \{ createLiveChecks \} = await import\('\.\/liveChecks\/checks'\);/);
  });

  it('the server and every script that can reach Claude or the network load them', () => {
    const entries = [...scan('scripts'), ...scan('apps/server/src').filter((f) => f.rel === 'apps/server/src/index.ts')].filter((f) => /new ClaudeCliAdapter\(|\bguardedFetch\(/.test(f.code));
    expect(entries.map((f) => f.rel).sort()).toEqual(['apps/server/src/index.ts', 'scripts/fetch-fixtures.ts', 'scripts/smoke-ingest.ts', 'scripts/smoke-live.ts']);
    for (const f of entries) expect(f.code, f.rel).toMatch(/await loadLiveChecks\(/);
  });

  it('normal use: nothing is loaded', async () => {
    await loadLiveChecks();
    expect(liveChecks()).toBeNull();
  });

  it.each([
    ['SP_LIVE_LEDGER', 'ledger'],
    ['SP_M3_CAMPAIGN', ''],
    ['SP_M3_PHASE', 'final'],
  ])('%s is set but nothing was loaded: no child and no request', async (name, value) => {
    vi.stubEnv(name, value);
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not be sent'));
    const pids: number[] = [];
    const events: LlmEvent[] = [];
    const adapter = new ClaudeCliAdapter({ claudeBin: process.execPath, cwd: tempDir(), onSpawn: (pid) => pids.push(pid) });
    for await (const e of adapter.run(makeRequest())) events.push(e);
    expect(events).toMatchObject([{ type: 'error', code: 'budget_exhausted' }]);
    expect(pids).toEqual([]);
    await expect(guardedFetch('https://arxiv.org/', {})).rejects.toThrow(/reservation/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('loaded on request: a ledger that does not exist refuses the spawn', async () => {
    vi.stubEnv('SP_LIVE_LEDGER', join(tempDir(), 'missing'));
    await loadLiveChecks();
    const spawn = vi.fn();
    expect(liveChecks()!.beginRun({ runId: 'r', task: 'chat', model: 'haiku' }).start(spawn)).toEqual({ ok: false, reason: 'no_caps' });
    expect(spawn).not.toHaveBeenCalled();
  });
});
