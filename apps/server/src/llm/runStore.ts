// Storing a run's result: check the output (prepare), then one terminal transaction with the sink's writes (rule 4).
import { and, desc, eq, gte, inArray, isNull, ne } from 'drizzle-orm';
import type { BlockError } from '@study-paper/shared/contracts/blocks';
import type { Citation, LlmUsage, MessageStats, ParsedAnswer, ParsedBlocks, RateLimitInfo } from '@study-paper/shared/contracts/domain';
import type { SseData } from '@study-paper/shared/contracts/sse';
import { TASK_SPECS, type LlmErrorCode, type TaskId } from '@study-paper/shared/contracts/tasks';
import { parseAnswer } from '@study-paper/shared/markup/parseAnswer';
import { overviewCitations, splitOverview } from '@study-paper/shared/overview';
import { hasStudyExamples, splitStudyPath, studyPathCitations, STUDY_PATH_MAX_CHARS } from '@study-paper/shared/study-path';
import type { Db } from '../db/client';
import { llmCalls, messages, papers, threads } from '../db/schema';
import { commitOverview, failOverview } from '../overview/store';
import { commitStudyPath, failStudyPath } from '../studyPath/store';
import { commitSuggestion, prepareSuggestion } from '../study/glossary';
import { commitCard, failCard, prepareCard, type PreparedCardItem } from '../study/paperCards';
import { parseSelectionQuestions } from '../study/selectionQuestions';
import { equationIndex, groundingPages, writeCitations } from './citationStore';
import { computeStats, resolveCitations } from './citations';
import { headingIssues } from './headings';
import type { RunTx as Tx } from './runContract';
import type { Run } from './runState';

/** PLAN 2.4: a cache read of 0 within this window after a success with the same prefix is "unexpected". */
export const CACHE_EXPECTED_WINDOW_MS = 50 * 60_000;

/** Result of a sink's prepare step (outside any transaction). */
type Prepared =
  | { kind: 'overview'; parsed: ParsedAnswer; cites: Citation[]; stats: MessageStats }
  | { kind: 'study_path'; parsed: ParsedAnswer; cites: Citation[]; stats: MessageStats; checkCount: number }
  | { kind: 'message'; parsed: ParsedAnswer | null; cites: Citation[]; stats: MessageStats | null }
  | { kind: 'card'; parsed: ParsedBlocks | ParsedAnswer; items: PreparedCardItem[] }
  | { kind: 'selection_questions'; parsed: null; cites: Citation[] }
  | { kind: 'suggestion'; parsed: ParsedBlocks; cites: Citation[] };
export type PrepareResult = { ok: true; prepared: Prepared } | { ok: false; errors: BlockError[]; repairable: boolean };

/**
 * llm_calls.status of a run that ended with this code. result_deleted (a result whose owner was deleted before it could
 * be stored — B-CX-2) is `cancelled`: the run did not fail, its result was discarded.
 */
const errorStatus = (code: LlmErrorCode): 'cancelled' | 'timeout' | 'error' => (code === 'cancelled' || code === 'result_deleted' ? 'cancelled' : code.endsWith('_timeout') ? 'timeout' : 'error');

/** What the sink's commit did with a result: stored (with the runs it superseded), or nothing — its owner is gone. */
type SinkCommit = { kind: 'stored'; superseded: string[] } | { kind: 'owner_deleted' };
const OWNER_DELETED: SinkCommit = { kind: 'owner_deleted' };

export type CallMeta = { fingerprint: string | null; modelResolved: string | null; cliVersion: string | null; ttftMs: number | null; warnings?: string[] };

export type CommitOutcome = { kind: 'stored'; done: SseData<'run.done'> } | { kind: 'owner_deleted' };

/**
 * A message answer parsed for storage and replay: SP-Markup tasks get parseAnswer plus one fixed issue per missing
 * heading (equation_deep — PLAN_M2 3.5: stored as it is, issue only; headings.ts). null for plain-text tasks.
 */
export function parseMessageAnswer(task: TaskId, text: string): ParsedAnswer | null {
  if (TASK_SPECS[task]?.output !== 'sp-markup') return null;
  const parsed = parseAnswer(text, { final: true });
  const missing = headingIssues(task, text);
  return missing.length ? { ...parsed, issues: [...parsed.issues, ...missing] } : parsed;
}

