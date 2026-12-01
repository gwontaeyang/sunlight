// A whole-library restore moves both the database and papers directory at once. Its
// journal and SQLite instance guard live in the parent, so neither moves with them.
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { APP_DATA_ENTRIES, findTreeLink } from '../security/dataTree';

const journalPath = (data: string) => join(dirname(data), `.${basename(data)}.snapshot-swap.json`);
const directoryId = z.string().regex(/^\d+:\d+$/);
const Journal = z.strictObject({
  version: z.literal(1), epoch: z.number().int().nonnegative(), original: directoryId, incoming: directoryId,
});

export function swapDirectories(data: string, epoch: number) {
  return { staging: `${data}.restore-${epoch}`, aside: `${data}-m2-aside-${epoch}` };
}

/** Do not swallow an I/O error at a rename boundary. Node cannot open directory handles for fsync on Windows. */
export function syncSnapshotDirectory(path: string): void {
  if (process.platform === 'win32') return;
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function identifyDirectory(path: string): string | null {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  if (!s.isDirectory() || !s.ino) throw new Error(`cannot identify snapshot restore directory: ${path}`);
  return `${s.dev}:${s.ino}`;
}

/** Caller holds the stable instance guard. Publish only a complete intent, before the first rename. */
export function beginSnapshotSwap(data: string, epoch: number): void {
  const { staging, aside } = swapDirectories(data, epoch);
  const file = journalPath(data);
  if (lstatSync(file, { throwIfNoEntry: false }) || identifyDirectory(aside) !== null)
    throw new Error(`snapshot restore is already pending at ${file} or ${aside}`);
  const journal = Journal.parse({ version: 1, epoch, original: identifyDirectory(data), incoming: identifyDirectory(staging) });
  if (journal.original === journal.incoming) throw new Error('snapshot restore directories must be distinct');
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(journal), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, file);
    syncSnapshotDirectory(dirname(data));
  } finally { rmSync(temp, { force: true }); }
}

/** Persist the completed installation or rollback before retiring its intent. */
export function finishSnapshotSwap(data: string): void {
  syncSnapshotDirectory(dirname(data));
  unlinkSync(journalPath(data));
  syncSnapshotDirectory(dirname(data));
}

/** Called with the OS guard held, before even creating data/run. Names can only be derived
 * from the locked library. Directory identities distinguish both sides of each atomic rename,
 * including a second crash during recovery; an unrelated directory is never overwritten. */
export function recoverSnapshotSwap(data: string): void {
  const file = journalPath(data);
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile() || st.nlink !== 1 || st.size > 1024) throw new Error(`invalid snapshot restore journal: ${file}`);
  const contents = readFileSync(file, 'utf8');
  let value: unknown;
  try { value = JSON.parse(contents); } catch { throw new Error(`invalid snapshot restore journal: ${file}`); }
  const parsed = Journal.safeParse(value);
  if (!parsed.success) throw new Error(`invalid snapshot restore journal: ${file}`);
  const { epoch, original, incoming } = parsed.data;
  if (original === incoming) throw new Error(`invalid snapshot restore journal: ${file}`);
  const { staging, aside } = swapDirectories(data, epoch);
  const live = identifyDirectory(data);
  const saved = identifyDirectory(aside);
  const next = identifyDirectory(staging);
  let retained: string | null = null;
  if (live === original && saved === null && (next === incoming || next === null)) {
    // Before rename 1 or after a completed rollback.
    retained = next === null ? null : staging;
  } else if (live === null && saved === original && next === incoming) {
    // Between renames: restore the last live library. Keep the candidate for inspection.
    if (findTreeLink(aside, APP_DATA_ENTRIES)) throw new Error(`cannot recover a linked snapshot restore tree: ${aside}`);
    renameSync(aside, data);
    retained = staging;
  } else if (live === incoming && saved === original && next === null) {
    // Rename 2 completed; the old library is still intact.
    retained = aside;
  } else {
    throw new Error(`ambiguous interrupted snapshot restore; inspect ${file}, ${data}, ${aside} and ${staging} before starting`);
  }
  finishSnapshotSwap(data);
  if (retained) console.warn(`Recovered interrupted snapshot restore at ${data}; additional copy retained at ${retained}`);
}
