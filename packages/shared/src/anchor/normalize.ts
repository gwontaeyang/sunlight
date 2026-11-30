// N1 confirms a quotation. Use canonical NFC plus an explicit allowlist of PDF typography;
// superscripts, subscripts, mathematical alphabets, minus signs and primes carry meaning.
// N2 locates approximate candidates only. It keeps the broader NFKC/shape folding.
//
// Each output unit points to its original UTF-16 chunk. Combining marks, Hangul Jamo,
// and other compositions stay together. A match may not cut through a chunk (e.g. half of ﬁ).
// The cross-chunk pass collapses whitespace and handles PDF line-end hyphenation.

export interface Normalized {
  /** Normalised text. */
  text: string;
  /** For each UTF-16 unit of `text`: start index (inclusive) of its source unit in the original string. */
  start: Uint32Array;
  /** For each UTF-16 unit of `text`: end index (exclusive) of its source unit in the original string. */
  end: Uint32Array;
}

const SINGLE_QUOTES = /[‘’‚‛′`´]/g;
const DOUBLE_QUOTES = /[“”„‟″«»]/g;
const DASHES = /[‐‑‒–—―−﹘﹣－]/g;
const SOFT_HYPHEN = '­';
const MARK = /\p{M}/u;

const LIGATURES: Record<string, string> = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl' };

function exactTypography(s: string): string {
  return s.replace(/[ﬀ-ﬄ]/gu, (c) => LIGATURES[c]!)
    .replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/[‐‑]/gu, '-');
}

function searchTypography(s: string): string {
  return s.replace(SINGLE_QUOTES, "'").replace(DOUBLE_QUOTES, '"').replace(DASHES, '-');
}

interface NormalizationChunk {
  start: number;
  end: number;
  text: string;
}

/** No canonical composition has a second element below U+0300. For everything else test the chunk boundary. */
function normalizationChunks(original: string, form: 'NFC' | 'NFKC'): NormalizationChunk[] {
  const chunks: NormalizationChunk[] = [];
  let chunkStart = 0;
  let chunkRaw = '';
  let normalized: string | null = null; // cached normalized form of chunkRaw (null = stale)
  const close = (end: number) => {
    if (chunkRaw) chunks.push({ start: chunkStart, end, text: normalized ?? chunkRaw.normalize(form) });
  };
  let i = 0;
  for (const cp of original) {
    const code = cp.codePointAt(0)!;
    let join = false;
    if (chunkRaw) {
      if (MARK.test(cp)) join = true;
      else if (code >= 0x300) {
        const own = cp.normalize(form);
        // Normalized form starting with a mark (e.g. U+FF9F → U+309A): later marks may still compose with the chunk.
        if (MARK.test(String.fromCodePoint(own.codePointAt(0) ?? 0x20))) join = true;
        else {
          const before = normalized ?? chunkRaw.normalize(form);
          normalized = before;
          join = (chunkRaw + cp).normalize(form) !== before + own;
        }
      }
    }
    if (join) {
      chunkRaw += cp;
      normalized = null;
    } else {
      close(i);
      chunkStart = i;
      chunkRaw = cp;
      normalized = null;
    }
    i += cp.length;
  }
  close(i);
  return chunks;
}

export interface NfkcChunk { start: number; end: number; nfkc: string }

/** Original NFKC chunk API (used for candidate searches and index-map diagnostics). */
export function nfkcChunks(original: string): NfkcChunk[] {
  return normalizationChunks(original, 'NFKC').map(({ start, end, text }) => ({ start, end, nfkc: text }));
}

/** Existing thread identities predate the stricter evidence policy. This value never confirms a citation. */
export function legacyQuoteIdentity(original: string): string {
  return normalizePDF(original, 'NFKC', searchTypography).text;
}

/** Reference text-only fold after canonical normalization. */
export function n1Fold(nfc: string): string {
  const elided = nfc.replace(LINE_END_HYPHEN_WS, '$1').replace(SOFT_LINE_END_WS, '');
  return exactTypography(elided).split(SOFT_HYPHEN).join('').replace(/\s+/gu, ' ');
}
/** Line-end hyphen + spaces/tabs + newline (LF or CRLF) + any whitespace: the whitespace part is elided by N1. */
const LINE_END_HYPHEN_WS = /([-‐])[ \t]*\r?\n\s*/gu;
const SOFT_LINE_END_WS = /\u00AD[ \t]*\r?\n\s*/gu;

/** True when original[index..] is optional spaces/tabs + a newline (LF or CRLF). */
function isLineEndAfter(original: string, index: number): boolean {
  for (let i = index; i < original.length; i++) {
    const c = original[i];
    if (c === '\n') return true;
    if (c === '\r') return original[i + 1] === '\n';
    if (c !== ' ' && c !== '\t') return false;
  }
  return false;
}

/** N1 normalisation with an index map to the original string. */
export function normalizeN1(original: string): Normalized {
  return normalizePDF(original, 'NFC', exactTypography);
}

function normalizePDF(original: string, form: 'NFC' | 'NFKC', fold: (s: string) => string): Normalized {
  const units: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (const c of normalizationChunks(original, form)) {
    const folded = fold(c.text).replace(/\s/gu, ' ');
    for (let k = 0; k < folded.length; k++) {
      units.push(folded[k]!);
      starts.push(c.start);
      ends.push(c.end);
    }
  }
  // Cross-chunk pass: collapse whitespace runs, elide the run after a line-end hyphen.
  const outChars: string[] = [];
  const outStart: number[] = [];
  const outEnd: number[] = [];
  let afterLineEndHyphen = false;
  for (let k = 0; k < units.length; k++) {
    const u = units[k]!;
    if (u === SOFT_HYPHEN) {
      // Dropped; a soft hyphen at a line end also takes the line break with it (`asso\u00AD\nciation`).
      afterLineEndHyphen = afterLineEndHyphen || isLineEndAfter(original, ends[k]!);
      continue;
    }
    if (u === ' ') {
      if (afterLineEndHyphen) continue;
      const last = outChars.length - 1;
      if (last >= 0 && outChars[last] === ' ') {
        outEnd[last] = Math.max(outEnd[last]!, ends[k]!);
        continue;
      }
    } else {
      afterLineEndHyphen = u === '-' && ends[k]! - starts[k]! === 1 && isLineEndHyphenAt(original, starts[k]!);
    }
    outChars.push(u);
    outStart.push(starts[k]!);
    outEnd.push(ends[k]!);
  }
  return { text: outChars.join(''), start: Uint32Array.from(outStart), end: Uint32Array.from(outEnd) };
}

/** True when N1 unit `k` is the first unit of its source chunk (a match may start here). */
export function isChunkStart(n: Normalized, k: number): boolean {
  return k <= 0 || k >= n.text.length || n.start[k] !== n.start[k - 1];
}
/** True when N1 unit `k - 1` is the last unit of its source chunk (a match may end at `k`, exclusive). */
export function isChunkEnd(n: Normalized, k: number): boolean {
  return k <= 0 || k >= n.text.length || n.start[k] !== n.start[k - 1];
}

/** Broad search normalization with original offsets, used only for fuzzy matches. */
export function normalizeN2(original: string): Normalized {
  const n = normalizePDF(original, 'NFKC', searchTypography);
  const outChars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let k = 0;
  for (const cp of n.text) {
    const from = k;
    k += cp.length;
    if (cp === '-' || cp === ' ') continue;
    const lower = cp.toLowerCase();
    for (let u = 0; u < lower.length; u++) {
      outChars.push(lower[u]!);
      starts.push(n.start[from]!);
      ends.push(n.end[k - 1]!);
    }
  }
  return { text: outChars.join(''), start: Uint32Array.from(starts), end: Uint32Array.from(ends) };
}

/** Convenience: N1 text only. */
export function n1(s: string): string {
  return normalizeN1(s).text;
}

/** Hyphen code points that count as a PDF line-end hyphen when followed by optional spaces and a newline. */
const LINE_END_HYPHENS = new Set(['-', '‐']);

/** True when original[index] is a hyphen that ends a line (`-` + optional spaces/tabs + `\n`, PLAN 5.3 step 1). */
export function isLineEndHyphenAt(original: string, index: number): boolean {
  if (!LINE_END_HYPHENS.has(original[index] ?? '')) return false;
  return isLineEndAfter(original, index + 1);
}

/**
 * For each unit of the N1 text of `original`: 1 if it is a discretionary line-end hyphen between word fragments (matchQuote treats it
 * as optional, so `asso-\nciation` matches both `asso-ciation` and `association`, also inside one quote).
 */
export function lineEndHyphenFlags(original: string, n: Normalized): Uint8Array {
  const flags = new Uint8Array(n.text.length);
  for (let k = 0; k < n.text.length; k++) {
    if (n.text[k] !== '-' || n.end[k]! - n.start[k]! !== 1 || !isLineEndHyphenAt(original, n.start[k]!)) continue;
    // A dash at the end of an equation or between digits may be subtraction.
    // Only mark a hard hyphen discretionary between alphabetic word fragments.
    if (k >= 2 && /^[a-z]{2}$/i.test(n.text.slice(k - 2, k)) && /^[a-z]{2}$/i.test(n.text.slice(k + 1, k + 3))) flags[k] = 1;
  }
  return flags;
}

/**
 * Variant of the N1 page text where hyphens that end a PDF line are removed, so `asso-\nciation` also matches
 * `association`. Returns null when the page has no such hyphen. Kept for callers of the S0 API; matchQuote
 * itself treats each line-end hyphen as optional (see lineEndHyphenFlags), which also handles quotes that mix
 * kept and dropped line-end hyphens.
 */
export function normalizeN1WithoutLineEndHyphens(original: string): Normalized | null {
  const n = normalizeN1(original);
  const flags = lineEndHyphenFlags(original, n);
  if (!flags.includes(1)) return null;
  const keep: number[] = [];
  for (let k = 0; k < n.text.length; k++) if (!flags[k]) keep.push(k);
  return { text: keep.map((k) => n.text[k]).join(''), start: Uint32Array.from(keep.map((k) => n.start[k]!)), end: Uint32Array.from(keep.map((k) => n.end[k]!)) };
}

/** Maps a [start, end) range of normalised text back to the original string. */
export function toOriginalRange(n: Normalized, start: number, end: number): { start: number; end: number } {
  if (end <= start) throw new Error('empty range');
  return { start: n.start[start]!, end: n.end[end - 1]! };
}
