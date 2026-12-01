import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GlossaryOtherPapersResponse, GlossaryTermDto } from '@study-paper/shared/contracts/api';
import { papers, pageTexts } from '../../src/db/schema';
import { ControlledAdapter, startTestServer, type TestServer } from '../helpers/server';

let server: TestServer;
let llm: ControlledAdapter;
beforeEach(async () => {
  vi.stubEnv('SP_NETWORK', 'off');
  llm = new ControlledAdapter();
  server = await startTestServer({ env: 'test', llm });
});
afterEach(async () => { await server.close(); vi.unstubAllEnvs(); });

function paper(id: string, title: string, source: 'arxiv' | 'upload' = 'arxiv') {
  server.deps.db.insert(papers).values({ id, title, source, ingestStatus: 'done', createdAt: 1, updatedAt: 1 }).run();
}
async function save(paperId: string, term: string, definitionKo?: string) {
  const r = await server.req(`/api/papers/${paperId}/glossary`, { method: 'POST',
    headers: { 'X-SP-Token': server.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ term, definitionKo }) });
  expect(r.status, r.text).toBe(200);
  return GlossaryTermDto.parse(JSON.parse(r.text));
}
const lookup = (id: string) => server.req(`/api/glossary/${id}/other-papers`, { headers: { 'X-SP-Token': server.token } });
async function matches(id: string) {
  const r = await lookup(id);
  expect(r.status, r.text).toBe(200);
  return GlossaryOtherPapersResponse.parse(JSON.parse(r.text)).matches;
}

it('keeps homonyms, original spellings and their own paper-specific evidence separate', async () => {
  const quote = 'The error state is estimated around a reference trajectory.';
  paper('a', 'Original');
  paper('b', 'Filter');
  paper('c', 'Upload', 'upload');
  server.deps.db.insert(pageTexts).values({ paperId: 'b', page: 3, text: quote, itemsJson: '[]', pdfjsVersion: 'fixture' }).run();
  const current = await save('a', 'ESKF', '현재 논문에서 쓴 정의');
  const filter = await save('b', 'eskf', `오차 상태 필터. <q>${quote}</q> [[P]]`);
  const other = await save('c', 'ＥＳＫＦ', `이 논문에서만 쓰는 다른 약어. <q>${quote}</q> [[P]]`);
  expect(filter.citations[0]).toMatchObject({ status: 'verbatim', position: { page: 3 } });
  expect(other.citations[0]).toMatchObject({ status: 'unchecked', uncheckedReason: 'uploaded_pdf' });
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    expect(await matches(current.id)).toEqual([
      { paperTitle: 'Filter', pdfOnly: false, term: filter },
      { paperTitle: 'Upload', pdfOnly: true, term: other },
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
  } finally { fetchSpy.mockRestore(); }
});

it('matches complete normalized terms; keeps meaningful accents, punctuation and internal word boundaries', async () => {
  paper('a', 'First');
  paper('b', 'Second');
  const phrase = await save('a', 'Café   Filter');
  const accent = await save('b', 'CAFE\u0301\tFILTER');
  await save('b', 'cafe filter');
  await save('b', 'café-filter');
  await save('b', 'café filtering');
  expect((await matches(phrase.id)).map(row => row.term.id)).toEqual([accent.id]);
  expect((await matches(phrase.id))[0]!.term.definitionKo).toBeNull();
  const exact = await save('a', 'ESKF');
  await save('b', 'IESKF');
  await save('b', 'ES KF');
  await save('b', 'ESKF2');
  expect(await matches(exact.id)).toEqual([]);
});

it('follows edits and deletion and rejects missing terms and papers marked for deletion', async () => {
  paper('a', 'A'); paper('b', 'B'); paper('c', 'C');
  const a = await save('a', 'filter');
  const b = await save('b', 'filter');
  await save('c', 'filter');
  server.deps.sqlite.prepare('UPDATE papers SET deletingAt = 10 WHERE id = ?').run('c');
  expect((await matches(a.id)).map(row => row.term.id)).toEqual([b.id]);
  const edit = await server.req(`/api/glossary/${b.id}`, { method: 'PATCH',
    headers: { 'X-SP-Token': server.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ term: 'other name' }) });
  expect(edit.status).toBe(200);
  expect(await matches(a.id)).toEqual([]);
  server.deps.sqlite.prepare('UPDATE papers SET deletingAt = 11 WHERE id = ?').run('a');
  expect((await lookup(a.id)).status).toBe(404);
  const del = await server.req(`/api/glossary/${b.id}`, { method: 'DELETE', headers: { 'X-SP-Token': server.token } });
  expect(del.status).toBe(204);
  expect((await lookup(b.id)).status).toBe(404);
});
