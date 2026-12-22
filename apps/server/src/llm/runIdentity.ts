// Is a request with a known clientRequestId the same request? (runContract.ts rule 1)
import { sha256 } from './paperContext';
import type { RunTaskInput } from './runContract';

/** JSON value with object keys sorted and undefined members dropped (array order is kept: it carries meaning). */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : canonical(x)));
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, canonical(x)]),
    );
  }
  return v;
}

/** Prefix of identity (v2) payload hashes. Rows without it were written by M1 (v1) or by M1.1 (v2 unprefixed). */
export const PAYLOAD_HASH_V2 = 'v2:';

/** v2 body: paper + thread + the caller's normalised request + image hash (unprefixed). */
function identityHash(input: RunTaskInput & { identity: Record<string, unknown> }): string {
  const image = input.imagePngBase64 ? sha256(input.imagePngBase64) : null;
  return sha256(JSON.stringify({ v: 2, paperId: input.paperId, threadId: input.threadId ?? null, identity: canonical(input.identity), image }));
}

/** v1 (M1): task + paper + existing thread + inputs + image hash. Still the identity of callers without `identity`. */
export function legacyPayloadHash(input: RunTaskInput): string {
  const inputs = Object.entries(input.inputs)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256(JSON.stringify({ task: input.task, paperId: input.paperId, threadId: input.threadId ?? null, inputs, image: input.imagePngBase64 ? sha256(input.imagePngBase64) : null }));
}

/**
 * Payload identity (rule 1), stored in llm_calls.payloadHash. With `identity` (the routes): 'v2:' + sha256 of
 * paper + thread + the caller's normalised request + image hash. Without it: the v1 hash (unchanged).
 */
export function payloadHash(input: RunTaskInput): string {
  if (input.imagePngBase64 !== undefined && input.storedImagePngBase64 !== undefined) throw new Error('imagePngBase64 and storedImagePngBase64 are exclusive');
  return input.identity ? PAYLOAD_HASH_V2 + identityHash({ ...input, identity: input.identity }) : legacyPayloadHash(input);
}

/**
 * How a stored payload hash relates to a new request with the same clientRequestId:
 * 'same' → attach; 'legacy' → a pre-v2 row that matches only the v1 hash (cannot be proven to be the same
 * request: v1 did not cover the full anchor) → refused with a version error, never attached; 'different' → 409.
 */
export function comparePayload(stored: string | null, input: RunTaskInput): 'same' | 'legacy' | 'different' {
  return comparePayloadWith(stored, input, input);
}

/**
 * The one comparison (comparePayload and findExisting): `input` gives the v2 identity, `legacy` the request as the
 * M1 v1 hash saw it (null = the caller cannot rebuild it → never 'legacy').
 */
export function comparePayloadWith(stored: string | null, input: RunTaskInput, legacy: RunTaskInput | null): 'same' | 'legacy' | 'different' {
  payloadHash(input); // throws when imagePngBase64 and storedImagePngBase64 are both given
  if (stored === null) return 'same';
  if (stored === payloadHash(input)) return 'same';
  if (!input.identity || stored.startsWith(PAYLOAD_HASH_V2)) return 'different';
  if (stored === identityHash({ ...input, identity: input.identity })) return 'same'; // v2 written by M1.1 without the prefix
  if (legacy && stored === legacyPayloadHash(legacy)) return 'legacy';
  return 'different';
}
