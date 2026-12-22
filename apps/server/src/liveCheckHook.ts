// The one seam between the product and the maintainer's live checks (liveChecks/): spending limits around real Claude
// calls and HTTP requests while a release is being accepted. Product code imports only this file. In normal use nothing
// is installed and liveChecks/ is never loaded.
import type { ModelAlias, TaskId } from '@study-paper/shared/contracts/tasks';
import type { LlmEvent } from './llm/adapter';

/** Only in a campaign: the approved model, and how to judge the one that answers. */
export interface ModelPin {
  id: string;
  approves(model: unknown): boolean;
  /** The child never proved which model it ran: stop the campaign's ledger. */
  stop(): void;
}

export interface CheckedRun {
  pin: ModelPin | null;
  /** Calls `spawnFn` only when the budget allows one more child. */
  start<T>(spawnFn: () => T): { ok: true; value: T } | { ok: false; reason: string };
}

export interface LiveChecks {
  /** Before anything is started. Throws when the campaign refuses the model. */
  beginRun(run: { runId: string; task: TaskId; model: ModelAlias }): CheckedRun;
  /** Passes the events through and stops the ledger on a rate limit. */
  watch(events: AsyncIterable<LlmEvent>, info: { runId?: string }): AsyncIterable<LlmEvent>;
  /** Takes one request from the campaign's budget: false outside a campaign, throws when it is refused. */
  reserveRequest(url: string): boolean;
}

/** The switches liveChecks/ reads. An empty SP_M3_* value counts too: it is refused there, not ignored here. */
export function liveChecksRequested(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SP_LIVE_LEDGER) || env.SP_M3_CAMPAIGN !== undefined || env.SP_M3_PHASE !== undefined;
}

// Limits were asked for but nothing loaded them: refuse every call, never run without the limits.
const notLoaded = (): never => {
  throw new Error('live checks are requested but not loaded');
};
const REFUSE: LiveChecks = { beginRun: notLoaded, watch: (events) => events, reserveRequest: notLoaded };

let installed: LiveChecks | null = null;

export function installLiveChecks(checks: LiveChecks | null): void {
  installed = checks;
}

/** The installed checks, or null in normal use. */
export function liveChecks(): LiveChecks | null {
  return installed ?? (liveChecksRequested() ? REFUSE : null);
}

/** Every entry point that can reach Claude or the network calls this once, before its first call. */
export async function loadLiveChecks(signal?: AbortSignal): Promise<void> {
  if (!liveChecksRequested()) return;
  const { createLiveChecks } = await import('./liveChecks/checks');
  installLiveChecks(createLiveChecks(signal));
}
