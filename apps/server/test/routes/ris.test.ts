import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { parseRis, type RisRecord } from '@study-paper/shared/ris';
import { startTestServer, type TestServer } from '../helpers/server';
import { FakeArxivSource, freshId, importAndWait, paperRow, useSource } from '../ingest/helpers';
import { ingestService } from '../../src/ingest/pipeline';

const blank = { authors: [], year: null, doi: null, arxivId: null, arxivVersion: null };
describe('local RIS bibliography import', () => {
  let s: TestServer;
  beforeAll(async () => { s = await startTestServer({ env: 'test' }); });
  afterAll(async () => { await s.close(); });
  const send = async (r: Pick<RisRecord, 'title'> & Partial<RisRecord>) => {
    const response = await s.req('/api/papers/import-ris', { method: 'POST',
      headers: { 'X-SP-Token': s.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...blank, ...r }) });
    return { status: response.status, data: JSON.parse(response.text) };
  };
  it('stores just metadata, survives restart, and enriches a matching RIS title once', async () => {
    const { data: a } = await send({ title: 'Café  mapping', authors: ['Doe, Q.'] });
    expect(a).toMatchObject({ existing: false });
    expect(existsSync(s.deps.paths.paperDir(a.paperId))).toBe(false);
    s = await s.restart();
    expect((await Promise.all([1, 2].map(() => send({ title: 'CAFE\u0301 mapping', authors: ['Q. Doe'], doi: 'https://doi.org/10.1234/ABC', year: 2024 }))))
      .map(r => r.data)).toEqual([1, 2].map(() => ({ paperId: a.paperId, existing: true })));
    expect((await send({ title: 'Other title', doi: 'doi:10.1234/abc' })).data.paperId).toBe(a.paperId);
    expect(paperRow(s.deps, a.paperId)).toMatchObject({ source: 'ris', title: 'Café  mapping', authorsJson: '["Doe, Q."]', year: 2024,
      doi: '10.1234/abc', ingestStatus: 'done', pdfSha256: null, contextReadyAt: null, readableAt: null });
    expect(s.deps.sqlite.prepare('SELECT count(*) as n FROM jobs WHERE paperId=?').get(a.paperId)).toEqual({ n: 0 });
    const res = await s.req('/api/papers/' + a.paperId + '/export.md', { headers: { 'X-SP-Token': s.token } });
    expect(res.text).toContain('출처: RIS 서지 정보');
  });
  it('keeps independently identified papers separate; ambiguous names and conflicting IDs/editions fail without writes', async () => {
    const id = freshId();
    const { data: a } = await send({ title: 'Shared paper title', doi: '10.1234/one', arxivId: id, arxivVersion: 2 });
    const { data: b } = await send({ title: 'Shared paper title', doi: '10.1234/two' });
    expect(a.paperId).not.toBe(b.paperId);
    for (const fields of [{ doi: '10.1234/two', arxivId: id }, { arxivId: id, arxivVersion: 3 }]) {
      const res = await send({ title: 'Shared paper title', ...fields });
      expect(res.status).toBe(409);
      expect(res.data.error.details.reason).toBe('ris_identity_conflict');
    }
    expect((await send({ title: 'Shared paper title' })).data.error.details.reason).toBe('ris_ambiguous_title');
    expect(s.deps.sqlite.prepare('SELECT count(*) AS n FROM papers WHERE title=?').get('Shared paper title')).toEqual({ n: 2 });
    s.deps.sqlite.prepare('UPDATE papers SET deletingAt=1 WHERE id=?').run(b.paperId);
    expect((await send({ title: 'Shared paper title', doi: '10.1234/two' })).data.error.details.reason).toBe('ris_deleting');
  });
  it.each([
    { source: 'upload', identifier: { doi: '10.1234/separate-editorial' } },
    { source: 'ris', identifier: { arxivId: '2405.00123', arxivVersion: 2 } },
  ])('flags an identified record when only its title matches an unidentified $source', async ({ source, identifier }) => {
    const title = 'Editorial ' + source;
    const oldId = 'old-' + source;
    s.deps.sqlite.prepare("INSERT INTO papers(id,source,title,ingestStatus,createdAt,updatedAt) VALUES (?,?,?,'done',1,1)").run(oldId, source, title);
    const before = paperRow(s.deps, oldId);
    const incoming = { title, authors: ['Example, R.'], year: 2025, ...identifier };
    const res = await send(incoming);
    expect(res.status).toBe(409);
    expect(res.data.error.details).toMatchObject({ reason: 'ris_duplicate_candidate', paperId: oldId, ...identifier });
    expect(paperRow(s.deps, oldId)).toEqual(before);
    expect((await send({ title })).data).toEqual({ paperId: oldId, existing: true });
    // After disambiguating the source title the original identifiers and metadata can still be imported.
    const corrected = { ...incoming, title: title + ' – special issue' };
    const saved = await send(corrected);
    expect(saved.data.existing).toBe(false);
    expect(paperRow(s.deps, saved.data.paperId)).toMatchObject({ ...identifier, year: 2025, authorsJson: JSON.stringify(incoming.authors) });
  });
  it.each(['ID', 'AN'])('keeps a local %s distinct from an unrelated arXiv paper with that number', async tag => {
    const arxivId = freshId();
    const original = await send({ title: 'arXiv paper ' + tag, arxivId });
    const [item] = parseRis(['TY  - JOUR', 'TI  - Independent work ' + tag, tag + '  - ' + arxivId, 'ER  -'].join('\n'));
    const added = await send(item!.record!);
    expect(added.data.existing).toBe(false);
    expect(added.data.paperId).not.toBe(original.data.paperId);
    expect(paperRow(s.deps, added.data.paperId)?.arxivId).toBeNull();
    expect(paperRow(s.deps, original.data.paperId)?.arxivId).toBe(arxivId);
  });
  it('later explicit arXiv import reuses a citation and its pinned version without losing user data', async () => {
    const id = freshId();
    const source = new FakeArxivSource({ [id]: { version: 3 } });
    useSource(s.deps, source);
    const { data } = await send({ title: 'Local citation', arxivId: id, arxivVersion: 2, doi: '10.1234/local-doi' });
    const paperId = data.paperId;
    s.deps.sqlite.prepare("UPDATE papers SET status='reading', tagsJson='[\"local\"]' WHERE id=?").run(paperId);
    expect(ingestService(s.deps).importArxiv(id + 'v3')).toMatchObject({ existing: true, existingVersion: 2, requestedVersion: 3 });
    expect(source.calls).toEqual({ metadata: 0, pdf: 0 });
    const imported = await importAndWait(s.deps, id);
    expect(imported.res).toMatchObject({ existing: false, paperId });
    expect(imported.paper).toMatchObject({ source: 'arxiv', arxivVersion: 2, ingestStatus: 'done', doi: '10.1234/local-doi',
      status: 'reading', tagsJson: '["local"]', readableAt: expect.any(Number) });
    expect(source.calls).toEqual({ metadata: 1, pdf: 1 });
    expect((await send({ title: 'RIS title', arxivId: id })).data).toEqual({ existing: true, paperId });
    expect(paperRow(s.deps, paperId)?.title).toBe(imported.paper.title);
  });
});
