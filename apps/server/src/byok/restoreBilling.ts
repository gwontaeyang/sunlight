import Database from 'better-sqlite3';
import { rmSync, statSync } from 'node:fs';
import { openSqlite, type Sqlite } from '../db/client';
import { readSettings, writeSettings } from './settings';

const phases = ['reserved', 'released', 'sent', 'partial', 'settled'] as const;
type ChargeRow = {
  callId: string; month: string; model: string; generation: string; priceVersion: string; kind: 'message' | 'check';
  held: number; spent: number; status: typeof phases[number]; usageJson: string | null;
};
const fields = 'callId, month, model, generation, priceVersion, kind, held, spent, status, usageJson';
const exists = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;

function hasLedger(db: Sqlite): boolean {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='api_charges'").get()) return true;
  if (db.prepare("SELECT 1 FROM pragma_table_info('llm_calls') WHERE name='priceVersion'").get())
    throw new Error('BYOK charge ledger is missing from an API-enabled database');
  return false;
}

function validate(row: ChargeRow): void {
  if (!phases.includes(row.status) || (row.kind !== 'message' && row.kind !== 'check') ||
      !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(row.month) || !Number.isSafeInteger(row.spent) || row.spent < 0 ||
      !Number.isSafeInteger(row.held) || row.held < 0 || !Number.isSafeInteger(row.spent + row.held) ||
      (row.status === 'settled' && row.held !== 0) ||
      (row.status === 'released' && (row.held !== 0 || row.spent !== 0)) ||
      ((row.status === 'reserved' || row.status === 'sent') && row.spent !== 0))
    throw new Error('invalid BYOK charge ledger entry; restore refused');
}

/** A verified final receipt supersedes a provisional hold. Never turn a sent call back into an unsent one. */
function reconcileCall(staged: ChargeRow, live: ChargeRow): ChargeRow {
  const conflict = () => new Error('incompatible receipts for the same BYOK call; restore refused');
  if (staged.month !== live.month || staged.model !== live.model || staged.kind !== live.kind ||
      staged.generation !== live.generation || staged.priceVersion !== live.priceVersion) throw conflict();
  const latest = phases.indexOf(live.status) > phases.indexOf(staged.status) ? live : staged;
  if (latest.status === 'settled') {
    if (latest.spent < Math.max(staged.spent, live.spent) ||
        (live.status === 'settled' && staged.status === 'settled' && (live.spent !== staged.spent || live.usageJson !== staged.usageJson)))
      throw conflict();
    return latest;
  }
  if (latest.status === 'released') return latest; // only known states are released and/or never sent
  const liability = Math.max(live.spent + live.held, staged.spent + staged.held);
  const receipt = live.spent > staged.spent ? live : latest;
  if (latest.spent === receipt.spent && latest.spent + latest.held === liability) return latest;
  return { ...latest, spent: receipt.spent, held: liability - receipt.spent, usageJson: receipt.usageJson };
}

/** Only staging is writable. A missing current ledger cannot confirm the complete month's spending. */
function mergeLedgers(live: Sqlite | null, target: Sqlite): void {
  if (!hasLedger(target)) {
    if (live?.prepare('SELECT 1 FROM api_charges LIMIT 1').get())
      throw new Error('the backup predates BYOK and cannot retain the charge ledger; migrate a copy of the backup first');
    return;
  }
  target.transaction(() => {
    // Even a staging-only entry contributes to the sum. An invalid receipt must not
    // cancel out a legitimate charge carried forward from the live DB.
    for (const row of target.prepare(`SELECT ${fields} FROM api_charges`).iterate() as Iterable<ChargeRow>) validate(row);
    if (live) {
      const find = target.prepare(`SELECT ${fields} FROM api_charges WHERE callId=?`);
      const put = target.prepare(`INSERT INTO api_charges (${fields})
        VALUES (@callId,@month,@model,@generation,@priceVersion,@kind,@held,@spent,@status,@usageJson)
        ON CONFLICT (callId) DO UPDATE SET held=excluded.held, spent=excluded.spent, status=excluded.status, usageJson=excluded.usageJson`);
      for (const row of live.prepare(`SELECT ${fields} FROM api_charges`).iterate() as Iterable<ChargeRow>) {
        validate(row);
        const previous = find.get(row.callId) as ChargeRow | undefined;
        const merged = previous ? reconcileCall(previous, row) : row;
        if (merged !== previous) put.run(merged);
      }
    }
    // null disables paid messages. Restoring never raises a cap or authorises spending after loss of the live ledger.
    const key = 'llm.monthlyLimitMicroUsd';
    const liveCap = live ? readSettings(live)[key] : null;
    const targetCap = readSettings(target)[key];
    const safeCap = liveCap === null || targetCap === null ? null : Math.min(liveCap, targetCap);
    if (safeCap !== targetCap) writeSettings(target, { [key]: safeCap });
  }).immediate();
}

/**
 * Called with the live library locked and the restore source already copied to private staging.
 * Union every month by callId: switching to an older DB cannot rewind already invoiced calls.
 * Historical DBs keep their original migration history. If they cannot represent the outstanding
 * ledger, stop before the swap; the operator can migrate a copy of that backup and restore it.
 */
export function reconcileRestoreBilling(liveFile: string, stagedFile: string): void {
  const present = exists(liveFile);
  if (!present && ['-wal', '-journal'].some(s => (statSync(liveFile + s, { throwIfNoEntry: false })?.size ?? 0) > 0))
    throw new Error('BYOK charge ledger unavailable: live database missing with a nonempty sidecar');
  const newSidecars = ['-wal', '-shm'].map(s => liveFile + s).filter(f => !exists(f));
  const live = present ? openSqlite(liveFile, { readonly: true }) : null;
  try {
    // Do not change the staged journal mode merely to inspect it (unmodified snapshots stay byte-identical).
    const target = new Database(stagedFile, { fileMustExist: true });
    try {
      mergeLedgers(live && hasLedger(live) ? live : null, target);
    } finally {
      target.close();
    }
    if ((statSync(stagedFile + '-wal', { throwIfNoEntry: false })?.size ?? 0) !== 0)
      throw new Error('restored BYOK charges were not checkpointed; restore refused');
  } finally {
    live?.close();
    // A read-only WAL connection may create sidecars. Leave the original library byte-for-byte intact.
    for (const file of newSidecars) {
      const stat = statSync(file, { throwIfNoEntry: false });
      if (stat && (!file.endsWith('-wal') || stat.size === 0)) rmSync(file);
    }
  }
}
