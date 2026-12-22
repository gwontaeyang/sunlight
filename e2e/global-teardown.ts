import { rmSync } from 'node:fs';

export default function globalTeardown() {
  const root = process.env.SP_E2E_ROOT;
  if (!root || process.env.SP_E2E_KEEP) return;
  if (process.platform !== 'win32') return rmSync(root, { recursive: true, force: true });
  // Playwright stops webServer *after* global teardown. Wait until the runner exits so SQLite
  // no longer holds the databases. The exit callback must be synchronous.
  process.once('exit', () => {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch (e) {
      console.warn(`[e2e] could not remove ${root}: ${(e as Error).message}`);
    }
  });
}
