// Private, per-library discovery for Vite when the server chose its own port.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHolderAlive, type LockInfo } from '../instanceLock';
import { FALLBACK_PORT_COUNT } from './runtimePaths';

const endpointFile = (dataDir: string) => join(dataDir, 'run', 'dev-endpoint.json');

/** Called under the data-directory lock, after the dev token is ready. */
export function publishDevEndpoint(dataDir: string, port: number, owner: LockInfo): void {
  const file = endpointFile(dataDir);
  const tmp = `${file}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  try {
    writeFileSync(tmp, JSON.stringify({ port, pid: owner.pid, acquiredAt: owner.acquiredAt }), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function removeDevEndpoint(dataDir: string): void {
  rmSync(endpointFile(dataDir), { force: true });
}

/** The global token directory can contain other libraries. Only follow our own active server. */
export function activeDevPort(dataDir: string, preferredPort: number): number | null {
  try {
    const endpoint = JSON.parse(readFileSync(endpointFile(dataDir), 'utf8'));
    if (!Number.isInteger(endpoint.port) || endpoint.port < preferredPort || endpoint.port > preferredPort + FALLBACK_PORT_COUNT) return null;
    const owner: LockInfo = JSON.parse(readFileSync(join(dataDir, 'run', 'instance.lock'), 'utf8'));
    if (owner.role !== 'server' || !Number.isInteger(owner.pid) || owner.pid <= 0 ||
      owner.pid !== endpoint.pid || owner.acquiredAt !== endpoint.acquiredAt || !isHolderAlive(owner)) return null;
    return endpoint.port;
  } catch {
    return null; // Backend not ready, restarting, or its last discovery file is stale.
  }
}
