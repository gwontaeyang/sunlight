import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { expect, it, vi } from 'vitest';
import { spDevSecurity } from '../../../web/vite.config';
import { acquireInstanceLock } from '../../src/instanceLock';
import { dataPaths } from '../../src/paths';
import { activeDevPort, publishDevEndpoint, removeDevEndpoint } from '../../src/security/devEndpoint';
import { writeRuntimeTokenFile } from '../../src/security/token';
import { tempDir } from '../helpers/tmp';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  if (!server.listening) return;
  const closing = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closing;
}

it('Vite follows the bound backend for both its HTML token and API, only while that library owns it', async () => {
  const root = tempDir();
  const dataDir = join(root, 'data');
  vi.stubEnv('SP_DATA_DIR', dataDir);
  vi.stubEnv('XDG_RUNTIME_DIR', join(root, 'runtime'));
  const lock = acquireInstanceLock(dataPaths(dataDir).lockFile, 'server');
  const upstream = createServer((req, res) => res.end(JSON.stringify({ host: req.headers.host, token: req.headers['x-sp-token'] })));
  const web = createServer();
  let vite: Awaited<ReturnType<typeof createViteServer>> | undefined;
  try {
    const port = await listen(upstream);
    const preferred = port - 1; // Exercise the same fallback rules using OS-assigned ports.
    const webPort = await listen(web);
    const origin = `http://127.0.0.1:${webPort}`;
    const site = join(root, 'site');
    mkdirSync(site);
    writeFileSync(join(site, 'index.html'), '<!doctype html><html><head></head><body>Library</body></html>');
    vite = await createViteServer({
      root: site, configFile: false, logLevel: 'silent',
      plugins: [spDevSecurity({ port: preferred, explicit: false }, webPort)],
      server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true },
    });
    web.on('request', vite.middlewares);
    const query = () => fetch(origin + '/api/health', { headers: { 'x-sp-token': 'active-token' } });
    writeRuntimeTokenFile(preferred, 'other-library');
    expect((await query()).status).toBe(503);

    writeRuntimeTokenFile(port, 'active-token');
    publishDevEndpoint(dataDir, port, lock.info);
    const html = await fetch(origin);
    expect(html.headers.get('cache-control')).toBe('no-store');
    expect(await html.text()).toMatch(/name="sp-token" content="active-token"/);
    expect(await (await query()).json()).toEqual({ host: `127.0.0.1:${port}`, token: 'active-token' });

    publishDevEndpoint(dataDir, port + 100, lock.info);
    expect(activeDevPort(dataDir, preferred)).toBeNull();
    publishDevEndpoint(dataDir, port, { ...lock.info, acquiredAt: lock.info.acquiredAt - 1 });
    expect((await query()).status).toBe(503);
    removeDevEndpoint(dataDir);
    expect(await (await fetch(origin)).text()).toMatch(/name="sp-token" content=""/);
  } finally {
    try {
      await vite?.close();
      await Promise.all([close(web), close(upstream)]);
    } finally {
      lock.release();
      vi.unstubAllEnvs();
    }
  }
});
