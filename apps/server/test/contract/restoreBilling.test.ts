import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { restore as restoreSnapshot, sha256File, snapshot } from '../../../../scripts/lib/dataSnapshot';
import { markSent, monthUsage, recoverReservations, reserve, settle } from '../../src/byok/billing';
import { API_MODELS, worstCharge, zeroCounts } from '../../src/byok/prices';
import { reconcileRestoreBilling } from '../../src/byok/restoreBilling';
import { readSettings, writeSettings } from '../../src/byok/settings';
import { openSqlite, type Sqlite } from '../../src/db/client';
import { migrateWithBackup } from '../../src/db/migrate';
import { restoreBackup } from '../../src/db/restore';
import { dataPaths, ensureDataDirs, type DataPaths } from '../../src/paths';
import { startupRecovery } from '../../src/startupRecovery';
import { m1MigrationsFolder } from '../helpers/migrations';
import { tempDir } from '../helpers/tmp';

const opus = API_MODELS.opus;
const limit = 'llm.monthlyLimitMicroUsd';
async function library(root: string) {
  const paths = dataPaths(join(root, 'library'));
  ensureDataDirs(paths);
  const db = openSqlite(paths.dbFile);
  await migrateWithBackup(db, paths);
  writeSettings(db, { [limit]: 30_000_000 });
  return { paths, db };
}

function addPdf(db: Sqlite, paths: DataPaths, id: string) {
  const file = join(paths.paperDir(id), 'paper.pdf');
  mkdirSync(paths.paperDir(id));
  writeFileSync(file, '%PDF-1.4\n' + id);
  db.prepare("INSERT INTO papers (id,source,title,ingestStatus,createdAt,updatedAt) VALUES (?,'upload',?,'done',1,1)").run(id, id);
  const payload = readFileSync(file);
  db.prepare("INSERT INTO files (id,paperId,kind,relPath,sha256,bytes,mime,createdAt) VALUES (?,?,'pdf',?,?,?,'application/pdf',1)")
    .run(id, id, 'papers/' + id + '/paper.pdf', sha256File(file), payload.length);
  return { file, sha: sha256File(file) };
}

it.each(['backup', 'snapshot'] as const)('%s restore and undo preserve paid calls, a tightened cap and the corresponding PDF bytes', async kind => {
  const root = tempDir();
  const { paths, db } = await library(root);
  const first = addPdf(db, paths, 'first');
  reserve(db, 'same-call', opus, 'key-generation', 'message');
  markSent(db, 'same-call');
  const backup = join(root, kind);
  if (kind === 'backup') await db.backup(backup);
  db.close();
  if (kind === 'snapshot') await snapshot({ data: paths.root, out: backup });

  const recent = openSqlite(paths.dbFile);
  settle(recent, 'same-call', opus, { ...zeroCounts(), input: 300_000 }, true);
  writeSettings(recent, { [limit]: 9_000_000 });
  const later = addPdf(recent, paths, 'later');
  recent.close();

  let undo: string;
  if (kind === 'backup') {
    const result = await restoreBackup(paths, backup, 1);
    undo = join(result.movedTo, basename(paths.dbFile));
  } else {
    const result = await restoreSnapshot({ data: paths.root, snapshot: backup }, { now: () => 1 });
    undo = join(root, 'before-restore');
    await snapshot({ data: result.aside!, out: undo });
  }
  const restored = openSqlite(paths.dbFile);
  startupRecovery(restored, paths);
  recoverReservations(restored);
  expect(sha256File(first.file)).toBe(first.sha);
  expect(existsSync(later.file)).toBe(false);
  expect(monthUsage(restored)).toMatchObject({ spentMicroUsd: 1_200_000, heldMicroUsd: 0, apiCalls: 1 });
  expect(readSettings(restored)[limit]).toBe(9_000_000);
  expect(() => reserve(restored, 'blocked', opus, 'key-generation', 'message')).toThrow('budget_exhausted');
  // Another cheaper, genuinely new call took place after rolling back. Undo has to preserve that one too.
  reserve(restored, 'after-rollback', API_MODELS.haiku, 'key-generation', 'message');
  markSent(restored, 'after-rollback');
  settle(restored, 'after-rollback', API_MODELS.haiku, { ...zeroCounts(), input: 10_000 }, true);
  restored.close();

  if (kind === 'backup') await restoreBackup(paths, undo, 2);
  else await restoreSnapshot({ data: paths.root, snapshot: undo }, { now: () => 2 });
  const back = openSqlite(paths.dbFile);
  startupRecovery(back, paths);
  recoverReservations(back);
  expect(monthUsage(back)).toMatchObject({ spentMicroUsd: 1_201_000, heldMicroUsd: 0, apiCalls: 2 });
  expect(readSettings(back)[limit]).toBe(9_000_000);
  expect(sha256File(first.file)).toBe(first.sha);
  expect(sha256File(later.file)).toBe(later.sha);
  back.close();
});

