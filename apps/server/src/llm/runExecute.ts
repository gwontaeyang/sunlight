// One run from the queue to its terminal event: paper context, the adapter call, and at most one repair call.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { formatBlockError } from '@study-paper/shared/contracts/blocks';
import { DEFAULT_TIMEOUTS, TASK_SPECS, repairMinRemainingMs, type Effort, type LlmErrorCode, type ModelAlias } from '@study-paper/shared/contracts/tasks';
import { reportedErrors } from '@study-paper/shared/markup/blockSchemas';
import { llmCalls, settings } from '../db/schema';
import { SELECTION_QUESTIONS_SCHEMA } from '../study/selectionQuestions';
import type { ContentBlock } from './adapter';
import { isRetryable, type CliErrorEvent, type CliResultEvent } from './claudeCli';
import { ContextError, loadPaperContext, prefixFingerprint } from './paperContext';
import { QueueError, type RunQueue, type Slot } from './queue';
import { RESULT_DELETED, type Run, type RunManagerDeps } from './runState';
import type { CommitOutcome, PrepareResult, RunStore } from './runStore';
import { PROMPT_VERSION, SYSTEM_PROMPT, SYSTEM_SHA256 } from './systemPrompt';
import { serializeTask, type RepairPart } from './taskSerialize';

