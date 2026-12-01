import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_LINKS_PAPER_ID as b, SEED_PAPER_ID as a } from '../../src/dev/seedFixture';
import { startTestServer, type TestServer } from '../helpers/server';

describe('researcher-authored paper relations', () => {
  let s: TestServer;
  beforeAll(async () => { s = await startTestServer({ env: 'test', papers: ['m1', 'links'] }); });
  afterAll(async () => { await s.close(); });
  const path = (id: string) => '/api/papers/' + id + '/relations';
  const item = (id: string) => '/api/relations/' + id;
  const call = (url: string, method = 'GET', body?: unknown) =>
    s.req(url, { method, headers: { 'X-SP-Token': s.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  const fields = { stance: 'disputes', note: 'My observations', sourcePage: 2, targetPage: 1 };
  const count = (table: 'paper_references' | 'citations' | 'llm_calls') => s.deps.sqlite.prepare('SELECT count(*) AS n FROM ' + table).get();

  it('preserves both directions and separate interpretations while leaving the bibliography, citations and AI ledger alone', async () => {
    const original = [count('paper_references'), count('citations'), count('llm_calls')];
    const r = await call(path(a), 'POST', { targetPaperId: b, ...fields });
    expect(r.status).toBe(201);
    const forward = JSON.parse(r.text);
    expect(forward).toMatchObject({ source: { id: a }, target: { id: b }, origin: 'manual', ...fields });
    const reverse = JSON.parse((await call(path(b), 'POST', { targetPaperId: a, stance: 'supports', note: 'Independent claim' })).text);
    for (const id of [a, b]) {
      const rows = JSON.parse((await call(path(id))).text).relations;
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining([forward, reverse]));
    }
    const modified = await call(item(forward.id), 'PUT', { stance: 'related', note: 'Revised interpretation', targetPage: 1 });
    expect(JSON.parse(modified.text)).toMatchObject({ id: forward.id, source: { id: a }, target: { id: b }, sourcePage: null, targetPage: 1, stance: 'related' });
    expect((await call(item(forward.id), 'DELETE')).status).toBe(204);
    expect(JSON.parse((await call(path(b))).text)).toEqual({ relations: [reverse] });
    expect((await call(item(reverse.id), 'DELETE')).status).toBe(204);
    expect(original).toEqual([count('paper_references'), count('citations'), count('llm_calls')]);
  });

  it('rejects self-links, fabricated origins, invalid pages and unknown papers', async () => {
    for (const values of [{ targetPaperId: a }, { origin: 'automatic' }, { sourcePage: 0 }, { targetPage: 999 }, { stance: 'citation' }, { note: '  ' }]) {
      expect((await call(path(a), 'POST', { targetPaperId: b, ...fields, ...values })).status).toBe(400);
    }
    expect((await call(path(a), 'POST', { ...fields, targetPaperId: 'absent' })).status).toBe(404);
  });

  it.each(['source', 'target'])('supports papers without PDFs and excludes or cascades relations when the %s paper is removed', async side => {
    const onlyMetadata = 'metadata-' + side;
    s.deps.sqlite.prepare("INSERT INTO papers(id,source,title,ingestStatus,createdAt,updatedAt) VALUES (?,'ris','Bibliography only','done',1,1)").run(onlyMetadata);
    const from = side === 'source' ? onlyMetadata : a, to = side === 'target' ? onlyMetadata : a;
    const body = { targetPaperId: to, stance: 'related', note: 'Worth reading together' };
    expect((await call(path(from), 'POST', { ...body, [side + 'Page']: 1 })).status).toBe(400);
    const relation = JSON.parse((await call(path(from), 'POST', body)).text);
    expect(relation.sourcePage).toBeNull();
    s.deps.sqlite.prepare('UPDATE papers SET deletingAt=1 WHERE id=?').run(onlyMetadata);
    expect((await call(path(onlyMetadata))).status).toBe(404);
    expect(JSON.parse((await call(path(a))).text)).toEqual({ relations: [] });
    expect((await call(path(from), 'POST', body)).status).toBe(404);
    expect((await call(item(relation.id), 'PUT', { stance: 'supports', note: 'Wrong' })).status).toBe(404);
    expect((await call(item(relation.id), 'DELETE')).status).toBe(404);
    s.deps.sqlite.prepare('DELETE FROM papers WHERE id=?').run(onlyMetadata);
    expect(s.deps.sqlite.prepare('SELECT id FROM paper_relations WHERE id=?').get(relation.id)).toBeUndefined();
  });
});
