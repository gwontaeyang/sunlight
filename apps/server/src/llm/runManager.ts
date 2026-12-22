// Run owner (PLAN 2.3, 2.4; runContract.ts rules 1–6). Owner B.
//
// A run = one llm_calls row + (for message tasks) one assistant message, driven through queue.ts and the
// adapter. Routes start runs with runTask(); the run persists its own terminal state and keeps an in-memory
// event log that any number of subscribers replay (rule 3). Finished handles stay in memory for a bounded time
// (HANDLE_RETENTION); after that a repeated clientRequestId is answered from the DB (run.accepted + terminal).
//
// M2 (PLAN_M2 3.4, runContract rules 1, 1a, 4):
// - The result goes to a SINK chosen from the task: message (M1 behaviour), card (notation / assumptions / summary —
//   the `generating` paper_cards row = run.accepted.artifactId) or suggestion (glossary_define — the adopted output is
//   stored on the run row, llm_calls.resultRaw). prepare (parse, validate, match) runs outside the transaction; the
//   sink's commit / fail run inside the ONE terminal transaction, re-checking that the owner still exists; run.done is
//   emitted only after that commit stored the result. The commit says `stored` or `owner_deleted`: a result whose owner
//   went meanwhile is not stored, its rows end `cancelled` + errorCode result_deleted (usage kept) and the terminal is
//   run.error{result_deleted}. A result that arrives after a cancel request ends like the cancel path (B-CX-2).
// - SP-Blocks repair: an output that fails validateBlocks gets ONE repair call in the same run and queue slot — same
//   prefix, the original <task> block plus <previous_output trust="model"> and <validation_errors trust="app">
//   (formatBlockError lines only). It has its own llm_calls row (clientRequestId NULL, parentRunId); the parent row stays
//   `running` until the run's terminal transaction. totalMs covers the whole run once: with less than
//   repairMinRemainingMs(task) (contracts, S-1: min(120 s, totalMs / 2)) left after the first call the run ends
//   parse_failed; the repair call's deadline is what is left. A second invalid output → parse_failed.
// - effort = resolveEffort(task, { deep }) once per run (llm_calls.effort, the adapter request and run.started).
// - Replays decide "result gone" from the DB for every sink (owner row missing, paper missing or tombstoned, suggestion
//   not usable per resultRetention.suggestionAvailable) → result_deleted; a replaced result → superseded. A finished
//   run still kept in memory is checked the same way before its in-memory log is used, and a run still running is
//   attached only while its paper is not tombstoned and its owner row exists (else result_deleted — B-CX-1).
//
// This file owns the runs in memory: start, attach, cancel, evict. The rest is in runIdentity.ts (same request?),
// runExecute.ts (queue → adapter → repair), runStore.ts (check and store a result) and runReplay.ts (answers from the DB).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { isPdfOnlyUpload, type Citation } from '@study-paper/shared/contracts/domain';
import { DEFAULT_CONCURRENCY, QUEUE_TIMEOUT_MS, resolveEffort, resolveModel, type TaskId } from '@study-paper/shared/contracts/tasks';
import type { Db } from '../db/client';
import { llmCalls, messages, paperCards, papers } from '../db/schema';
import { HttpError } from '../deps';
import { overviewPending } from '../overview/store';
import { studyPathPending } from '../studyPath/store';
import { cardAlive } from '../study/paperCards';
import { readCitations as readOwnerCitations } from './citationStore';
import { ClaudeCliAdapter } from './claudeCli';
import { RunQueue } from './queue';
import type { CancelResult, RunHandle, RunProbe, RunRegistry, RunStartRows, RunTaskInput, RunTx } from './runContract';
import { createRunExecutor } from './runExecute';
import { comparePayload, comparePayloadWith, payloadHash } from './runIdentity';
import { createRunReplay, type CallRow } from './runReplay';
import { RESULT_DELETED, RunLog, sinkOfStart, type Run, type RunManagerDeps } from './runState';
import { createRunStore } from './runStore';
import { PROMPT_VERSION } from './systemPrompt';

export { PROMPT_VERSION, SYSTEM_PROMPT, SYSTEM_SHA256 } from './systemPrompt';
export { comparePayload, legacyPayloadHash, payloadHash, PAYLOAD_HASH_V2 } from './runIdentity';
export { CACHE_EXPECTED_WINDOW_MS } from './runStore';
export type { RunManagerDeps, SinkKind } from './runState';
/** Finished handles kept in memory: at most `max`, each for at most `ms`. */
export const HANDLE_RETENTION = { max: 200, ms: 10 * 60_000 } as const;

export type { RunStartRows } from './runContract';
export type Tx = RunTx;
/** @deprecated same as RunTaskInput (startRows is part of the contract now). */
export type RunTaskRequest = RunTaskInput;

