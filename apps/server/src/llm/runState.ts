// What the parts of the run owner share: one run in memory, its event log, and where its result goes.
import type { RunSseEvent } from '@study-paper/shared/contracts/sse';
import type { TaskId, TaskPriority } from '@study-paper/shared/contracts/tasks';
import type { Db } from '../db/client';
import type { Lifecycle } from '../lifecycle';
import type { DataPaths } from '../paths';
import { CARD_KIND_OF_TASK } from '../study/paperCards';
import type { LlmAdapter, LlmTimeouts } from './adapter';
import type { RunTaskInput } from './runContract';

export interface RunManagerDeps {
  db: Db;
  paths: DataPaths;
  backends?: import('../byok/backend').Backends;
  adapter: LlmAdapter;
  lifecycle?: Lifecycle;
  concurrency?: Record<TaskPriority, number>;
  queueTimeouts?: Record<TaskPriority, number>;
  /** Phase timeouts; totalMs defaults to the task spec. */
  timeouts?: Partial<LlmTimeouts>;
  retention?: { max: number; ms: number };
  /** Instructions for tasks without a prompts/<task>.md (tests; M2/M3 tasks bring their own files). */
  taskTemplates?: Partial<Record<TaskId, string>>;
  log?: (msg: string) => void;
}

/** Event log of one run: every subscriber replays from the start and then follows live (rule 3). */
export class RunLog {
  readonly items: RunSseEvent[] = [];
  private waiters: (() => void)[] = [];
  closed = false;
  push(v: RunSseEvent) {
    if (this.closed) return;
    this.items.push(v);
    this.wake();
  }
  close() {
    this.closed = true;
    this.wake();
  }
  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }
  async *subscribe(): AsyncGenerator<RunSseEvent> {
    for (let i = 0; ; ) {
      while (i < this.items.length) yield this.items[i++]!;
      if (this.closed) return;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }
}

/**
 * Where a run's result is stored (PLAN_M2 3.4 "Run과 저장"): a card when the start rows made one (artifactId), the run
 * row for glossary_define, else the assistant message (also a card task started with message rows, as M1 tests do).
 */
export type SinkKind = 'message' | 'card' | 'suggestion' | 'study_path' | 'overview';
export function sinkOfStart(task: TaskId, artifactId: string | undefined): SinkKind {
  if (task === 'paper_overview') return 'overview';
  if (task === 'study_path') return 'study_path';
  if (task === 'glossary_define' || task === 'selection_questions') return 'suggestion';
  return artifactId !== undefined && CARD_KIND_OF_TASK[task] !== undefined ? 'card' : 'message';
}

export interface Run {
  selection?: import('../byok/backend').Selection;
  runId: string;
  clientRequestId: string;
  payloadHash: string;
  input: RunTaskInput;
  sink: SinkKind;
  threadId: string | null;
  messageId: string | null;
  /** The card of a card run (run.accepted.artifactId). */
  artifactId: string | null;
  extraInputs: Record<string, string | undefined>;
  pageHint?: number;
  /** Messages replaced by this run on success (regenerate); untouched otherwise. */
  replaces: string[];
  /** Messages of this run deleted when it does not succeed (a regenerate's new turn). */
  discardOnFailure: string[];
  /** llm_calls row of the SP-Blocks repair call, once it started. */
  repairRunId: string | null;
  log: RunLog;
  abort: AbortController;
  done: Promise<void>;
  terminal: boolean;
}

/** The terminal of a request whose result is gone (replay, attach, and a result that found its owner deleted). */
export const RESULT_DELETED: RunSseEvent = { event: 'run.error', data: { code: 'result_deleted', message: 'the result of this request no longer exists', retryable: false } };