/** `evict` drops a finished run from memory: called for runs whose stored result this one replaced. */
export function createRunStore(db: Db, evict: (runId: string) => void) {
  // Sinks (PLAN_M2 3.4): prepare outside the transaction, commit / fail inside the terminal transaction.

  function prepare(run: Run, text: string): PrepareResult {
    const { input } = run;
    const spec = TASK_SPECS[input.task];
    const paperId = input.paperId;
    if (run.sink === 'card') {
      const r = prepareCard(input.task, text, paperId ? groundingPages(db, paperId) : [], paperId ? equationIndex(db, paperId) : []);
      return r.ok ? { ok: true, prepared: { kind: 'card', parsed: r.parsed, items: r.items } } : { ok: false, errors: r.errors, repairable: r.repairable };
    }
    if (run.sink === 'suggestion') {
      if (input.task === 'selection_questions') {
        return input.reviewSelection && parseSelectionQuestions(text, input.reviewSelection.quote.exact)
          ? { ok: true, prepared: { kind: 'selection_questions', parsed: null, cites: [] } }
          : { ok: false, errors: [], repairable: false };
      }
      const r = prepareSuggestion(text, input.inputs.term ?? '', paperId ? groundingPages(db, paperId) : [], paperId ? equationIndex(db, paperId) : []);
      return r.ok ? { ok: true, prepared: { kind: 'suggestion', parsed: r.parsed, cites: r.citations } } : { ok: false, errors: r.errors, repairable: r.repairable };
    }
    if (run.sink === 'overview') {
      if (!paperId || !splitOverview(text)) return { ok: false, errors: [], repairable: false };
      const parsed = parseAnswer(text, { final: true });
      const cites = resolveCitations(parsed, groundingPages(db, paperId), equationIndex(db, paperId));
      if (!overviewCitations(text, cites)) return { ok: false, errors: [], repairable: false };
      return { ok: true, prepared: { kind: 'overview', parsed, cites, stats: computeStats(parsed, cites) } };
    }
    if (run.sink === 'study_path') {
      if (!paperId || text.length > STUDY_PATH_MAX_CHARS) return { ok: false, errors: [], repairable: false };
      const parts = splitStudyPath(text);
      if (!parts.complete || !hasStudyExamples(parts.stages[4]!.body, input.inputs.codeLanguage)) return { ok: false, errors: [], repairable: false };
      const parsed = parseAnswer(text, { final: true });
      const cites = resolveCitations(parsed, groundingPages(db, paperId), equationIndex(db, paperId));
      if (!studyPathCitations(text, cites)) return { ok: false, errors: [], repairable: false };
      return { ok: true, prepared: { kind: 'study_path', parsed, cites, stats: computeStats(parsed, cites), checkCount: parts.checklist.length } };
    }
    const parsed = parseMessageAnswer(input.task, text);
    let cites: Citation[] = [];
    let stats: MessageStats | null = null;
    if (parsed && paperId) {
      cites = resolveCitations(parsed, groundingPages(db, paperId), equationIndex(db, paperId), run.pageHint !== undefined ? { pageHint: run.pageHint } : {});
      stats = computeStats(parsed, cites);
    }
    return { ok: true, prepared: { kind: 'message', parsed, cites, stats } };
  }

  /** Message rows may still take the result: the message and its thread exist and the paper is not tombstoned. */
  function messageOwnerAlive(tx: Tx | Db, run: Run): boolean {
    if (!run.messageId) return false;
    const m = tx.select({ threadId: messages.threadId }).from(messages).where(eq(messages.id, run.messageId)).get();
    if (!m) return false;
    const t = tx.select({ paperId: threads.paperId }).from(threads).where(eq(threads.id, m.threadId)).get();
    if (!t) return false;
    const p = tx.select({ deletingAt: papers.deletingAt }).from(papers).where(eq(papers.id, t.paperId)).get();
    return p !== undefined && p.deletingAt === null;
  }

  /**
   * The sink's success writes: `stored` with the runIds whose results were replaced (superseded), or `owner_deleted`
   * when the owner can no longer take the result (card gone or not generating, message / thread gone, paper deleted or
   * tombstoned) — then nothing is written (B-CX-2).
   */
  function sinkCommit(tx: Tx, run: Run, prepared: Prepared, text: string, finishedAt: number): SinkCommit {
    if (prepared.kind === 'overview') {
      const replaced = run.input.paperId ? commitOverview(tx, run.input.paperId, run.runId, text, prepared.cites) : null;
      return replaced === null ? OWNER_DELETED : { kind: 'stored', superseded: replaced };
    }
    if (prepared.kind === 'study_path') {
      const replaced = run.input.paperId ? commitStudyPath(tx, run.input.paperId, run.runId, text, prepared.cites, prepared.checkCount) : null;
      return replaced === null ? OWNER_DELETED : { kind: 'stored', superseded: replaced };
    }
    if (prepared.kind === 'card') {
      const superseded = run.artifactId ? commitCard(tx, run.artifactId, text, prepared.items) : null;
      return superseded === null ? OWNER_DELETED : { kind: 'stored', superseded };
    }
    if (prepared.kind === 'selection_questions') {
      const raw = JSON.stringify({ ...run.input.reviewSelection, text });
      return commitSuggestion(tx, run.runId, run.input.paperId, raw) ? { kind: 'stored', superseded: [] } : OWNER_DELETED;
    }
    if (prepared.kind === 'suggestion') return commitSuggestion(tx, run.runId, run.input.paperId, text) ? { kind: 'stored', superseded: [] } : OWNER_DELETED;
    if (!messageOwnerAlive(tx, run)) return OWNER_DELETED; // thread or message deleted meanwhile: nothing is inserted
    const superseded: string[] = [];
    // Regenerate: the replaced turn goes only now, together with storing the new answer (review M4). Its
    // successful run is marked superseded so a replay of its request id says so instead of an empty answer (N4).
    if (run.replaces.length) {
      const replaced = tx.select({ runId: messages.llmCallId }).from(messages).where(and(inArray(messages.id, run.replaces), eq(messages.role, 'assistant'))).all();
      for (const { runId: oldRunId } of replaced) {
        if (!oldRunId) continue;
        const old = tx.select({ status: llmCalls.status, errorDetail: llmCalls.errorDetail }).from(llmCalls).where(eq(llmCalls.runId, oldRunId)).get();
        if (old?.status !== 'ok') continue; // a failed run keeps its own error code
        tx.update(llmCalls)
          .set({ errorCode: 'superseded', errorDetail: `${old.errorDetail ? `${old.errorDetail}\n` : ''}superseded by run ${run.runId}`.slice(0, 2048) })
          .where(eq(llmCalls.runId, oldRunId))
          .run();
        superseded.push(oldRunId);
      }
      tx.delete(messages).where(inArray(messages.id, run.replaces)).run();
    }
    tx.update(messages)
      .set({ status: 'complete', contentMd: text, statsJson: prepared.stats ? JSON.stringify(prepared.stats) : null, issuesJson: JSON.stringify(prepared.parsed?.issues ?? []) })
      .where(eq(messages.id, run.messageId!))
      .run();
    // the new turn of a regenerate is committed: no longer pending (startup recovery would delete it otherwise)
    if (run.discardOnFailure.length) tx.update(messages).set({ pendingReplace: 0 }).where(inArray(messages.id, run.discardOnFailure)).run();
    writeCitations(tx, 'message', run.messageId!, prepared.cites);
    if (run.threadId) tx.update(threads).set({ updatedAt: finishedAt }).where(eq(threads.id, run.threadId)).run();
    return { kind: 'stored', superseded };
  }

  /** The sink's failure writes (inside the terminal transaction). */
  function sinkFail(tx: Tx, run: Run, code: LlmErrorCode, partial: string): void {
    if (run.sink === 'card') {
      if (run.artifactId) failCard(tx, run.artifactId, code, partial);
      return;
    }
    if (run.sink === 'study_path' || run.sink === 'overview') {
      const clear = run.sink === 'study_path' ? failStudyPath : failOverview;
      if (run.input.paperId) clear(tx, run.input.paperId, run.runId);
      return;
    }
    if (run.sink === 'suggestion') return; // no owner row: the run row is the record
    // A regenerate that did not succeed: its new turn goes, the replaced turn stays exactly as it was.
    if (run.discardOnFailure.length) tx.delete(messages).where(inArray(messages.id, run.discardOnFailure)).run();
    else if (messageOwnerAlive(tx, run)) tx.update(messages).set({ status: code === 'cancelled' ? 'cancelled' : 'error', contentMd: partial }).where(eq(messages.id, run.messageId!)).run();
  }

  // ---------------------------------------------------------------------------------------------------------
  // Terminal persistence (rule 4): one transaction.

  function persistError(run: Run, code: LlmErrorCode, message: string, detail: string | undefined, partial: string) {
    db.transaction((tx) => {
      const set = { status: errorStatus(code), errorCode: code, errorDetail: (detail ? `${message}\n${detail}` : message).slice(0, 2048), finishedAt: Date.now() };
      tx.update(llmCalls).set(set).where(eq(llmCalls.runId, run.runId)).run();
      if (run.repairRunId) tx.update(llmCalls).set(set).where(eq(llmCalls.runId, run.repairRunId)).run();
      sinkFail(tx, run, code, partial);
    });
  }

  /** cacheMissUnexpected of one call (PLAN 2.4): a 0 cache read within the window after a success with the same prefix. */
  function cacheMiss(callRunId: string, usage: LlmUsage, meta: CallMeta, now: number): boolean | null {
    if (!meta.fingerprint || !meta.modelResolved || !meta.cliVersion) return null;
    const row = db.select({ mode: llmCalls.executionMode, generation: llmCalls.credentialGeneration, effort: llmCalls.effort }).from(llmCalls).where(eq(llmCalls.runId, callRunId)).get();
    if (!row) return null;
    const prev = db
      .select({ runId: llmCalls.runId })
      .from(llmCalls)
      .where(and(eq(llmCalls.executionMode, row.mode), eq(llmCalls.effort, row.effort), row.generation === null ? isNull(llmCalls.credentialGeneration) : eq(llmCalls.credentialGeneration, row.generation), eq(llmCalls.prefixFingerprint, meta.fingerprint), eq(llmCalls.modelResolved, meta.modelResolved), eq(llmCalls.cliVersion, meta.cliVersion), eq(llmCalls.status, 'ok'), ne(llmCalls.runId, callRunId), gte(llmCalls.finishedAt, now - CACHE_EXPECTED_WINDOW_MS)))
      .orderBy(desc(llmCalls.finishedAt))
      .get();
    return usage.cacheReadTokens === null ? null : prev !== undefined && usage.cacheReadTokens === 0;
  }

  const usageColumns = (usage: LlmUsage, rateLimit: RateLimitInfo | undefined, meta: CallMeta, cacheMissUnexpected: boolean | null) => ({
    inputTokens: usage.inputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    outputTokens: usage.outputTokens,
    thinkingTokens: usage.thinkingTokens,
    costUsdApiEquivEst: usage.costUsdApiEquivEst,
    durationMs: usage.durationMs,
    durationApiMs: usage.durationApiMs,
    ttftMs: meta.ttftMs,
    cacheMissUnexpected,
    rateLimitJson: rateLimit ? JSON.stringify(rateLimit) : null,
    errorDetail: meta.warnings?.length ? `warning: ${meta.warnings.join('; ')}`.slice(0, 2048) : null,
  });

  /** Usage of a call whose output is being repaired: recorded on its row WITHOUT a status change (it stays running). */
  function recordCall(callRunId: string, usage: LlmUsage, rateLimit: RateLimitInfo | undefined, meta: CallMeta): void {
    db.update(llmCalls).set(usageColumns(usage, rateLimit, meta, cacheMiss(callRunId, usage, meta, Date.now()))).where(eq(llmCalls.runId, callRunId)).run();
  }

  /**
   * The terminal transaction of a valid result (call row, parent row, sink). The sink decides first: `stored` → the
   * rows become `ok` and run.done's data is returned; `owner_deleted` → nothing is stored, the rows end `cancelled` with
   * errorCode result_deleted (the call's usage kept) and the sink's failure writes run (B-CX-2). Throws on any failure.
   */
  function commitResult(run: Run, callRunId: string, text: string, prepared: Prepared, usage: LlmUsage, rateLimit: RateLimitInfo | undefined, meta: CallMeta): CommitOutcome {
    const finishedAt = Date.now();
    const cols = usageColumns(usage, rateLimit, meta, cacheMiss(callRunId, usage, meta, finishedAt));
    let sink = OWNER_DELETED as SinkCommit;
    db.transaction((tx) => {
      sink = sinkCommit(tx, run, prepared, text, finishedAt);
      if (sink.kind === 'owner_deleted') {
        const set = { status: errorStatus('result_deleted'), errorCode: 'result_deleted', errorDetail: 'the result arrived after its owner was deleted; it was not stored', finishedAt };
        tx.update(llmCalls).set({ ...cols, ...set }).where(eq(llmCalls.runId, callRunId)).run();
        if (callRunId !== run.runId) tx.update(llmCalls).set({ ...set, rateLimitJson: cols.rateLimitJson }).where(eq(llmCalls.runId, run.runId)).run();
        sinkFail(tx, run, 'result_deleted', '');
        return;
      }
      tx.update(llmCalls).set({ status: 'ok', finishedAt, ...cols }).where(eq(llmCalls.runId, callRunId)).run();
      if (callRunId !== run.runId) tx.update(llmCalls).set({ status: 'ok', finishedAt, rateLimitJson: cols.rateLimitJson }).where(eq(llmCalls.runId, run.runId)).run();
    });
    if (sink.kind === 'owner_deleted') return sink;
    // A superseded run still retained in memory would replay its old answer; drop it so every replay says superseded.
    for (const id of sink.superseded) evict(id);
    const body = prepared.kind === 'message' || prepared.kind === 'study_path' || prepared.kind === 'overview' ? { parsed: prepared.parsed, citations: prepared.cites, stats: prepared.stats } : prepared.kind === 'card' ? { parsed: prepared.parsed, citations: [], stats: null } : { parsed: prepared.parsed, citations: prepared.cites, stats: null };
    return { kind: 'stored', done: { text, ...body, usage, ...(rateLimit ? { rateLimit } : {}) } };
  }

  return { prepare, messageOwnerAlive, persistError, recordCall, commitResult };
}

export type RunStore = ReturnType<typeof createRunStore>;
