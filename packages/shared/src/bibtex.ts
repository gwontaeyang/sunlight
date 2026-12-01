// Local bibliography export. Preserve original spellings in UTF-8, using classic BibTeX accent forms where available.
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
