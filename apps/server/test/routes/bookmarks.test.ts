import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_LINKS_PAPER_ID as other, SEED_PAPER_ID as id } from '../../src/dev/seedFixture';
import { startTestServer, type TestServer } from '../helpers/server';

describe('user page bookmarks', () => {
  let s: TestServer;
  beforeAll(async () => { s = await startTestServer({ env: 'test', papers: ['m1', 'links'] }); });
  afterAll(async () => { await s.close(); });

  const call = (paper: string, method = 'GET', page?: number, name?: string) =>
    s.req(`/api/papers/${paper}/bookmarks${page === undefined ? '' : '/' + page}`, {
      method, headers: { 'X-SP-Token': s.token, ...(name === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: name === undefined ? undefined : JSON.stringify({ name }),
    });

  it('keeps names per paper and page, independent of structure, last position and section progress', async () => {
    const position = () => s.deps.sqlite.prepare('SELECT lastPositionJson FROM papers WHERE id=?').get(id);
    const initialPosition = position();
    expect((await call(id, 'PUT', 2, 'Methods')).status).toBe(200);
    expect((await call(id, 'PUT', 1, 'Limits')).status).toBe(200);
    expect((await call(id, 'PUT', 1, '  Background  ')).status).toBe(200);
    expect((await call(other, 'PUT', 1, 'Other paper')).status).toBe(200);
    s.deps.sqlite.prepare('DELETE FROM sections WHERE paperId=?').run(id);
    expect(JSON.parse((await call(id)).text)).toEqual({ bookmarks: [{ page: 1, name: 'Background' }, { page: 2, name: 'Methods' }] });
    expect(position()).toEqual(initialPosition);
    expect(s.deps.sqlite.prepare('SELECT * FROM reading_progress WHERE paperId=?').all(id)).toEqual([]);
    expect((await call(id, 'DELETE', 1)).status).toBe(204);
    expect((await call(id, 'DELETE', 1)).status).toBe(204);
    expect(JSON.parse((await call(other)).text)).toEqual({ bookmarks: [{ page: 1, name: 'Other paper' }] });
  });

  it('blocks tombstoned papers for all actions, and cascades only the deleted paper’s rows', async () => {
    const paper = '12345678-0000-4000-8000-000000000000';
    s.deps.sqlite.prepare("INSERT INTO papers(id, source, title, ingestStatus, createdAt, updatedAt) VALUES (?, 'upload', 'Scan', 'running', 1, 1)").run(paper);
    expect((await call(paper, 'PUT', 1, 'Scan')).status).toBe(409);
    s.deps.sqlite.prepare('UPDATE papers SET pageCount=2 WHERE id=?').run(paper);
    expect((await call(paper, 'PUT', 2, 'Scan')).status).toBe(200);
    s.deps.sqlite.prepare('UPDATE papers SET deletingAt=1 WHERE id=?').run(paper);
    for (const res of [await call(paper), await call(paper, 'PUT', 1, 'Changed'), await call(paper, 'DELETE', 2)]) expect(res.status).toBe(404);
    s.deps.sqlite.prepare('DELETE FROM papers WHERE id=?').run(paper);
    expect(s.deps.sqlite.prepare('SELECT * FROM page_bookmarks WHERE paperId=?').all(paper)).toEqual([]);
  });
});
