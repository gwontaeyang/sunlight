import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReferenceComparisonResponse } from '@study-paper/shared/contracts/api';
import { papers, paperReferences } from '../../src/db/schema';
import { referenceIds } from '../../src/ingest/latexml';
import { startTestServer, type TestServer } from '../helpers/server';

let server: TestServer;
beforeEach(async () => {
  vi.stubEnv('SP_NETWORK', 'off');
  server = await startTestServer({ env: 'test' });
  for (const id of ['a', 'b']) paper(id);
});
afterEach(async () => { await server.close(); vi.unstubAllEnvs(); });

function paper(id: string, fields: Partial<typeof papers.$inferInsert> = {}) {
  server.deps.db.insert(papers).values({
    id, title: id.toUpperCase(), source: 'arxiv', ingestStatus: 'done', createdAt: 1, updatedAt: 1, ...fields,
  }).run();
}
function ref(paperId: string, ordinal: number, fields: Partial<typeof paperReferences.$inferInsert> = {}) {
  const id = paperId + ordinal;
  server.deps.db.insert(paperReferences).values({
    id, paperId, ordinal, rawText: 'Synthetic bibliography', ...fields,
  }).run();
  return id;
}
const request = (a = 'a', b = 'b') => server.req('/api/papers/' + a + '/references/compare/' + b, { headers: { 'X-SP-Token': server.token } });
async function compare(a = 'a', b = 'b') {
  const r = await request(a, b);
  expect(r.status, r.text).toBe(200);
  return ReferenceComparisonResponse.parse(JSON.parse(r.text));
}

it('confirms A citing B, groups repeated shared records and retains every jump target, with networking off', async () => {
  server.deps.sqlite.prepare("UPDATE papers SET arxivId = '2301.00009', arxivVersion = 2 WHERE id = 'b'").run();
  paper('copy', { doi: '10.1234/COMMON' });
  ref('a', 5, { doi: 'doi: 10.1234/Common' });
  ref('a', 1, { arxivId: 'arXiv:2301.00009v2' });
  ref('a', 2, { doi: 'https://dx.doi.org/10.1234/C%6Fmmon' });
  ref('b', 7, { doi: '10.1234/common' });
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    const data = await compare();
    expect(data.direct.map(r => r.id)).toEqual(['a1']);
    expect(data.common.map(g => [g.matchedBy, g.current.map(r => r.id), g.other.map(r => r.id), g.inLibraryPaperId]))
      .toEqual([['doi', ['a2', 'a5'], ['b7'], 'copy']]);
    expect(data.unresolved).toEqual([]);
    expect((await compare('b', 'a')).direct).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally { fetchSpy.mockRestore(); }
});

it('reports no common or direct citations for disjoint valid IDs', async () => {
  ref('a', 1, { arxivId: '2301.00011' });
  ref('b', 1, { doi: '10.1234/other' });
  expect(await compare()).toMatchObject({ common: [], direct: [], unresolved: [] });
});

it('never matches a title, a raw-text-only identifier, a stored library pointer, or a spoofed DOI resolver', async () => {
  paper('copy');
  ref('a', 1, { title: 'Equal title', rawText: 'arXiv:2301.00010v2', inLibraryPaperId: 'copy' });
  ref('b', 1, { title: 'Equal title', arxivId: '2301.00010v2' });
  ref('a', 2, { doi: 'https://doi.org.other.example/10.1111/x' });
  ref('b', 2, { doi: '10.1111/x' });
  ref('a', 3, { doi: 'https://doi.org/10.1111/x?suffix=not-a-doi' });
  const data = await compare();
  expect(data.common).toEqual([]);
  expect(data.unresolved.map(r => [r.reference.id, r.reason])).toEqual([['a1', 'missing_id'], ['a2', 'missing_id'], ['a3', 'missing_id']]);
});

it('recovers explicit versions for the same stored arXiv base from real LaTeXML ingestion, even with equal DOI', async () => {
  server.deps.sqlite.prepare("UPDATE papers SET arxivId = '2301.00011', arxivVersion = 2, doi = '10.1234/work' WHERE id = 'b'").run();
  for (const [side, version] of [['a', 1], ['b', 2]] as const) {
    const rawText = 'arXiv:2301.00011v' + version + ', doi:10.1234/work.';
    const ids = referenceIds(rawText);
    ref(side, 1, { ...ids, rawText });
  }
  const data = await compare();
  expect(data.direct).toEqual([]);
  expect(data.common).toEqual([]);
  expect(data.unresolved.map(r => [r.reference.id, r.reason])).toEqual([['a1', 'version_mismatch'], ['b1', 'version_mismatch']]);
});

