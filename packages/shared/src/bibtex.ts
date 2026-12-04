// Local bibliography export and import. Preserve original spellings in UTF-8, using classic BibTeX accent forms where available.
import { RisRecordSchema, type RisItem, RIS_MAX_BYTES, RIS_MAX_RECORDS } from './ris';
import { canonicalDoi, parseArxivInput } from './bibliographicIds';

export interface BibtexKeyPaper {
  id: string;
  createdAt: number;
  title: string;
  authors: readonly string[];
  year: number | null;
}

export interface BibtexMetadata {
  title: string;
  authors: readonly string[];
  year: number | null;
  arxivId: string | null;
  arxivVersion: number | null;
  doi: string | null;
}

function plain(value: string): string {
  return value.normalize('NFC').replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
}

// Literal brace commands keep a .bib file balanced even when the source contains just one brace.
// BibTeX counts braces in a field before TeX interprets it, so a TeX escape like \} isn't sufficient.
const special: Readonly<Record<string, string>> = {
  '{': '\\textbraceleft{}', '}': '\\textbraceright{}', '\\': '\\textbackslash{}',
  '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  '%': '\\%', '$': '\\$', '&': '\\&', '_': '\\_', '#': '\\#',
};
// Keep each accent command and its letter together so bibliography styles can sort names
// and change case without separating them. Letter-named commands need a delimiter before the letter.
const accents: Readonly<Record<string, string>> = {
  '\u0300': '`', '\u0301': "'", '\u0302': '^', '\u0303': '~', '\u0304': '=', '\u0306': 'u ',
  '\u0307': '.', '\u0308': '"', '\u030a': 'r ', '\u030b': 'H ', '\u030c': 'v ', '\u0323': 'd ',
  '\u0327': 'c ', '\u0328': 'k ', '\u0331': 'b ',
};
function text(value: string): string {
  return plain(value).replace(/[{}\\~^%$&_#]|\p{Script=Latin}\p{M}*/gu, token => {
    if (special[token]) return special[token]!;
    // A Latin letter with exactly one supported mark has an unambiguous TeX spelling.
    // Keep other scripts and entire multi-accent clusters intact rather than dropping a mark.
    const letters = token.normalize('NFD');
    if (letters.length === 2 && /^[A-Za-z]/.test(letters)) {
      const accent = accents[letters[1]!];
      if (accent) return '{\\' + accent + letters[0] + '}';
    }
    return token;
  });
}

function authorName(name: string): string {
  const literal = text(name);
  // One stored author is one BibTeX name, including a group whose name contains the separator "and".
  return /(?:^|\s)and(?:$|\s)/iu.test(literal) || /^others$/i.test(literal) ? '{' + literal + '}' : literal;
}

// DOI and eprint are verbatim identifiers in bibliography tools: changing an underscore to a
// TeX text escape breaks link resolution. Encode literal braces/backslashes as URL bytes.
function identifier(value: string): string {
  return plain(value).replace(/[{}\\]/gu, ch => encodeURIComponent(ch));
}

export function serializeBibtex(paper: BibtexMetadata, citeKey: string): string {
  if (!/^[a-zA-Z0-9]+$/.test(citeKey)) throw new Error('Invalid generated BibTeX citation key');
  const fields: string[] = [];
  const title = text(paper.title);
  if (title) fields.push('  title = {{' + title + '}}');
  const authors = paper.authors.map(authorName).filter(Boolean);
  if (authors.length) fields.push('  author = {' + authors.join(' and ') + '}');
  if (Number.isSafeInteger(paper.year)) fields.push('  year = {' + paper.year + '}');
  const eprint = identifier(paper.arxivId ?? '');
  if (eprint) {
    const version = paper.arxivVersion;
    const appendVersion = !/v\d+$/i.test(eprint) && version !== null && Number.isSafeInteger(version) && version > 0;
    fields.push('  eprint = {' + eprint + (appendVersion ? 'v' + version : '') + '}', '  archivePrefix = {arXiv}');
  }
  const doi = identifier(paper.doi ?? '');
  if (doi) fields.push('  doi = {' + doi + '}');
  return '@misc{' + citeKey + ',\n' + (fields.length ? fields.join(',\n') + '\n' : '') + '}\n';
}

// A few widespread Latin letters have no decomposition even under NFKD. The exported field
// keeps the original spelling. We don't guess pronunciations for other writing systems.
const latin: Readonly<Record<string, string>> = { æ: 'ae', œ: 'oe', ß: 'ss', ø: 'o', ł: 'l', ð: 'd', þ: 'th', đ: 'd' };
function ascii(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[æœßøłðþđ]/gu, ch => latin[ch]!);
}