it('restores outstanding holds from both histories once, while genuinely unsent reservations release at startup', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  const target = join(root, 'staged.sqlite');
  reserve(db, 'shared', opus, 'g', 'message');
  await db.backup(target);
  markSent(db, 'shared');
  settle(db, 'shared', opus, { ...zeroCounts(), input: 100 }, false);
  reserve(db, 'live-only', opus, 'g', 'message');
  markSent(db, 'live-only');
  reserve(db, 'never-sent', opus, 'g', 'message');
  writeSettings(db, { [limit]: null });
  db.close();
  const saved = openSqlite(target);
  reserve(saved, 'snapshot-only', API_MODELS.haiku, 'g', 'message');
  markSent(saved, 'snapshot-only');
  saved.close();

  reconcileRestoreBilling(paths.dbFile, target);
  reconcileRestoreBilling(paths.dbFile, target);
  const staged = openSqlite(target);
  recoverReservations(staged);
  expect(staged.prepare('SELECT callId,status FROM api_charges ORDER BY callId').all()).toEqual([
    { callId: 'live-only', status: 'partial' }, { callId: 'never-sent', status: 'released' },
    { callId: 'shared', status: 'partial' }, { callId: 'snapshot-only', status: 'partial' },
  ]);
  const { heldMicroUsd, spentMicroUsd } = monthUsage(staged);
  expect(spentMicroUsd).toBe(400);
  expect(heldMicroUsd + spentMicroUsd).toBe(2 * worstCharge(opus) + worstCharge(API_MODELS.haiku));
  expect(readSettings(staged)[limit]).toBeNull();
  staged.close();
});

it('refuses conflicting final receipts before swapping the active library', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  reserve(db, 'shared', opus, 'g', 'message');
  markSent(db, 'shared');
  const file = join(root, 'backup.sqlite');
  await db.backup(file);
  settle(db, 'shared', opus, { ...zeroCounts(), input: 200 }, true);
  db.close();
  const other = openSqlite(file);
  settle(other, 'shared', opus, { ...zeroCounts(), input: 100 }, true);
  other.close();
  await expect(restoreBackup(paths, file)).rejects.toThrow(/incompatible receipts/);
  const kept = openSqlite(paths.dbFile);
  expect(monthUsage(kept).spentMicroUsd).toBe(800);
  kept.close();
});

it('keeps historical migration history intact, refusing a paid ledger until an older backup is migrated', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  reserve(db, 'billed', opus, 'g', 'message');
  markSent(db, 'billed');
  settle(db, 'billed', opus, { ...zeroCounts(), input: 100 }, true);
  db.close();
  const old = join(root, 'old.sqlite');
  const legacy = openSqlite(old);
  await migrateWithBackup(legacy, { backupsDir: paths.backupsDir, migrationsFolder: m1MigrationsFolder(root) });
  legacy.close();
  expect(() => reconcileRestoreBilling(paths.dbFile, old)).toThrow(/migrate a copy/);
  const updated = openSqlite(old);
  expect(updated.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({ n: 2 });
  await migrateWithBackup(updated, paths);
  updated.close();
  reconcileRestoreBilling(paths.dbFile, old);
  const after = openSqlite(old);
  expect(monthUsage(after).spentMicroUsd).toBe(400);
  after.close();
});

it('reconciles a stopped library whose most recent paid call is still in its WAL', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  const target = join(root, 'staged.sqlite');
  await db.backup(target);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.pragma('wal_autocheckpoint = 0');
  reserve(db, 'paid', opus, 'g', 'message');
  markSent(db, 'paid');
  settle(db, 'paid', opus, { ...zeroCounts(), input: 100 }, true);
  const stopped = join(root, 'stopped.sqlite');
  copyFileSync(paths.dbFile, stopped);
  copyFileSync(paths.dbFile + '-wal', stopped + '-wal');
  db.close();
  reconcileRestoreBilling(stopped, target);
  const got = openSqlite(target);
  expect(monthUsage(got).spentMicroUsd).toBe(400);
  got.close();
});

it('refuses a negative staging-only charge that would reduce the reconciled bill', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  const target = join(root, 'staged.sqlite');
  await db.backup(target);
  db.close();
  const saved = openSqlite(target);
  reserve(saved, 'bad', opus, 'g', 'message');
  saved.prepare("UPDATE api_charges SET spent=-1 WHERE callId='bad'").run();
  saved.close();
  expect(() => reconcileRestoreBilling(paths.dbFile, target)).toThrow(/invalid BYOK charge/);
});

it('restores into an empty library with its receipts intact and paid calls awaiting a new cap', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  reserve(db, 'before-backup', opus, 'g', 'message');
  markSent(db, 'before-backup');
  settle(db, 'before-backup', opus, { ...zeroCounts(), input: 100 }, true);
  const target = join(root, 'snapshot');
  db.close();
  await snapshot({ data: paths.root, out: target });
  const empty = join(root, 'empty');
  mkdirSync(empty);
  await restoreSnapshot({ data: empty, snapshot: target });
  const returned = openSqlite(dataPaths(empty).dbFile);
  expect(monthUsage(returned).spentMicroUsd).toBe(400);
  expect(readSettings(returned)[limit]).toBeNull();
  expect(() => reserve(returned, 'paid-call', opus, 'g', 'message')).toThrow('budget_exhausted');
  returned.close();
});

it('preserves an interrupted DB-only exchange until startup can recover its ledger and papers', async () => {
  const root = tempDir();
  const { paths, db } = await library(root);
  db.close();
  const good = join(root, 'snapshot');
  await snapshot({ data: paths.root, out: good });
  const journal = join(paths.dbDir, 'restore-pending.json');
  writeFileSync(journal, '{}');
  const refused = join(root, 'incomplete');
  await expect(snapshot({ data: paths.root, out: refused })).rejects.toThrow(/restore was interrupted/);
  await expect(restoreSnapshot({ data: paths.root, snapshot: good })).rejects.toThrow(/restore was interrupted/);
  expect(existsSync(refused)).toBe(false);
  expect(readFileSync(journal, 'utf8')).toBe('{}');
});
