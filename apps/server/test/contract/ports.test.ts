// One port rule for the server and the Vite dev plugin (review M13). Owner: supervisor.
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';
import { resolveApiPort, resolveWebPort } from '../../src/security/runtimePaths';
import { tempDir } from '../helpers/tmp';
import { serverEnv, startServerProcess, stopProcess, waitFor } from '../helpers/proc';

describe('port resolution', () => {
  it('SP_PORT, else the config file, else 4310 — identical for loadConfig (server) and resolveApiPort (Vite)', () => {
    const dir = tempDir();
    const file = join(dir, 'config.json');
    const none = { SP_CONFIG_PATH: join(dir, 'missing.json'), SP_DATA_DIR: dir };
    expect(resolveApiPort(none)).toBe(4310);
    expect(loadConfig(none)).toMatchObject({ port: 4310, portExplicit: false });
    expect(loadConfig({ ...none, SP_PORT: '4310' })).toMatchObject({ port: 4310, portExplicit: true });
    expect(resolveWebPort(none)).toBe(5173);
    writeFileSync(file, JSON.stringify({ port: 4311 }));
    const fromFile = { SP_CONFIG_PATH: file, SP_DATA_DIR: dir };
    expect(resolveApiPort(fromFile)).toBe(4311);
    expect(loadConfig(fromFile).port).toBe(4311);
    expect(loadConfig(fromFile).portExplicit).toBe(true);
    writeFileSync(file, JSON.stringify({ port: 4310 }));
    expect(loadConfig(fromFile)).toMatchObject({ port: 4310, portExplicit: true });
    const fromEnv = { ...fromFile, SP_PORT: '4444', SP_WEB_PORT: '5222' };
    expect(resolveApiPort(fromEnv)).toBe(4444);
    expect(loadConfig(fromEnv)).toMatchObject({ port: 4444, webPort: 5222 });
  });

  it('rejects ports that are not integers in 1024–65535', () => {
    const dir = tempDir();
    const env = { SP_CONFIG_PATH: join(dir, 'missing.json') };
    expect(() => resolveApiPort({ ...env, SP_PORT: '80' })).toThrow(/SP_PORT/);
    expect(() => resolveApiPort({ ...env, SP_PORT: 'abc' })).toThrow(/SP_PORT/);
    expect(() => resolveWebPort({ SP_WEB_PORT: '70000' })).toThrow(/SP_WEB_PORT/);
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ port: 'x' }));
    expect(() => resolveApiPort({ SP_CONFIG_PATH: file })).toThrow(/port in/);
  });
});

it('binds an available fallback, advertises its real URL and serves the API with the matching Host, Origin and token', async () => {
  const root = tempDir('sp-default-port-');
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  try {
    const taken = (occupied.address() as AddressInfo).port;
    // Only this child's socket arguments are translated. Exercise real EADDRINUSE and listen events without
    // connecting to or claiming the normal user's ports, even when several copies of this test run together.
    const preload = join(root, 'loopback-ports.mjs');
    writeFileSync(preload, `
      import { Server } from 'node:net';
      const listen = Server.prototype.listen;
      Server.prototype.listen = function (port, ...args) {
        if (port === 4310) return listen.call(this, ${taken}, ...args);
        if (port !== 4312) throw Error('unexpected fallback candidate ' + port);
        return listen.call(this, 0, ...args);
      };
    `);
    const env = serverEnv(root, 'data', taken, 'dev');
    const srv = startServerProcess({ ...env, SP_PORT: undefined, SP_WEB_PORT: '4311', NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
    await waitFor(() => srv.output().includes('listening on') || srv.child.exitCode !== null, 'default port fallback');
    const url = /port 4310 busy — using (http:\/\/127\.0\.0\.1:(\d+))\//.exec(srv.output());
    expect(url, srv.output()).not.toBeNull();
    const [, origin, port] = url!;
    expect(srv.output()).toContain('listening on ' + origin);
    const tokenFile = join(env.XDG_RUNTIME_DIR!, 'study_paper', 'token.' + port);
    const token = readFileSync(tokenFile, 'utf8');
    const pidFile = join(env.SP_DATA_DIR!, 'run', 'server.pid');
    const endpointFile = join(env.SP_DATA_DIR!, 'run', 'dev-endpoint.json');
    expect(readFileSync(pidFile, 'utf8')).toBe(String(srv.child.pid));
    expect(JSON.parse(readFileSync(endpointFile, 'utf8'))).toMatchObject({ pid: srv.child.pid, port: Number(port) });
    const headers = { Origin: origin!, 'X-SP-Token': token };
    const status = await fetch(origin + '/api/health', { headers });
    expect(status.status).toBe(200);
    await status.arrayBuffer();
    const wrong = await fetch(origin + '/api/health', { headers: { ...headers, Origin: 'http://127.0.0.1:4310' } });
    expect(wrong.status).toBe(403);
    await wrong.arrayBuffer();
    await stopProcess(srv.child);
    expect(await srv.exit).toBe(0);
    expect(existsSync(tokenFile)).toBe(false);
    expect(existsSync(pidFile)).toBe(false);
    expect(existsSync(endpointFile)).toBe(false);
  } finally {
    await new Promise<void>(resolve => occupied.close(() => resolve()));
  }
}, 40_000);
