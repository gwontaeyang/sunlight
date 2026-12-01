// Plain reader search only. NFC, Unicode case-insensitive literal matching and whitespace folding
// do not tokenize Korean or parse equations. In particular 10³ and 103 stay distinct.
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { TEXT_SEARCH_HIT_LIMIT, type ApiBody, type PaperTextSearchHit, type PaperTextSearchResponse } from '@study-paper/shared/contracts/api';
import { openSqlite } from './db/client';
import { notFound } from './deps';

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const CONTEXT = 80;

function queryPattern(query: string): RegExp {
  const words = query.normalize('NFC').trim().split(/\s+/u);
  return new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
}

// Most PDF text is already NFC and its offsets can be used directly. Only build the map for
// a non-NFC page with a hit. A boundary inside a changed grapheme has no unambiguous source offset.
function sourceBoundaries(raw: string, length: number): Int32Array {
  const offsets = new Int32Array(length + 1).fill(-1);
  let pos = 0;
  for (const { index, segment } of graphemes.segment(raw)) {
    const normalized = segment.normalize('NFC');
    offsets[pos] = index;
    if (normalized === segment) {
      for (let k = 1; k < segment.length; k++) offsets[pos + k] = index + k;
    }
    pos += normalized.length;
    offsets[pos] = index + segment.length;
  }
  return offsets;
}

// Preserve extraction order across columns/line wraps. Stop at sentence punctuation or a blank
// line when available; a long sentence or unpunctuated equation only shows a bounded window.
function context(raw: string, start: number, end: number) {
  let left = Math.max(0, start - CONTEXT);
  let right = Math.min(raw.length, end + CONTEXT);
  if (left > 0 && /[\uDC00-\uDFFF]/u.test(raw[left]!)) left++;
  if (right < raw.length && /[\uD800-\uDBFF]/u.test(raw[right - 1]!)) right--;
  const stop = /[.!?](?=\s)|[。！？]|\r?\n[ \t]*\r?\n/gu;
  const before = raw.slice(left, start);
  let from = 0;
  for (const m of before.matchAll(stop)) from = m.index + m[0].length;
  const after = raw.slice(end, right);
  const stopAfter = stop.exec(after);
  return {
    before: before.slice(from).trimStart(),
    match: raw.slice(start, end).replace(/\s+/gu, ' '),
    after: (stopAfter ? after.slice(0, stopAfter.index + stopAfter[0].length) : after).trimEnd(),
  };
}

type SearchPage = { paperId: string; title: string; page: number; text: string };

function* pageHits({ paperId, title, page, text }: SearchPage, pattern: RegExp): Generator<PaperTextSearchHit> {
  const normalized = text.normalize('NFC');
  let boundaries: Int32Array | undefined;
  pattern.lastIndex = 0;
  for (let m = pattern.exec(normalized); m; m = pattern.exec(normalized)) {
    const stop = m.index + m[0].length;
    // Advance one code point from the start so overlapping occurrences have independent positions.
    pattern.lastIndex = m.index + (normalized.codePointAt(m.index)! > 0xffff ? 2 : 1);
    if (normalized !== text) boundaries ??= sourceBoundaries(text, normalized.length);
    const start = boundaries ? boundaries[m.index]! : m.index;
    const end = boundaries ? boundaries[stop]! : stop;
    if (start < 0 || end < 0) continue;
    yield { paperId, title, page, start, end, ...context(text, start, end) };
  }
}

/** One read snapshot spans the scan, even if normal app writes delete/reindex a paper while we yield.
 * V1 scans the existing (paperId,page) index one page at a time; consider a local FTS index when needed. */
export async function searchPaperText(dbFile: string, { query, paperId, excludePaperId }: ApiBody<'papers.searchText'>, signal: AbortSignal): Promise<PaperTextSearchResponse> {
  const sqlite = openSqlite(dbFile, { readonly: true });
  try {
    sqlite.exec('BEGIN');
    if (paperId && !sqlite.prepare('SELECT 1 FROM papers WHERE id = ? AND deletingAt IS NULL').get(paperId)) throw notFound('paper');
    const scope = paperId ? 'AND t.paperId = ?' : excludePaperId ? 'AND t.paperId <> ?' : '';
    const id = paperId ?? excludePaperId;
    const pages = sqlite.prepare<string[], SearchPage>(`
      SELECT t.paperId, p.title, t.page, t.text
      FROM page_texts t JOIN papers p ON p.id = t.paperId
      WHERE p.deletingAt IS NULL ${scope}
      ORDER BY t.paperId, t.page`);
    const pattern = queryPattern(query);
    const hits: PaperTextSearchHit[] = [];
    let hasText = false;
    let lastYield = performance.now();
    for (const row of pages.iterate(...(id ? [id] : []))) {
      if (performance.now() - lastYield >= 16) {
        await yieldToLoop();
        lastYield = performance.now();
      }
      signal.throwIfAborted();
      if (!/\S/u.test(row.text)) continue;
      hasText = true;
      for (const hit of pageHits(row, pattern)) {
        if (hits.length === TEXT_SEARCH_HIT_LIMIT) return { hits, hasText, truncated: true };
        hits.push(hit);
      }
    }
    return { hits, hasText, truncated: false };
  } finally {
    sqlite.close();
  }
}
