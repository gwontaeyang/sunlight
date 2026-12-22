import { rmSync } from 'node:fs';

export default function globalTeardown() {
  if (!process.env.SP_E2E_ROOT || process.env.SP_E2E_KEEP) return;
  try {
    rmSync(process.env.SP_E2E_ROOT, { recursive: true, force: true });
  } catch (e) {
    // Windows: the web servers still hold their SQLite files while this runs (EBUSY). Leave the temp tree.
    if (process.platform !== 'win32') throw e;
    console.warn(`[e2e] could not remove ${process.env.SP_E2E_ROOT}: ${(e as Error).message}`);
  }
}
