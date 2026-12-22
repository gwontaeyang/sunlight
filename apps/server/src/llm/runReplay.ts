// Result state of a finished run, from the DB (rule 1: replay and the attach to a retained run use the same answer).
import { and, eq } from 'drizzle-orm';
import { MessageStatsSchema, RateLimitInfoSchema } from '@study-paper/shared/contracts/domain';
import type { RunSseEvent, SseData } from '@study-paper/shared/contracts/sse';
import { LlmErrorCode, type TaskId } from '@study-paper/shared/contracts/tasks';
import { parseAnswer } from '@study-paper/shared/markup/parseAnswer';
import type { Db } from '../db/client';
import { llmCalls, messages, paperCards, papers } from '../db/schema';
import { overviewPending, readOverview } from '../overview/store';
import { suggestionAvailable } from '../resultRetention';
import { readStudyPath, studyPathPending } from '../studyPath/store';
import { reparseSuggestion, storedSuggestionTerm } from '../study/glossary';
import { CARD_KIND_OF_TASK, reparseCard } from '../study/paperCards';
import { storedQuestions } from '../study/selectionQuestions';
import { equationIndex, groundingPages, readCitations as readOwnerCitations } from './citationStore';
import { computeStats, resolveCitations } from './citations';
import { isRetryable } from './claudeCli';
import type { RunHandle } from './runContract';
import { RESULT_DELETED, type SinkKind } from './runState';
import { parseMessageAnswer } from './runStore';

export type CallRow = typeof llmCalls.$inferSelect;

