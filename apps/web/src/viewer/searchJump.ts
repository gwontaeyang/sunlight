import type { PaperTextSearchHit } from '@study-paper/shared/contracts/api';
import type { useLocation } from 'wouter';
import { rangeFromOffsets, textLayerText } from './domAnchor';
import { FLASH_MS, flashRects, pageDiv, scrollIntoViewCentered, waitForTextLayer, type ViewerLike } from './jump';
import { rangeNormRects } from './selection';

type Target = Omit<PaperTextSearchHit, 'title'>;
type Navigate = ReturnType<typeof useLocation>[1];

// Only the ticket goes into browser history. The PDF text stays in memory, and reloading or
// revisiting a consumed entry leaves the reader's normal last-position restoration in charge.
let pending: { ticket: string; hit: Target } | null = null;

export function openTextSearchHit(hit: Target, navigate: Navigate, inReader: boolean) {
  const ticket = crypto.randomUUID();
  pending = { ticket, hit };
  const params = new URLSearchParams(inReader ? window.location.search : '');
  params.delete('highlight'); // An earlier review-card link must not compete with this jump.
  const query = params.toString();
  navigate(`/paper/${encodeURIComponent(hit.paperId)}${query ? `?${query}` : ''}`, {
    replace: inReader, state: { textSearchTicket: ticket },
  });
}

export function pendingTextSearchHit(paperId: string, ticket: unknown): Target | null {
  return pending && pending.ticket === ticket && pending.hit.paperId === paperId ? pending.hit : null;
}

export function finishTextSearchJump(ticket: unknown) {
  if (pending?.ticket === ticket) pending = null;
}

/** Offsets select exactly one occurrence, even on a page with repeated identical sentences.
 * A stale result can open its page; it cannot flash another occurrence or a verified-citation chip. */
export async function jumpToTextSearchHit(viewer: ViewerLike, hit: Target, signal: AbortSignal) {
  if (signal.aborted) return 'cancelled';
  if (hit.page < 1 || hit.page > viewer.pagesCount) return 'no_page';
  viewer.scrollPageIntoView({ pageNumber: hit.page });
  const layer = await waitForTextLayer(viewer, hit.page, undefined, signal);
  const el = pageDiv(viewer, hit.page);
  if (signal.aborted) return 'cancelled';
  if (!layer || !el?.contains(layer)) return 'page_only';

  const page = textLayerText(layer);
  if (hit.start < 0 || hit.end > page.text.length || hit.start >= hit.end) return 'page_only';
  const matched = page.text.slice(hit.start, hit.end);
  if (matched.replace(/\s+/gu, ' ') !== hit.match ||
      !page.text.endsWith(hit.before, hit.start) || !page.text.startsWith(hit.after, hit.end)) return 'page_only';
  const range = rangeFromOffsets(page, hit.start, hit.end);
  if (!range) return 'page_only';
  const rects = rangeNormRects(range, el, hit.page);
  if (!rects.length) return 'page_only';
  const overlay = flashRects(el, rects, matched, FLASH_MS, 'rd-search-hit');
  overlay.classList.add('sp-search-hit');
  overlay.dataset.start = String(hit.start);
  overlay.dataset.end = String(hit.end);
  scrollIntoViewCentered(overlay.firstElementChild);
  return 'located';
}