function keyBase(paper: BibtexKeyPaper): string {
  const name = plain(paper.authors.find(a => a.trim()) ?? '');
  const comma = name.indexOf(',');
  const surname = comma >= 0 ? name.slice(0, comma) : name.split(' ').at(-1) ?? '';
  const family = ascii(surname).replace(/[^a-z0-9]/g, '').slice(0, 40);
  const word = ascii(paper.title).match(/[a-z0-9]+/)?.[0].slice(0, 40) ?? '';
  const year = Number.isSafeInteger(paper.year) && paper.year! >= 0 ? String(paper.year) : '';
  return (family || (year || !word ? 'paper' : '')) + year + word;
}

/** 1 → a, 26 → z, 27 → aa. */
function suffix(n: number): string {
  let letters = '';
  while (n > 0) {
    n--;
    letters = String.fromCharCode(97 + n % 26) + letters;
    n = Math.floor(n / 26);
  }
  return letters;
}

/** Allocate in stable import order regardless of Library sorting. Check all assigned keys: a
 * natural key (e.g. "grid2024mapa") can collide with another base's suffixed key. */
export function assignBibtexKeys(papers: readonly BibtexKeyPaper[]): Map<string, string> {
  const sorted = [...papers].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keys = new Map<string, string>();
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  for (const paper of sorted) {
    const base = keyBase(paper);
    let n = nextSuffix.get(base) ?? 0;
    let key = base + suffix(n);
    while (used.has(key)) key = base + suffix(++n);
    used.add(key);
    nextSuffix.set(base, n + 1);
    keys.set(paper.id, key);
  }
  return keys;
}

// --- BibTeX import: a Zotero/BibLaTeX-exported bibliography, body-less like RIS (feat 14). ---
// Reuses RisRecordSchema so parsed records flow through papers.importRis exactly like RIS (source 'ris').
// R3 parity: an arXiv id is adopted only with explicit provenance; a bare eprint or number never promotes.
export const BIBTEX_MAX_BYTES = RIS_MAX_BYTES;
export const BIBTEX_MAX_RECORDS = RIS_MAX_RECORDS;
const BIB_ARXIV_DOI = '10.48550/arxiv.';