/** `heldTerm`: the requested term of a run still in memory (null: it had none), undefined when it is not in memory. */
export function createRunReplay(db: Db, heldTerm: (runId: string) => string | null | undefined) {
  /** The paper may still show results: its row exists and is not tombstoned. */
  const paperAlive = (paperId: string | null): boolean => {
    if (!paperId) return false;
    const p = db.select({ deletingAt: papers.deletingAt }).from(papers).where(eq(papers.id, paperId)).get();
    return p !== undefined && p.deletingAt === null;
  };
  const assistantOf = (runId: string) => db.select().from(messages).where(and(eq(messages.llmCallId, runId), eq(messages.role, 'assistant'))).get();
  const cardOf = (runId: string) => db.select().from(paperCards).where(eq(paperCards.llmCallId, runId)).get();
  /** The sink of a stored run: card tasks without an assistant message are card runs. */
  const sinkOfRow = (row: CallRow): SinkKind => {
    const task = row.task as TaskId;
    if (task === 'paper_overview') return 'overview';
    if (task === 'study_path') return 'study_path';
    if (task === 'glossary_define' || task === 'selection_questions') return 'suggestion';
    if (CARD_KIND_OF_TASK[task] !== undefined && !assistantOf(row.runId)) return 'card';
    return 'message';
  };

  type Outcome = { kind: 'superseded' } | { kind: 'deleted' } | { kind: 'done'; data: Omit<SseData<'run.done'>, 'usage' | 'rateLimit'> } | { kind: 'parse_failed' } | { kind: 'error'; partialText?: string };

  /** What a replay of this finished (or never finished) run answers. */
  function outcomeOf(row: CallRow): Outcome {
    const task = row.task as TaskId;
    const sink = sinkOfRow(row);
    const alive = paperAlive(row.paperId);
    if (row.status === 'ok') {
      if (row.errorCode === 'superseded') return { kind: 'superseded' };
      if (sink === 'suggestion') {
        const paper = row.paperId ? db.select({ deletingAt: papers.deletingAt }).from(papers).where(eq(papers.id, row.paperId)).get() : undefined;
        if (!suggestionAvailable(row, paper, Date.now())) return { kind: 'deleted' };
        if (task === 'selection_questions') {
          const saved = storedQuestions(row.resultRaw!);
          return saved ? { kind: 'done', data: { text: saved.text, parsed: null, citations: [], stats: null } } : { kind: 'parse_failed' };
        }
        const term = termOfRow(row);
        const parsed = term === null ? null : reparseSuggestion(row.resultRaw!, term);
        if (!parsed) return { kind: 'parse_failed' };
        const body = parsed.items.find((i) => i.tag === 'term')?.body ?? '';
        const cites = row.paperId ? resolveCitations(parseAnswer(body, { final: true }), groundingPages(db, row.paperId), equationIndex(db, row.paperId)) : [];
        return { kind: 'done', data: { text: row.resultRaw!, parsed, citations: cites, stats: null } };
      }
      if (!alive) return { kind: 'deleted' };
      if (sink === 'study_path' || sink === 'overview') {
        const read = sink === 'study_path' ? readStudyPath : readOverview;
        const result = read(db, row.paperId!).result;
        if (!result || result.runId !== row.runId) return { kind: 'deleted' };
        const parsed = parseAnswer(result.text, { final: true });
        return { kind: 'done', data: { text: result.text, parsed, citations: result.citations, stats: computeStats(parsed, result.citations) } };
      }
      if (sink === 'card') {
        const card = cardOf(row.runId);
        if (!card || card.status !== 'complete' || card.rawOutput === null) return { kind: 'deleted' };
        const parsed = reparseCard(task, card.rawOutput);
        if (!parsed) return { kind: 'parse_failed' };
        return { kind: 'done', data: { text: card.rawOutput, parsed, citations: [], stats: null } };
      }
      const msg = assistantOf(row.runId);
      if (!msg) return { kind: 'deleted' };
      const text = msg.contentMd;
      const parsed = parseMessageAnswer(task, text);
      const stats = msg.statsJson ? MessageStatsSchema.parse(JSON.parse(msg.statsJson)) : null;
      return { kind: 'done', data: { text, parsed, citations: readOwnerCitations(db, 'message', msg.id), stats } };
    }
    // a result discarded because its owner was deleted before it could be stored (B-CX-2): the same answer as a deletion
    if (row.errorCode === 'result_deleted') return { kind: 'deleted' };
    // a failed run: its partial text only while its owner (and paper) still exist
    if (!alive) return { kind: 'error' };
    if (sink === 'message') {
      const msg = assistantOf(row.runId);
      return msg?.contentMd ? { kind: 'error', partialText: msg.contentMd } : { kind: 'error' };
    }
    if (sink === 'card') {
      const card = cardOf(row.runId);
      return card?.rawOutput ? { kind: 'error', partialText: card.rawOutput } : { kind: 'error' };
    }
    return { kind: 'error' };
  }

  /** The requested term of a glossary_define run (its stored task inputs are not kept: the identity hash is). */
  function termOfRow(row: CallRow): string | null {
    const held = heldTerm(row.runId);
    if (held !== undefined) return held;
    // the adopted output was validated against the requested term (normalizeTerm-equal): its own name is that term,
    // read with parseBlocks like the validation (review B-R1-03)
    return storedSuggestionTerm(row.resultRaw!)?.name ?? null;
  }

  /** run.accepted of a replay: the owner rows that still exist. */
  function acceptedOf(row: CallRow): RunSseEvent {
    const sink = sinkOfRow(row);
    const msg = sink === 'message' ? assistantOf(row.runId) : undefined;
    const card = sink === 'card' ? cardOf(row.runId) : undefined;
    return { event: 'run.accepted', data: { runId: row.runId, task: row.task as TaskId, ...(row.threadId ? { threadId: row.threadId } : {}), ...(msg ? { messageId: msg.id } : {}), ...(card ? { artifactId: card.id } : sink === 'study_path' || sink === 'overview' ? { artifactId: row.runId } : {}) } };
  }

  /** Attach to a run that is no longer in memory (or whose result is gone): run.accepted + its terminal, from the DB. */
  function replayFromDb(row: CallRow): RunHandle {
    const events: RunSseEvent[] = [acceptedOf(row)];
    const outcome = outcomeOf(row);
    if (outcome.kind === 'superseded') {
      // Its result was replaced by a successful regenerate (the message / card is gone): an explicit, stable terminal.
      events.push({ event: 'run.error', data: { code: 'superseded', message: 'the result of this request was replaced by a newer one', retryable: false } });
    } else if (outcome.kind === 'deleted') {
      events.push(RESULT_DELETED);
    } else if (outcome.kind === 'parse_failed') {
      events.push({ event: 'run.error', data: { code: 'parse_failed', message: 'the stored output no longer passes the format check', retryable: false } });
    } else if (outcome.kind === 'done') {
      const rateLimit = row.rateLimitJson ? RateLimitInfoSchema.safeParse(JSON.parse(row.rateLimitJson)) : null;
      events.push({
        event: 'run.done',
        data: {
          ...outcome.data,
          usage: { inputTokens: row.inputTokens, cacheReadTokens: row.cacheReadTokens, cacheCreationTokens: row.cacheCreationTokens, outputTokens: row.outputTokens, thinkingTokens: row.thinkingTokens, costUsdApiEquivEst: row.costUsdApiEquivEst, durationMs: row.durationMs, durationApiMs: row.durationApiMs },
          ...(rateLimit?.success ? { rateLimit: rateLimit.data } : {}),
        },
      });
    } else {
      const parsedCode = LlmErrorCode.safeParse(row.errorCode);
      const code: LlmErrorCode = parsedCode.success ? parsedCode.data : row.status === 'cancelled' ? 'cancelled' : 'cli_error';
      const message = row.status === 'interrupted' ? 'the run was interrupted by a server restart' : row.status === 'queued' || row.status === 'running' ? 'the run is no longer tracked by this server' : (row.errorCode ?? row.status);
      events.push({ event: 'run.error', data: { code, message, retryable: row.status === 'interrupted' || isRetryable(code), ...(outcome.partialText ? { partialText: outcome.partialText } : {}) } });
    }
    return staticHandle(row.runId, events);
  }

  const staticHandle = (runId: string, events: RunSseEvent[]): RunHandle => ({
    runId,
    attached: true,
    subscribe: async function* () {
      yield* events;
    },
    cancel: () => {},
    done: Promise.resolve(),
  });

  /** The owner rows of a (failed) run still exist: the in-memory log (with its partial text) may be shown. */
  function ownerStillThere(row: CallRow): boolean {
    if (!paperAlive(row.paperId)) return false;
    const sink = sinkOfRow(row);
    if (sink === 'overview') return overviewPending(db, row.paperId, row.runId);
    if (sink === 'study_path') return studyPathPending(db, row.paperId, row.runId);
    if (sink === 'message') return assistantOf(row.runId) !== undefined;
    if (sink === 'card') return cardOf(row.runId) !== undefined;
    return true;
  }

  return { paperAlive, outcomeOf, acceptedOf, replayFromDb, staticHandle, ownerStillThere };
}
