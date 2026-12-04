import { once } from 'node:events';
import type { ServerType } from '@hono/node-server';
import type { AppConfig } from './config';
import { FALLBACK_PORT_COUNT } from './security/runtimePaths';

/** Keep the winning socket open. A separate port probe would race other servers between the probe and listen. */
export async function bindApiPort(server: ServerType, config: Pick<AppConfig, 'host' | 'port' | 'portExplicit' | 'env' | 'webPort'>): Promise<number> {
  const first = config.port;
  const last = config.portExplicit ? first : Math.min(first + FALLBACK_PORT_COUNT, 65535);
  for (let port = first; port <= last; port++) {
    // In dev, Vite may be starting in parallel and has its own strict port.
    if (!config.portExplicit && config.env === 'dev' && port === config.webPort) continue;
    try {
      server.listen(port, config.host);
      await once(server, 'listening');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
      if (config.portExplicit) throw new Error(`port ${port} is already in use; free it or set SP_PORT to another port (EADDRINUSE)`);
      continue;
    }
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('could not determine the bound API port');
    return address.port;
  }
  throw new Error(`no available API port in ${first}–${last}; free a port or set SP_PORT to another port (EADDRINUSE)`);
}
