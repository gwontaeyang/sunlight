import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaperTextSearchResponse, TEXT_SEARCH_HIT_LIMIT } from '@study-paper/shared/contracts/api';
import { pageTexts, papers } from '../../src/db/schema';
import { startTestServer, type TestServer } from '../helpers/server';

describe('papers.searchText — local plain-text results', () => {
  let s: TestServer;
  beforeEach(async () => { s = await startTestServer({ env: 'test' }); });
  afterEach(async () => { await s.close(); });

  function paper(id: string, pages: string[]) {
    s.deps.db.insert(papers).values({
      id, source: 'upload', title: 'Paper ' + id, ingestStatus: 'done', pageCount: pages.length, createdAt: 1, updatedAt: 1,
    }).run();
    for (const [i, text] of pages.entries()) {
      s.deps.db.insert(pageTexts).values({ paperId: id, page: i + 1, text, itemsJson: '[]', pdfjsVersion: 'fixture' }).run();
    }
  }

  function request(query: string, scope: { paperId?: string; excludePaperId?: string } = {}) {
    return s.req('/api/papers/search-text', {
      method: 'POST', headers: { 'X-SP-Token': s.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, ...scope }),
    });
  }
  async function search(query: string, scope?: { paperId?: string; excludePaperId?: string }) {
    const res = await request(query, scope);
    expect(res.status).toBe(200);
    return PaperTextSearchResponse.parse(JSON.parse(res.text));
  }

  it('distinguishes no matches in searchable text, an empty Library, and a scan with missing or blank page text', async () => {
    const empty = { hits: [], truncated: false, hasText: false };
    expect(await search('word')).toEqual(empty);
    paper('scan', []);
    paper('blank', ['\n \t\u00a0']);
    paper('words', ['Available text.']);
    expect(await search('word', { paperId: 'scan' })).toEqual(empty);
    expect(await search('word', { paperId: 'blank' })).toEqual(empty);
    expect(await search('missing')).toEqual({ ...empty, hasText: true });
  });

  it('returns every distinct raw location with case-insensitive, composed/decomposed and wrapped matches', async () => {
    const term = '한글';
    const raw = '🙂 앞 문장. ' + term.normalize('NFD') + ' ICP 뒤. ' + term + '\n icP 끝.';
    paper('a', [raw, 'ordinary text', '한글 ICP']);
    paper('b', ['한글 ICP']);
    const result = await search('한글 icp', { paperId: 'a' });
    expect(result.hits.map(h => [h.paperId, h.page, h.start, h.end])).toEqual([
      ['a', 1, raw.indexOf(term.normalize('NFD')), raw.indexOf(' 뒤.')],
      ['a', 1, raw.indexOf(term), raw.indexOf(' 끝.')],
      ['a', 3, 0, 6],
    ]);
    expect(result.hits[0]).toMatchObject({ title: 'Paper a', before: '', match: term.normalize('NFD') + ' ICP', after: ' 뒤.' });
    expect(result.hits[1]).toMatchObject({ before: '', match: '한글 icP', after: ' 끝.' });
    expect((await search('한글 icp')).hits.map(h => h.paperId)).toEqual(['a', 'a', 'a', 'b']);
  });

  it('treats SQL and regexp punctuation literally, keeps mathematical notation and overlapping occurrences', async () => {
    paper('a', ['103; 10³; 100%_[x+y]?; AAA; AAA.']);
    expect((await search('10³')).hits.map(h => h.match)).toEqual(['10³']);
    expect((await search('103')).hits.map(h => h.match)).toEqual(['103']);
    expect((await search('%_[X+Y]?')).hits.map(h => h.match)).toEqual(['%_[x+y]?']);
    const repeated = (await search('aa')).hits;
    expect(repeated.map(h => h.match)).toEqual(['AA', 'AA', 'AA', 'AA']);
    expect(new Set(repeated.map(h => h.start)).size).toBe(4);
  });

  it('keeps sentence windows and displayed matches bounded across long whitespace without losing raw offsets', async () => {
    const raw = 'P'.repeat(150) + ' X' + '\n'.repeat(50_000) + 'Y ' + 'Q'.repeat(150);
    paper('a', [raw]);
    const [hit] = (await search('x y')).hits;
    expect(hit).toMatchObject({ start: 151, end: 50_153, match: 'X Y' });
    expect(hit!.before.length).toBeLessThanOrEqual(80);
    expect(hit!.after.length).toBeLessThanOrEqual(80);
    expect(raw.slice(hit!.start, hit!.end).replace(/\s+/gu, ' ')).toBe(hit!.match);
  });

  it('scopes the Library independently of the paper cap and flags only an actual extra hit', async () => {
    paper('a', ['z'.repeat(TEXT_SEARCH_HIT_LIMIT)]);
    expect((await search('z')).truncated).toBe(false);
    paper('b', ['zz']);
    const all = await search('z');
    expect(all.hits).toHaveLength(TEXT_SEARCH_HIT_LIMIT);
    expect(all.truncated).toBe(true);
    const others = await search('z', { excludePaperId: 'a' });
    expect(others.hits.map(h => [h.paperId, h.start])).toEqual([['b', 0], ['b', 1]]);
    expect(others.truncated).toBe(false);
    expect(others.hasText).toBe(true);
  });

  it('reads the latest index for each search and omits tombstones and deleted papers', async () => {
    paper('a', ['Old text.']);
    expect((await search('old')).hits).toHaveLength(1);
    s.deps.sqlite.prepare('UPDATE page_texts SET text = ? WHERE paperId = ?').run('New text.', 'a');
    expect((await search('old')).hits).toEqual([]);
    expect((await search('new')).hits).toHaveLength(1);
    s.deps.sqlite.prepare('UPDATE papers SET deletingAt = 2 WHERE id = ?').run('a');
    expect((await request('new', { paperId: 'a' })).status).toBe(404);
    expect(await search('new')).toEqual({ hits: [], hasText: false, truncated: false });
    s.deps.sqlite.prepare('DELETE FROM papers WHERE id = ?').run('a');
    expect((await request('new', { paperId: 'a' })).status).toBe(404);
  });

  it('rejects blank, oversized and mutually exclusive input scopes', async () => {
    expect((await request(' \n ')).status).toBe(400);
    expect((await request('a'.repeat(129))).status).toBe(400);
    expect((await request('a', { paperId: 'a', excludePaperId: 'b' })).status).toBe(400);
  });
});