export function createRunExecutor(deps: RunManagerDeps, queue: RunQueue, store: RunStore, log: (msg: string) => void) {
  const { db } = deps;
  const { prepare, persistError, recordCall, commitResult } = store;

  async function execute(run: Run, model: ModelAlias, effort: Effort): Promise<void> {
    const { input } = run;
    const spec = TASK_SPECS[input.task];
    let text = '';
    let slot: Slot | null = null;
    const fail = (code: LlmErrorCode, message: string, detail?: string) => {
      if (run.terminal) return;
      run.terminal = true;
      slot?.release();
      try {
        persistError(run, code, message, detail, text);
      } catch (e) {
        log(`run ${run.runId}: could not persist ${code}: ${(e as Error).message}`);
      }
      run.log.push({ event: 'run.error', data: { code, message, retryable: isRetryable(code), ...(text ? { partialText: text } : {}) } });
    };

    if (run.abort.signal.aborted) return fail('cancelled', deps.lifecycle?.stopping ? 'the server is shutting down' : 'cancelled');
    try {
      slot = await queue.enqueue(spec.priority, { signal: run.abort.signal, onPosition: (position) => run.log.push({ event: 'run.queued', data: { position } }) });
    } catch (e) {
      if (e instanceof QueueError) return fail(e.code, e.message);
      throw e;
    }
    try {
      const startedAt = Date.now();
      const accepted = db.select({ acceptedAt: llmCalls.acceptedAt }).from(llmCalls).where(eq(llmCalls.runId, run.runId)).get();
      db.update(llmCalls)
        .set({ status: 'running', startedAt, queuedMs: accepted ? startedAt - accepted.acceptedAt : null })
        .where(eq(llmCalls.runId, run.runId))
        .run();
      if (run.abort.signal.aborted) return fail('cancelled', 'cancelled');

      // Prefix: paper tasks = [document, supplement] built by buildPaperPrefix only (the same bytes for every task,
      // image request and repair call on this paper); local / none tasks (translate) have no prefix and no fingerprint.
      let prefix: ContentBlock[] = [];
      let fingerprint: string | null = null;
      let contextMode: 'pdf' | 'text' | null = null;
      if (spec.context === 'paper') {
        if (!input.paperId) return fail('context_not_ready', 'this task needs a paper');
        try {
          const ctx = loadPaperContext(db, deps.paths, input.paperId);
          prefix = ctx.prefix;
          contextMode = ctx.contextMode;
          fingerprint = prefixFingerprint({ systemSha256: SYSTEM_SHA256, pdfSha256: ctx.pdfSha256, supplementSha256: ctx.supplementSha256, contextMode, hasSchema: false });
        } catch (e) {
          if (e instanceof ContextError) return fail(e.code, e.message);
          throw e;
        }
      }
      db.update(llmCalls).set({ contextMode, prefixFingerprint: fingerprint }).where(eq(llmCalls.runId, run.runId)).run();

      const image = input.imagePngBase64 ?? input.storedImagePngBase64;
      const inputs = { ...input.inputs, ...run.extraInputs };
      // Use the preference only for tasks with free-form prose. Explicit translation targets and machine
      // schemas keep their own contract. The language travels after the shared document cache breakpoint.
      if (!inputs.answerLanguage && (spec.output === 'sp-markup' || spec.output === 'sp-blocks')) {
        const saved = db.select({ value: settings.valueJson }).from(settings).where(eq(settings.key, 'llm.answerLanguage')).get();
        if (saved?.value === '"en"') inputs.answerLanguage = 'en';
      }
      const totalMs = deps.timeouts?.totalMs ?? spec.totalMs;
      const deadline = Date.now() + totalMs;
      let repair: RepairPart | undefined;
      let callRunId = run.runId;

      for (let attempt = 1; ; attempt++) {
        const tail: ContentBlock[] = [];
        if (image) tail.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } });
        tail.push({ type: 'text', text: serializeTask(input.task, inputs, deps.taskTemplates?.[input.task], repair) });
        const callStart = Date.now();
        let modelResolved: string | null = null;
        let cliVersion: string | null = null;
        let ttftMs: number | null = null;
        let next = false;
        text = '';
        const iter = (run.selection?.adapter ?? deps.adapter).run({
          runId: callRunId,
          task: input.task,
          model,
          effort,
          ...(input.task === 'selection_questions' ? { jsonSchema: SELECTION_QUESTIONS_SCHEMA } : {}),
          system: SYSTEM_PROMPT,
          prefix,
          tail,
          // totalMs is the whole run's: the repair call gets what is left of it (PLAN_M2 3.4)
          timeouts: { ...DEFAULT_TIMEOUTS, ...deps.timeouts, totalMs: attempt === 1 ? totalMs : Math.max(1, deadline - callStart) },
          signal: run.abort.signal,
        });
        for await (const ev of iter) {
          if (run.terminal || next) continue; // drain: the adapter ends after its terminal event
          if (ev.type === 'started') {
            modelResolved = ev.modelResolved;
            cliVersion = ev.cliVersion;
            db.update(llmCalls).set({ modelResolved, cliVersion }).where(eq(llmCalls.runId, callRunId)).run();
            run.log.push({ event: 'run.started', data: { model, modelResolved, effort, cliVersion } });
          } else if (ev.type === 'response_started') {
            run.log.push({ event: 'run.response_started', data: { cacheReadTokens: ev.cacheReadTokens, cacheCreationTokens: ev.cacheCreationTokens } });
          } else if (ev.type === 'thinking') {
            run.log.push({ event: 'run.thinking', data: { estimatedTokens: ev.estimatedTokens } });
          } else if (ev.type === 'text') {
            if (ttftMs === null) ttftMs = Date.now() - callStart;
            text += ev.delta;
            run.log.push({ event: 'run.delta', data: { text: ev.delta } });
          } else if (ev.type === 'rate_limit') {
            // S (PLAN_M2 D25): for the live ledger only (watchLiveRun) — no SSE event, no run state change.
            continue;
          } else if (ev.type === 'error') {
            text = ev.partialText || text;
            fail(ev.code, ev.message, (ev as CliErrorEvent).detail);
          } else if (ev.type === 'result') {
            const warnings = (ev as CliResultEvent).warnings;
            const meta = { fingerprint, modelResolved, cliVersion, ttftMs, warnings };
            if (run.abort.signal.aborted) {
              // B-CX-2 (Codex M-M2-2): a result that arrives after a cancel request (runs.cancel, the paper deletion's
              // cancel, shutdown) is not stored — the run ends like the cancel path (the adapter's cancel error: same
              // terminal with the streamed text, same message / card / llm_calls status). The call's usage is kept.
              try {
                recordCall(callRunId, ev.usage, ev.rateLimit, meta);
              } catch (e) {
                log(`run ${run.runId}: could not record the usage of a result after a cancel: ${(e as Error).message}`);
              }
              fail('cancelled', 'cancelled');
              continue;
            }
            // Claude Code puts schema output in structured_output. The Messages API streams the JSON as text.
            text = input.task === 'selection_questions' && ev.structured !== undefined ? JSON.stringify(ev.structured) : ev.text;
            // run.done only after the result transaction committed (rule 4, review B3). Anything that throws on the
            // way (parse, validation, citation matching, lookups, the transaction) ends the run with ONE persist_failed.
            let prep: PrepareResult;
            try {
              prep = prepare(run, text);
            } catch (e) {
              log(`run ${run.runId}: could not process the result: ${(e as Error).stack ?? String(e)}`);
              fail('persist_failed', 'the answer could not be stored', (e as Error).message);
              continue;
            }
            if (prep.ok) {
              let committed: CommitOutcome;
              try {
                committed = commitResult(run, callRunId, text, prep.prepared, ev.usage, ev.rateLimit, meta);
              } catch (e) {
                log(`run ${run.runId}: could not store the result: ${(e as Error).stack ?? String(e)}`);
                fail('persist_failed', 'the answer could not be stored', (e as Error).message);
                continue;
              }
              run.terminal = true;
              slot.release();
              // run.done only for a result that was stored; a result whose owner was deleted ends result_deleted (B-CX-2)
              run.log.push(committed.kind === 'stored' ? { event: 'run.done', data: committed.done } : RESULT_DELETED);
              continue;
            }
            const remaining = deadline - Date.now();
            if (attempt === 1 && prep.repairable && remaining >= repairMinRemainingMs(run.input.task) && !run.abort.signal.aborted) {
              const errors = reportedErrors(prep.errors).map(formatBlockError);
              try {
                recordCall(callRunId, ev.usage, ev.rateLimit, meta);
                callRunId = startRepairRow(run, model, effort, contextMode, fingerprint);
              } catch (e) {
                fail('persist_failed', 'the answer could not be stored', (e as Error).message);
                continue;
              }
              run.log.push({ event: 'run.retrying', data: { reason: 'validation', errors } });
              repair = { previousOutput: ev.text, errors };
              next = true;
              continue;
            }
            // The call's usage / cache / rate-limit columns are kept for an invalid output too (review B-R1-07); a DB
            // error here is only logged so the run still ends with its one parse_failed terminal.
            try {
              recordCall(callRunId, ev.usage, ev.rateLimit, meta);
            } catch (e) {
              log(`run ${run.runId}: could not record the usage of an invalid output: ${(e as Error).message}`);
            }
            fail('parse_failed', attempt === 1 && prep.repairable ? 'the output did not pass the format check and no time was left for a repair' : 'the output did not pass the format check', prep.errors.map((x) => x.code).join(', '));
          }
        }
        if (next) continue;
        if (!run.terminal) fail('cli_error', 'the adapter ended without a terminal event');
        break;
      }
    } catch (e) {
      log(`run ${run.runId}: ${(e as Error).stack ?? e}`);
      fail('cli_error', 'internal error while running the task', (e as Error).message);
    } finally {
      slot.release();
    }
  }

  /** The repair call's own llm_calls row (clientRequestId NULL, parentRunId); the parent stays `running`. */
  function startRepairRow(run: Run, model: ModelAlias, effort: Effort, contextMode: 'pdf' | 'text' | null, fingerprint: string | null): string {
    const id = randomUUID();
    const now = Date.now();
    db.insert(llmCalls)
      .values({ runId: id, ...(run.selection?.columns ?? { executionMode: deps.adapter.mode }), clientRequestId: null, payloadHash: null, task: run.input.task, paperId: run.input.paperId, threadId: run.threadId, model, effort, promptVersion: PROMPT_VERSION, contextMode, prefixFingerprint: fingerprint, status: 'running', acceptedAt: now, startedAt: now, queuedMs: 0, parentRunId: run.runId })
      .run();
    run.repairRunId = id;
    return id;
  }

  return execute;
}