/** Undo the serializer's punctuation escapes, strip case-protection braces, and collapse whitespace; the schema rejects control characters. */
function clean(value: string | undefined): string {
  if (value === undefined) return '';
  return value.replace(/\\([%$&_#])/gu, '$1').replace(/[{}]/gu, '').replace(/\s+/gu, ' ').trim();
}

/** "Last, First" → "First Last"; a name with no comma, or with a suffix (2+ commas), stays as written. */
function displayName(raw: string): string {
  const name = clean(raw);
  const parts = name.split(',');
  if (parts.length === 2) {
    const last = parts[0]!.trim();
    const first = parts[1]!.trim();
    if (last && first) return first + ' ' + last;
  }
  return name;
}

/** Split an author field on " and " outside braces, so a braced group name keeps its own "and". */
function splitAuthors(raw: string | undefined): string[] {
  if (!raw) return [];
  const names: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (depth === 0) {
      const m = /^\s+and\s+/iu.exec(raw.slice(i));
      if (m) { names.push(cur); cur = ''; i += m[0].length - 1; continue; }
    }
    cur += ch;
  }
  names.push(cur);
  return names.map(displayName).filter(n => n.length > 0 && !/^others$/i.test(n));
}

function yearOf(value: string | undefined): number | null {
  if (!value) return null;
  const m = /(?<!\d)(\d{4})(?!\d)/u.exec(value);
  return m ? Number(m[1]) : null;
}

type Fields = Map<string, string>;

function bibArxivRef(fields: Fields, doi: string | null) {
  if (doi?.startsWith(BIB_ARXIV_DOI)) { const r = parseArxivInput(doi.slice(BIB_ARXIV_DOI.length)); if (r) return r; }
  const prefix = clean(fields.get('archiveprefix') ?? fields.get('eprinttype')).toLowerCase();
  const eprint = clean(fields.get('eprint'));
  if (eprint && prefix === 'arxiv') { const r = parseArxivInput(eprint); if (r) return r; }
  // parseArxivInput validates the arxiv.org host/path; a bare number or a non-arXiv URL stays null.
  for (const f of ['eprint', 'note', 'journal', 'journaltitle', 'url', 'howpublished']) {
    const v = clean(fields.get(f));
    if (!v) continue;
    if (/^arxiv:/i.test(v)) { const r = parseArxivInput(v.slice(6).trim()); if (r) return r; }
    if (/^https?:\/\//i.test(v)) { const r = parseArxivInput(v); if (r) return r; }
  }
  return null;
}

function toRecord(fields: Fields) {
  const title = clean(fields.get('title'));
  if (!title) throw new Error('BibTeX 항목에 title 필드가 없습니다.');
  const authors = splitAuthors(fields.get('author'));
  const year = yearOf(fields.get('year') ?? fields.get('date'));
  let doi: string | null = null;
  const rawDoi = clean(fields.get('doi'));
  if (rawDoi) {
    doi = canonicalDoi(rawDoi);
    if (!doi) throw new Error('doi 필드의 DOI 형식을 확인해 주세요.');
  }
  const ref = bibArxivRef(fields, doi);
  const parsed = RisRecordSchema.safeParse({
    title, authors, year, doi, arxivId: ref?.id ?? null, arxivVersion: ref?.version ?? null,
  });
  if (!parsed.success) throw new Error('제목, 저자 또는 식별자의 형식과 길이를 확인해 주세요.');
  return parsed.data;
}

/** Read `field = {…}`, `field = "…"`, or `field = bareword`, comma-separated; the citekey (up to the first comma) is skipped. First value for a field wins. */
function parseEntryBody(body: string): Fields {
  const fields: Fields = new Map();
  let i = 0;
  let depth = 0;
  for (; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) { i++; break; }
  }
  while (i < body.length) {
    while (i < body.length && (/\s/u.test(body[i]!) || body[i] === ',')) i++;
    let key = '';
    while (i < body.length && /[A-Za-z0-9_-]/u.test(body[i]!)) { key += body[i]; i++; }
    while (i < body.length && /\s/u.test(body[i]!)) i++;
    if (body[i] !== '=') {
      depth = 0;
      while (i < body.length && !(body[i] === ',' && depth === 0)) {
        if (body[i] === '{') depth++; else if (body[i] === '}') depth = Math.max(0, depth - 1);
        i++;
      }
      continue;
    }
    i++;
    while (i < body.length && /\s/u.test(body[i]!)) i++;
    let val = '';
    if (body[i] === '{') {
      let d = 0;
      do { const ch = body[i]!; if (ch === '{') d++; else if (ch === '}') d--; val += ch; i++; } while (i < body.length && d > 0);
      val = val.slice(1, -1);
    } else if (body[i] === '"') {
      i++;
      let d = 0;
      while (i < body.length) {
        const ch = body[i]!;
        if (ch === '{') d++; else if (ch === '}') d = Math.max(0, d - 1);
        else if (ch === '"' && d === 0) { i++; break; }
        val += ch; i++;
      }
    } else {
      let d = 0;
      while (i < body.length && !(body[i] === ',' && d === 0)) {
        const ch = body[i]!;
        if (ch === '{') d++; else if (ch === '}') d = Math.max(0, d - 1);
        val += ch; i++;
      }
    }
    if (key && !fields.has(key.toLowerCase())) fields.set(key.toLowerCase(), val);
    while (i < body.length && /\s/u.test(body[i]!)) i++;
    if (body[i] === ',') i++;
  }
  return fields;
}

/**
 * Parse a BibTeX/BibLaTeX file into import records. @comment/@string/@preamble and unterminated entries are
 * skipped. Brace-delimited entries (the Zotero default) are expected; a `}` inside a quoted value is not supported.
 */
export function parseBibtex(input: string): RisItem[] {
  if (input.length > BIBTEX_MAX_BYTES || new TextEncoder().encode(input).length > BIBTEX_MAX_BYTES)
    throw new Error('BibTeX 파일은 2 MiB까지 열 수 있습니다.');
  const src = input.replace(/^﻿/u, '');
  const items: RisItem[] = [];
  let i = 0;
  let line = 1;
  let scanned = 0;
  const lineAt = (pos: number) => { for (let k = scanned; k < pos; k++) if (src[k] === '\n') line++; scanned = pos; return line; };
  while (i < src.length) {
    const at = src.indexOf('@', i);
    if (at < 0) break;
    const m = /^@([A-Za-z]+)[ \t]*[{(]/u.exec(src.slice(at));
    if (!m) { i = at + 1; continue; }
    const type = m[1]!.toLowerCase();
    const openPos = at + m[0].length - 1;
    const open = src[openPos]!;
    let depth = open === '{' ? 1 : 0;
    let end = -1;
    for (let j = openPos + 1; j < src.length; j++) {
      const ch = src[j]!;
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (open === '{' && depth === 0) { end = j; break; } }
      else if (ch === ')' && open === '(' && depth === 0) { end = j; break; }
    }
    if (end < 0) { i = openPos + 1; continue; }
    const startLine = lineAt(at);
    i = end + 1;
    if (type === 'comment' || type === 'string' || type === 'preamble') continue;
    if (items.length >= BIBTEX_MAX_RECORDS) throw new Error('BibTeX 파일은 한 번에 2,000개 항목까지 열 수 있습니다.');
    const fields = parseEntryBody(src.slice(openPos + 1, end));
    const titleGuess = clean(fields.get('title')).slice(0, 4_000);
    try {
      const record = toRecord(fields);
      items.push({ line: startLine, title: record.title, record });
    } catch (e) {
      items.push({ line: startLine, title: titleGuess, error: (e as Error).message });
    }
  }
  return items;
}