// resolveModel/resolveEffort live in contracts/tasks.ts (PLAN_M2 D12 — one place); re-exported for existing callers.
export { resolveEffort, resolveModel } from '@study-paper/shared/contracts/tasks';

function isUniqueViolation(e: unknown): boolean {
  for (let x = e as { code?: string; cause?: unknown } | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if (x.code === 'SQLITE_CONSTRAINT_UNIQUE' || x.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return true;
  }
  return false;
}

/** Read-only look at the in-memory runs (tests). */
export interface RunInspector {
  /** The input a live or retained run still holds (undefined once evicted). */
  heldInput(runId: string): Readonly<RunTaskInput> | undefined;
}

export function createRunManager(deps: RunManagerDeps): { runTask: (input: RunTaskRequest) => RunHandle; runs: RunRegistry; queue: RunQueue; inspect: RunInspector } {
  const { db } = deps;
  const log = deps.log ?? ((m: string) => console.warn(`[llm] ${m}`));
  const retention = deps.retention ?? HANDLE_RETENTION;
  const queue = new RunQueue(deps.concurrency ?? DEFAULT_CONCURRENCY, deps.queueTimeouts ?? QUEUE_TIMEOUT_MS);
  if (deps.adapter instanceof ClaudeCliAdapter) deps.adapter.useCwdIfUnset(deps.paths.claudeCwd);

  const runs = new Map<string, Run>(); // live + retained
  const byClient = new Map<string, string>(); // clientRequestId → runId (same lifetime as `runs`)
  const active = new Set<Run>();
  const retained: string[] = [];

  const abortAll = () => {
    for (const r of active) r.abort.abort();
  };
  deps.lifecycle?.signal.addEventListener('abort', abortAll);
  deps.lifecycle?.register({
    name: 'llm-runs',
    active: () => active.size,
    drain: async () => {
      abortAll();
      await Promise.allSettled([...active].map((r) => r.done));
    },
  });

  const handleOf = (r: Run, attached: boolean): RunHandle => ({ runId: r.runId, attached, subscribe: () => r.log.subscribe(), cancel: () => r.abort.abort(), done: r.done });

  const evict = (runId: string) => {
    const r = runs.get(runId);
    if (!r || active.has(r)) return;
    runs.delete(runId);
    if (byClient.get(r.clientRequestId) === runId) byClient.delete(r.clientRequestId);
    const i = retained.indexOf(runId);
    if (i >= 0) retained.splice(i, 1);
  };
  const retain = (r: Run) => {
    retained.push(r.runId);
    while (retained.length > retention.max) evict(retained[0]!);
    setTimeout(() => evict(r.runId), retention.ms).unref();
  };

  const { paperAlive, outcomeOf, acceptedOf, replayFromDb, staticHandle, ownerStillThere } = createRunReplay(db, (runId) => {
    const live = runs.get(runId);
    return live && (live.input.inputs.term ?? null);
  });
  const store = createRunStore(db, evict);
  const { messageOwnerAlive, persistError } = store;
  const execute = createRunExecutor(deps, queue, store, log);

  /**
   * The handle for an existing run (after the payload comparison). A run still running → its log only while its paper
   * is not tombstoned and its owner row (message / card) exists; otherwise run.accepted + run.error{result_deleted}
   * without opening the log, so nothing streamed before a deletion reaches a new subscriber (B-CX-1, Codex M-M2-1 —
   * PLAN_M2 3.4 "tombstone = no result" extended to running runs). A finished run kept in memory → its log only while
   * its result still exists (else the DB replay — a resend right after a deletion answers like one after an eviction).
   * "Still running" = active AND no terminal yet: a run that wrote its terminal (result committed, parse_failed, …)
   * while its adapter iterator has not ended is finished — the same answer as once it leaves the active set (B-F2-02).
   */
  function existingHandle(live: Run | undefined, row: CallRow | undefined): RunHandle {
    if (live && active.has(live) && !live.terminal) {
      if (!liveResultGone(live)) return handleOf(live, true);
      const dbRow = db.select().from(llmCalls).where(eq(llmCalls.runId, live.runId)).get();
      return staticHandle(live.runId, [dbRow ? acceptedOf(dbRow) : { event: 'run.accepted', data: { runId: live.runId, task: live.input.task } }, RESULT_DELETED]);
    }
    const dbRow = row ?? db.select().from(llmCalls).where(eq(llmCalls.runId, live!.runId)).get();
    if (!dbRow) return handleOf(live!, true);
    if (live) {
      const o = outcomeOf(dbRow);
      if (o.kind === 'done' || (o.kind === 'error' && ownerStillThere(dbRow))) return handleOf(live, true);
    }
    return replayFromDb(dbRow);
  }
  /** A running run can no longer store its result: paper tombstoned or gone, or its message / card row deleted. */
  function liveResultGone(r: Run): boolean {
    if (r.sink === 'overview') return !overviewPending(db, r.input.paperId, r.runId);
    if (r.sink === 'study_path') return !studyPathPending(db, r.input.paperId, r.runId);
    if (r.sink === 'card') return r.artifactId === null || !cardAlive(db, r.artifactId);
    if (r.sink === 'message' && r.messageId !== null) return !messageOwnerAlive(db, r);
    return !paperAlive(r.input.paperId);
  }

  function conflictOr(rel: 'same' | 'legacy' | 'different', runId: string, attach: () => RunHandle): RunHandle {
    if (rel === 'legacy') {
      throw new HttpError(409, 'conflict', 'this request id was stored by an older server version and cannot be re-attached safely; open the thread to see its result, or send the request again (a new id)', { reason: 'payload_version', runId });
    }
    if (rel === 'different') throw new HttpError(409, 'conflict', 'clientRequestId was already used for a different request');
    return attach();
  }

  /**
   * runContract rule 1a (S): the same comparison as lookupExisting, from a body-only probe. probe.paperId absent →
   * the stored paperId; NULL there (the paper row was deleted for good) → no comparison is possible (the stored hash
   * covers the paper id), and the answer is the row state like every other replay (PLAN_M2 9절 60 · 67(c), Codex
   * m-M2-R2-1): a cancelled row → run.error{cancelled}, an ok row → result_deleted (its paper is gone), never its text.
   */
  function findExisting(probe: RunProbe): RunHandle | null {
    const rid = byClient.get(probe.clientRequestId);
    const live = rid ? runs.get(rid) : undefined;
    const row = live ? undefined : db.select().from(llmCalls).where(eq(llmCalls.clientRequestId, probe.clientRequestId)).get();
    if (!live && !row) return null;
    const storedPaperId = live ? live.input.paperId : row!.paperId;
    const storedTask = (live ? live.input.task : row!.task) as TaskId;
    const runId = live ? live.runId : row!.runId;
    const paperId = probe.paperId !== undefined ? probe.paperId : storedPaperId;
    if (paperId === null && probe.paperId === undefined) return existingHandle(live, row);
    const asInput = (task: TaskId, inputs: Record<string, string | undefined>): RunTaskInput => ({
      task,
      clientRequestId: probe.clientRequestId,
      paperId,
      ...(probe.threadId !== undefined ? { threadId: probe.threadId } : {}),
      inputs,
      identity: probe.identity,
      ...(probe.imagePngBase64 !== undefined ? { imagePngBase64: probe.imagePngBase64 } : {}),
    });
    const input = asInput(storedTask, {});
    const legacy = probe.legacy ? asInput(probe.legacy.task ?? storedTask, probe.legacy.inputs) : null;
    const rel = comparePayloadWith(live ? live.payloadHash : row!.payloadHash, input, legacy);
    return conflictOr(rel, runId, () => existingHandle(live, row));
  }

  function lookupExisting(input: RunTaskInput): RunHandle | null {
    const rid = byClient.get(input.clientRequestId);
    const live = rid ? runs.get(rid) : undefined;
    if (live) return conflictOr(comparePayload(live.payloadHash, input), live.runId, () => existingHandle(live, undefined));
    const row = db.select().from(llmCalls).where(eq(llmCalls.clientRequestId, input.clientRequestId)).get();
    if (row) return conflictOr(comparePayload(row.payloadHash, input), row.runId, () => existingHandle(undefined, row));
    return null;
  }

  const runTask = (input: RunTaskRequest): RunHandle => {
    const hash = payloadHash(input);
    const existing = lookupExisting(input);
    if (existing) return existing;

    const runId = randomUUID();
    if (input.task === 'equation_deep' && input.paperId) {
      const owner = db.select({ source: papers.source, structureSource: papers.structureSource }).from(papers).where(eq(papers.id, input.paperId)).get();
      if (owner && isPdfOnlyUpload(owner.source, owner.structureSource)) throw new HttpError(400, 'validation', 'uploaded PDFs have no indexed LaTeX equations');
    }
    const selection = deps.backends?.select(input.task);
    const model = selection?.model ?? resolveModel(input.task);
    // The one effort decision of this run (PLAN_M2 D12): row, adapter request and run.started use this value.
    const effort = resolveEffort(input.task, { deep: input.deep === true });
    let rows: ReturnType<RunStartRows['insert']> = {};
    try {
      db.transaction((tx) => {
        rows = input.startRows?.insert(tx, runId) ?? {};
        tx.insert(llmCalls)
          .values({ runId, clientRequestId: input.clientRequestId, payloadHash: hash, ...(selection?.columns ?? { executionMode: deps.adapter.mode }), task: input.task, paperId: input.paperId, threadId: rows.threadId ?? input.threadId ?? null, model, effort, promptVersion: PROMPT_VERSION, status: 'queued', acceptedAt: Date.now() })
          .run();
        const messageId = rows.messageId ?? input.messageId;
        if (messageId) tx.update(messages).set({ llmCallId: runId }).where(eq(messages.id, messageId)).run();
        if (sinkOfStart(input.task, rows.artifactId) === 'card') tx.update(paperCards).set({ llmCallId: runId }).where(eq(paperCards.id, rows.artifactId!)).run();
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = lookupExisting(input);
        if (again) return again;
        throw new HttpError(409, 'conflict', 'clientRequestId was already used');
      }
      throw e;
    }

    let resolveDone!: () => void;
    const run: Run = {
      runId,
      clientRequestId: input.clientRequestId,
      payloadHash: hash,
      input,
      selection,
      sink: sinkOfStart(input.task, rows.artifactId),
      threadId: rows.threadId ?? input.threadId ?? null,
      messageId: rows.messageId ?? input.messageId ?? null,
      artifactId: rows.artifactId ?? null,
      extraInputs: rows.extraInputs ?? {},
      ...(rows.pageHint !== undefined ? { pageHint: rows.pageHint } : {}),
      replaces: rows.replaces ?? [],
      discardOnFailure: rows.discardOnFailure ?? [],
      repairRunId: null,
      log: new RunLog(),
      abort: new AbortController(),
      done: new Promise<void>((r) => (resolveDone = r)),
      terminal: false,
    };
    runs.set(runId, run);
    byClient.set(run.clientRequestId, runId);
    active.add(run);
    run.log.push({ event: 'run.accepted', data: { runId, task: input.task, ...(run.threadId ? { threadId: run.threadId } : {}), ...(run.messageId ? { messageId: run.messageId } : {}), ...(run.artifactId ? { artifactId: run.artifactId } : {}) } });
    if (deps.lifecycle?.stopping) run.abort.abort(); // accepted during shutdown: ends `cancelled` without a child

    const rotated = () => run.abort.abort();
    selection?.rotation?.addEventListener('abort', rotated, { once: true });
    if (selection?.rotation?.aborted) rotated();
    void execute(run, model, effort)
      .catch((e: unknown) => {
        // execute() handles its own failures; this only guards the "exactly one terminal event" rule.
        log(`run ${run.runId}: unexpected ${(e as Error).stack ?? String(e)}`);
        if (run.terminal) return;
        run.terminal = true;
        try {
          persistError(run, 'cli_error', 'internal error', (e as Error).message, '');
        } catch {
          /* DB unavailable: startupRecovery marks the row interrupted */
        }
        run.log.push({ event: 'run.error', data: { code: 'cli_error', message: 'internal error', retryable: true } });
      })
      .finally(() => {
        selection?.rotation?.removeEventListener('abort', rotated);
        delete run.selection;
        active.delete(run);
        run.log.close();
        // A retained finished run keeps only what a replay or a payload comparison reads (payloadHash, task, paperId,
        // inputs.term): the PNG of a capture or a re-attached stored capture (up to ~5.6 MB of base64 each) goes now
        // (review B-R1-10).
        if (run.input.imagePngBase64 !== undefined || run.input.storedImagePngBase64 !== undefined) {
          const { imagePngBase64: _image, storedImagePngBase64: _stored, ...kept } = run.input;
          run.input = kept;
        }
        retain(run);
        resolveDone();
      });
    return handleOf(run, false);
  };

  const status: RunRegistry['status'] = (runId) => db.select({ status: llmCalls.status }).from(llmCalls).where(eq(llmCalls.runId, runId)).get()?.status ?? null;
  const registry: RunRegistry = {
    findExisting,
    get: (runId) => {
      const r = runs.get(runId);
      return r ? handleOf(r, false) : null;
    },
    status,
    cancel: (runId): CancelResult => {
      const r = runs.get(runId);
      if (r && active.has(r) && !r.terminal) {
        r.abort.abort();
        return 'cancelled';
      }
      return status(runId) === null ? 'unknown' : 'already_terminal';
    },
  };
  return { runTask, runs: registry, queue, inspect: { heldInput: (runId) => runs.get(runId)?.input } };
}

/** Stored citations of one message (ordinal order), as the Citation DTO (citationStore.readCitations for messages). */
export function readCitations(db: Db, messageId: string): Citation[] {
  return readOwnerCitations(db, 'message', messageId);
}
