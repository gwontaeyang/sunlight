import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '../../src/byok/credentials';
import { assertPrivateCredentialAcl, CredentialAclError } from '../../src/security/winAcl';
import { startTestServer } from '../helpers/server';
import { tempDir } from '../helpers/tmp';

const testKey = () => 'sk-ant-api03-' + randomBytes(32).toString('hex');
const current = 'S-1-5-21-1-2-3-1001';
const rule = (sid: string) => ({ type: 'AccessAllowed', sid });
const safe = { current, owner: current, rules: [rule(current), rule('S-1-5-18'), rule('S-1-5-32-544')] };

describe('credential DACL readback', () => {
  it('accepts the user, SYSTEM, and administrators', () => {
    expect(() => assertPrivateCredentialAcl(JSON.stringify(safe))).not.toThrow();
  });
  it.each([
    ['missing response', ''], ['invalid JSON', 'OK'], ['null DACL', JSON.stringify({ ...safe, rules: null })],
    ['empty DACL', JSON.stringify({ ...safe, rules: [] })],
    ['foreign owner', JSON.stringify({ ...safe, owner: 'S-1-1-0' })],
    ['Everyone', JSON.stringify({ ...safe, rules: [...safe.rules, rule('S-1-1-0')] })],
    ['inherited Users', JSON.stringify({ ...safe, rules: [...safe.rules, { ...rule('S-1-5-32-545'), inherited: true }] })],
    ['unrecognised ACE', JSON.stringify({ ...safe, rules: [{ type: 'AccessAllowedCallback', sid: current }] })],
  ])('refuses unverified permissions (%s)', (_name, proof) => {
    expect(() => assertPrivateCredentialAcl(proof)).toThrow(CredentialAclError);
  });
});

describe('Windows credential storage contract with injected DACL inspection', () => {
  it('does not inspect or create a missing secrets directory on startup or on keyless reads', () => {
    const dir = join(tempDir(), 'secrets');
    const inspect = vi.fn();
    const store = new CredentialStore(dir, inspect);
    store.recoverTemps();
    expect(store.read()).toBeNull();
    expect(existsSync(dir)).toBe(false);
    mkdirSync(dir, { mode: 0o700 });
    expect(store.status().keyConfigured).toBe(false);
    expect(inspect).not.toHaveBeenCalled();
  });

  it('verifies the directory, empty temporary file and installed file in order on first save', () => {
    const dir = join(tempDir(), 'secrets');
    const target = join(dir, 'anthropic.json');
    const steps: string[] = [];
    const store = new CredentialStore(dir, (path, kind) => {
      if (kind === 'directory') {
        expect(path).toBe(dir);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        steps.push('directory');
      } else if (path === target) {
        expect(statSync(path).size).toBeGreaterThan(0);
        steps.push('installed');
      } else {
        expect(statSync(path).size).toBe(0);
        steps.push('empty');
      }
    });
    store.change(testKey());
    expect(steps).toEqual(['directory', 'empty', 'installed']);
    // The rename can change directory timestamps, but the installed file was already verified.
    expect(store.status().keyConfigured).toBe(true);
    expect(steps.filter(step => step === 'installed')).toHaveLength(1);
  });

  it('reuses only stable proofs and rechecks the file and directory independently after metadata changes', () => {
    const dir = tempDir();
    const target = join(dir, 'anthropic.json');
    const inspect = vi.fn();
    const store = new CredentialStore(dir, inspect);
    const first = store.change(testKey());
    expect(store.status()).toEqual(first);
    inspect.mockClear();
    expect(store.status()).toEqual(first);
    expect(inspect).not.toHaveBeenCalled();
    utimesSync(target, 1, 1);
    expect(store.status()).toEqual(first);
    expect(inspect.mock.calls).toEqual([[target, 'file']]);
    inspect.mockClear();
    utimesSync(dir, 2, 2);
    expect(store.status()).toEqual(first);
    expect(inspect.mock.calls).toEqual([[dir, 'directory']]);
  });

  it('does not cache a failed check or trust a file that changed during inspection', () => {
    const dir = tempDir();
    const target = join(dir, 'anthropic.json');
    const first = new CredentialStore(dir, () => {}).change(testKey());
    let attempts = 0;
    const store = new CredentialStore(dir, (path) => {
      if (path !== target) return;
      if (++attempts === 1) throw new CredentialAclError();
      if (attempts === 2) utimesSync(target, 3, 3);
    });
    expect(() => store.read()).toThrow(CredentialAclError);
    expect(() => store.read()).toThrow(CredentialAclError);
    expect(store.status()).toEqual(first);
    expect(store.status()).toEqual(first);
    expect(attempts).toBe(3);
  });

  it.each(['directory', 'empty file', 'installed file'] as const)('refuses to persist a key when it cannot verify the %s', phase => {
    const dir = tempDir();
    const target = join(dir, 'anthropic.json');
    let checkedTempSize: number | undefined;
    const store = new CredentialStore(dir, (path, kind) => {
      if (path !== target && kind === 'file') checkedTempSize = statSync(path).size;
      if ((phase === 'directory' && kind === 'directory') || (phase === 'empty file' && kind === 'file' && path !== target) ||
          (phase === 'installed file' && path === target)) throw new CredentialAclError();
    });
    expect(() => store.change(testKey())).toThrow(CredentialAclError);
    expect(checkedTempSize).toBe(phase === 'directory' ? undefined : 0);
    expect(readdirSync(dir)).toEqual([]);
    expect(store.status().keyConfigured).toBe(false);
    expect(() => store.recoverTemps()).not.toThrow();
  });

  it('refuses to read an existing key on loss of permission evidence; a later failed pre-write check preserves it', () => {
    const dir = join(tempDir(), 'secrets');
    mkdirSync(dir, { mode: 0o700 });
    const target = join(dir, 'anthropic.json');
    let reject: 'none' | 'existing' | 'temp' = 'none';
    const store = new CredentialStore(dir, (path, kind) => {
      if (kind === 'file' && ((reject === 'existing' && path === target) || (reject === 'temp' && path !== target))) throw new CredentialAclError();
    });
    const first = store.change(testKey());
    expect(first.keyConfigured).toBe(true);
    reject = 'existing';
    utimesSync(target, 1, 1); // Simulate the NTFS metadata change on loss of permissions.
    expect(() => store.read()).toThrow(CredentialAclError);
    expect(store.status().keyConfigured).toBe(false);
    reject = 'temp';
    expect(() => store.change(testKey())).toThrow(CredentialAclError);
    expect(store.status()).toEqual(first);
    expect(existsSync(target)).toBe(true);
    reject = 'none';
    expect(store.change(null).keyConfigured).toBe(false);
  });

  it('returns an actionable, redacted HTTP error while the library stays available', async () => {
    const server = await startTestServer({ env: 'prod' });
    const key = testKey();
    const inaccessible = new CredentialStore(tempDir(), () => { throw new CredentialAclError(); });
    const save = vi.spyOn(server.deps.backends.provider.credentials, 'change').mockImplementation(key => inaccessible.change(key));
    try {
      const headers = { 'X-SP-Token': server.token, 'Content-Type': 'application/json' };
      const put = await server.req('/api/settings/secret', { method: 'PUT', headers, body: JSON.stringify({ key }) });
      expect(put.status).toBe(503);
      expect(JSON.parse(put.text).error).toMatchObject({ code: 'credential_storage_unavailable', message: expect.stringContaining('permissions') });
      expect(put.text).not.toContain(key);
      expect((await server.req('/api/papers', { headers })).status).toBe(200);
    } finally {
      save.mockRestore();
      await server.close();
    }
  });
});
