// Join persisted bibliographies, never the online lookup, generated answers or fuzzy title search.
import { asc, eq, isNull } from 'drizzle-orm';
import type { ApiResponse } from '@study-paper/shared/contracts/api';
import type { Db } from './db/client';
import { paperReferences as refs, papers } from './db/schema';
import { HttpError, notFound } from './deps';
import { parseArxivInput } from './ingest/arxivId';
import { doiOf } from './ingest/doi';

type Result = ApiResponse<'references.compare'>;
type Entry = Result['common'][number]['current'][number];
type Reason = Result['unresolved'][number]['reason'];
type Match = Result['common'][number]['matchedBy'];
type Identity = { doi: string | null; arxiv: string | null; version: number | null; conflict: boolean };

function canonicalDoi(input: string | null): string | null {
  if (!input) return null;
  let s = input.trim();
  const prefix = /^https?:\/\/(?:dx\.)?doi\.org\//i.exec(s);
  if (prefix) {
    s = s.slice(prefix[0].length);
    if (/[?#]/.test(s)) return null;
    try { s = decodeURIComponent(s); } catch { return null; }
  } else {
    s = s.replace(/^doi:\s*/i, '');
  }
  return doiOf(s)?.toLowerCase() ?? null;
}

function identity(row: { doi: string | null; arxivId: string | null; arxivVersion?: number | null; rawText?: string }): Identity {
  const arxiv = row.arxivId && parseArxivInput(row.arxivId);
  const versions = new Set<number>();
  if (arxiv) {
    if (arxiv.version != null) versions.add(arxiv.version);
    if (row.arxivVersion != null) versions.add(row.arxivVersion);
    // The LaTeXML index historically saved the bare ID. Recover a version *only* for that
    // very same stored ID. A paper with an empty identifier never gets matched from its prose.
    if (row.rawText) {
      const revision = /(?<![a-z\d./_-])(?:arxiv:\s*|(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\/)([a-z\d.-]+(?:\/[\d]+)?v[1-9]\d*)(?![a-z\d])/gi;
      for (const m of row.rawText.matchAll(revision)) {
        const cited = parseArxivInput(m[1]!);
        if (cited?.id === arxiv.id && cited.version != null) versions.add(cited.version);
      }
    }
  }
  return { doi: canonicalDoi(row.doi), arxiv: arxiv ? arxiv.id : null, version: versions.values().next().value ?? null, conflict: versions.size > 1 };
}

function relation(a: Identity, b: Identity): Match | Reason | null {
  const doi = a.doi !== null && a.doi === b.doi;
  const arxiv = a.arxiv !== null && a.arxiv === b.arxiv;
  if (!doi && !arxiv) return null;
  if (a.conflict || b.conflict || (a.doi && b.doi && !doi) || (a.arxiv && b.arxiv && !arxiv)) return 'conflicting_ids';
  if (arxiv && a.version !== null && b.version !== null && a.version !== b.version) return 'version_mismatch';
  if (doi) return 'doi';
  return a.version === b.version ? (a.version === null ? 'arxiv-work' : 'arxiv-version') : 'version_unknown';
}

/** A library file has a known edition. A citation without an edition can identify that work,
 * but cannot assert that this exact revision is the cited one. Two independent citations stay strict. */
function relationToCopy(cited: Identity, copy: Identity) {
  const match = relation(cited, copy);
  return match === 'version_unknown' && cited.version === null ? 'arxiv-work' : match;
}

const isMatch = (r: ReturnType<typeof relation>): r is Match => r === 'doi' || r === 'arxiv-version' || r === 'arxiv-work';

function keys(id: Identity): string[] {
  const result: string[] = [];
  if (id.doi) result.push('doi:' + id.doi);
  if (id.arxiv) result.push('arxiv:' + id.arxiv);
  return result;
}

function indexByIdentifier<T extends { identity: Identity }>(rows: T[]) {
  const index = new Map<string, T[]>();
  for (const row of rows) for (const key of keys(row.identity)) {
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  return (id: Identity) => new Set(keys(id).flatMap(k => index.get(k) ?? []));
}

/** Reject ambiguous links through an incomplete identifier (e.g. a DOI-only entry shared by two revisions). */
function combine(rows: Identity[]): Identity | 'conflicting_ids' | 'version_mismatch' {
  const dois = new Set(rows.flatMap(n => n.doi ? [n.doi] : []));
  const arxivs = new Set(rows.flatMap(n => n.arxiv ? [n.arxiv] : []));
  const versions = new Set(rows.flatMap(n => n.version === null ? [] : [n.version]));
  if (dois.size > 1 || arxivs.size > 1) return 'conflicting_ids';
  if (versions.size > 1) return 'version_mismatch';
  return { doi: [...dois][0] ?? null, arxiv: [...arxivs][0] ?? null, version: [...versions][0] ?? null, conflict: false };
}

function readRefs(db: Db, paperId: string): Entry[] {
  return db.select({ id: refs.id, ordinal: refs.ordinal, label: refs.label, title: refs.title,
    rawText: refs.rawText, doi: refs.doi, arxivId: refs.arxivId }).from(refs)
    .where(eq(refs.paperId, paperId)).orderBy(asc(refs.ordinal), asc(refs.id)).all();
}

interface Bucket {
  identity: Identity;
  entries: Entry[];
  links: Set<Bucket>;
  side: 'current' | 'other';
  reason: Reason | null;
  directIssue: Reason | null;
}

function groupRows(entries: Entry[], side: Bucket['side']): Bucket[] {
  const groups = new Map<string, Bucket>();
  for (const entry of entries) {
    const id = identity(entry);
    const key = JSON.stringify(id);
    const existing = groups.get(key);
    if (existing) existing.entries.push(entry);
    else groups.set(key, { identity: id, entries: [entry], links: new Set(), side,
      reason: id.conflict ? 'conflicting_ids' : !id.doi && !id.arxiv ? 'missing_id' : null, directIssue: null });
  }
  return [...groups.values()];
}

const entryOrder = (a: Entry, b: Entry) => a.ordinal - b.ordinal || a.id.localeCompare(b.id);
function flag(bucket: Bucket, reason: Reason) {
  const rank = { missing_id: 0, version_unknown: 1, version_mismatch: 2, conflicting_ids: 3 };
  if (!bucket.reason || rank[reason] > rank[bucket.reason]) bucket.reason = reason;
}

export function compareReferences(db: Db, id: string, otherId: string): Result {
  if (id === otherId) throw new HttpError(400, 'validation', '서로 다른 두 논문을 선택하세요.');
  const library = db.select({ id: papers.id, title: papers.title, source: papers.source, doi: papers.doi,
    arxivId: papers.arxivId, arxivVersion: papers.arxivVersion }).from(papers).where(isNull(papers.deletingAt)).all()
    .map(p => ({ ...p, identity: identity(p) }));
  const a = library.find(p => p.id === id), b = library.find(p => p.id === otherId);
  if (!a || !b) throw notFound('paper');
  const aRefs = readRefs(db, id), bRefs = readRefs(db, otherId);
  const summary = (p: typeof a, rows: Entry[]) => ({ id: p.id, title: p.title, source: p.source, referenceCount: rows.length,
    hasIdentifier: !p.identity.conflict && Boolean(p.identity.arxiv || p.identity.doi) });
  const result: Result = { current: summary(a, aRefs), other: summary(b, bRefs), direct: [], common: [], unresolved: [] };
  const current = groupRows(aRefs, 'current'), other = groupRows(bRefs, 'other');
  const candidates = indexByIdentifier(other), libraryCandidates = indexByIdentifier(library);
  const directBuckets: { node: Bucket; matchedBy: Match }[] = [];
  for (const left of current) {
    const direct = relationToCopy(left.identity, b.identity);
    if (isMatch(direct)) directBuckets.push({ node: left, matchedBy: direct });
    else left.directIssue = direct;
    for (const right of candidates(left.identity)) {
      const r = relation(left.identity, right.identity);
      if (isMatch(r)) { left.links.add(right); right.links.add(left); }
      else if (r) { flag(left, r); flag(right, r); }
    }
  }

  const directIdentity = combine([b.identity, ...directBuckets.map(({ node }) => node.identity)]);
  for (const { node, matchedBy } of directBuckets) {
    if (typeof directIdentity === 'string') node.directIssue = directIdentity;
    else result.direct.push(...node.entries.map(r => ({ ...r, matchedBy })));
  }

  // Shared identifiers can bridge DOI-only and arXiv-only duplicates. Keep every ordinal, but never
  // join two incompatible works/revisions through a third row carrying fewer identifiers.
  const seen = new Set<Bucket>();
  for (const start of current) {
    if (!start.links.size || seen.has(start)) continue;
    const group: Bucket[] = [], pending = [start];
    seen.add(start);
    while (pending.length) {
      const node = pending.pop()!;
      group.push(node);
      for (const link of node.links) if (!seen.has(link)) { seen.add(link); pending.push(link); }
    }
    const combined = combine(group.map(n => n.identity));
    if (typeof combined === 'string') {
      for (const node of group) flag(node, combined);
      continue;
    }
    const copies = [...libraryCandidates(combined)].filter(p => isMatch(relationToCopy(combined, p.identity)));
    const left: Entry[] = [], right: Entry[] = [];
    let matchedBy: Match = 'arxiv-work';
    for (const node of group) {
      (node.side === 'current' ? left : right).push(...node.entries);
      node.reason = null; // a unique, compatible counterpart was found
      if (node.side === 'other' || matchedBy === 'doi') continue;
      for (const link of node.links) {
        const by = relation(node.identity, link.identity);
        if (by === 'doi') { matchedBy = by; break; }
        if (by === 'arxiv-version') matchedBy = by;
      }
    }
    const copy = copies.length === 1 ? copies[0] : null;
    result.common.push({ current: left.sort(entryOrder), other: right.sort(entryOrder), matchedBy, inLibraryPaperId: copy?.id ?? null,
      libraryVersionUnconfirmed: Boolean(copy && combined.version === null && copy.identity.version !== null && combined.arxiv === copy.identity.arxiv) });
  }
  for (const node of [...current, ...other]) {
    const reason = node.directIssue ?? node.reason;
    if (reason) for (const reference of node.entries) result.unresolved.push({ side: node.side, reference, reason });
  }
  result.direct.sort(entryOrder);
  result.common.sort((x, y) => entryOrder(x.current[0]!, y.current[0]!));
  result.unresolved.sort((x, y) => x.side === y.side ? entryOrder(x.reference, y.reference) : x.side === 'current' ? -1 : 1);
  return result;
}