it('distinguishes matching explicit revisions, work-only arXiv matches and unknown revisions', async () => {
  ref('a', 1, { arxivId: 'https://arxiv.org/abs/math.GT/0309136v2' });
  ref('b', 2, { arxivId: 'math/0309136', rawText: 'arXiv: math.GT/0309136v2.' });
  ref('a', 2, { arxivId: '2301.00012' });
  ref('b', 3, { arxivId: '2301.00012', rawText: 'Other paper: arXiv:2301.00033v2; publisher.example/arxiv.org/abs/2301.00012v4' });
  ref('a', 3, { arxivId: '2301.00013' });
  ref('b', 4, { arxivId: '2301.00013v2' });
  const data = await compare();
  expect(data.common.map(g => [g.current[0]!.id, g.matchedBy])).toEqual([['a1', 'arxiv-version'], ['a2', 'arxiv-work']]);
  expect(data.unresolved.map(r => [r.reference.id, r.reason])).toEqual([['a3', 'version_unknown'], ['b4', 'version_unknown']]);
});

it('distinguishes a bare citation of a library work from a citation of its installed revision', async () => {
  server.deps.sqlite.prepare("UPDATE papers SET arxivId = '2301.00020', arxivVersion = 3 WHERE id = 'b'").run();
  ref('a', 1, { arxivId: '2301.00020' });
  ref('a', 2, { arxivId: '2301.00020v3' });
  ref('a', 3, { arxivId: '2301.00020v2' });
  ref('a', 4, { arxivId: '2301.00025' });
  ref('b', 1, { arxivId: '2301.00025' });
  paper('copy', { arxivId: '2301.00025', arxivVersion: 2 });
  const data = await compare();
  expect(data.direct.map(r => [r.id, r.matchedBy])).toEqual([['a1', 'arxiv-work'], ['a2', 'arxiv-version']]);
  expect(data.unresolved.map(r => [r.reference.id, r.reason])).toEqual([['a3', 'version_mismatch']]);
  expect(data.common).toMatchObject([{ matchedBy: 'arxiv-work', inLibraryPaperId: 'copy', libraryVersionUnconfirmed: true }]);
});

it('does not link a work to the wrong library revision or pick a copy with an ambiguous DOI', async () => {
  for (const id of ['a', 'b']) {
    ref(id, 1, { arxivId: '2301.00010v1' });
    ref(id, 2, { doi: '10.1234/duplicate' });
  }
  paper('newer', { arxivId: '2301.00010', arxivVersion: 2 });
  paper('dup1', { doi: '10.1234/DUPLICATE' });
  paper('dup2', { doi: '10.1234/duplicate' });
  expect((await compare()).common.map(g => g.inLibraryPaperId)).toEqual([null, null]);
  server.deps.sqlite.prepare("UPDATE papers SET deletingAt = 1 WHERE id = 'dup1'").run();
  expect((await compare()).common.map(g => g.inLibraryPaperId)).toEqual([null, 'dup2']);
});

it('does not merge incompatible identifiers through a less specific DOI-only counterpart', async () => {
  server.deps.sqlite.prepare("UPDATE papers SET doi = '10.1234/same' WHERE id = 'b'").run();
  ref('a', 1, { doi: '10.1234/same', arxivId: '2301.00011v1' });
  ref('a', 2, { doi: '10.1234/same', arxivId: '2301.00013v1' });
  ref('b', 3, { doi: '10.1234/same' });
  const data = await compare();
  expect(data.common).toEqual([]);
  expect(data.direct).toEqual([]);
  expect(data.unresolved.map(x => [x.reference.id, x.reason])).toEqual([['a1', 'conflicting_ids'], ['a2', 'conflicting_ids'], ['b3', 'conflicting_ids']]);
});

it('returns upload provenance and zero indexed entries when a PDF has no bibliography', async () => {
  paper('upload', { source: 'upload' });
  ref('a', 1, { rawText: 'Same title as the upload', title: 'UPLOAD' });
  const data = await compare('a', 'upload');
  expect(data.other).toEqual({ id: 'upload', title: 'UPLOAD', source: 'upload', referenceCount: 0, hasIdentifier: false });
  expect(data.direct).toEqual([]);
  expect(data.common).toEqual([]);
  expect(data.unresolved.map(x => x.reason)).toEqual(['missing_id']);
});

it('rejects self-comparison and never returns deleted or missing papers on either side', async () => {
  expect((await request('a', 'a')).status).toBe(400);
  expect((await request('a', 'missing')).status).toBe(404);
  server.deps.sqlite.prepare("UPDATE papers SET deletingAt = 1 WHERE id = 'a'").run();
  expect((await request('a', 'b')).status).toBe(404);
  expect((await request('b', 'a')).status).toBe(404);
});
