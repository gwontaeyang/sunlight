import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PaperDetailDto } from '@study-paper/shared/contracts/api';
import { createAppQueryClient } from '../../src/api/queryClient';
import { qk } from '../../src/api/queryKeys';
import { LibraryPage } from '../../src/library/LibraryPage';

function paper(id: string, status: PaperDetailDto['status'], tags: string[]): PaperDetailDto {
  return {
    id, title: `논문 ${id}`, status, tags, authors: [], year: null, arxivId: null, arxivVersion: null, source: 'upload',
    ingestStatus: 'done', state: { readable: true, contextReady: true, structureReady: true }, ai: { available: true, reason: null },
    structureSource: 'pdf-inferred', structureUpgradeAvailable: false, supplementVersion: 2, createdAt: 1, updatedAt: 1,
    pageCount: 1, collectionId: 'collection', lastOpenedAt: null, lastJob: null, structureUpgrade: { available: false, job: null, reason: null },
    abstract: null, doi: null, venue: null, primaryCategory: null, publishedAt: null, codeUrl: null, projectUrl: null,
    citationCount: null, contextMode: 'pdf', ingestWarnings: [], readableAt: 1, contextReadyAt: 1, structureReadyAt: 1, lastPosition: null,
  };
}

type Fields = Partial<Pick<PaperDetailDto, 'status' | 'tags'>>;
function renderShelf(papers: PaperDetailDto[]) {
  const client = createAppQueryClient();
  client.setQueryDefaults(['settings'], { staleTime: Infinity });
  client.setQueryData(['settings'], { aiAvailable: true });
  const saved = new Map(papers.map(p => [p.id, p]));
  const writes: { id: string; body: Fields; finish: (ok: boolean) => void }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === '/api/papers' && init.method === 'GET') return Response.json({ papers: [...saved.values()] });
    const id = url.split('/').pop()!;
    const p = saved.get(id);
    if (p && init.method === 'GET') return Response.json(p);
    if (!p || init.method !== 'PATCH') throw new Error('Unexpected reading-list request');
    const body = JSON.parse(String(init.body)) as Fields;
    return new Promise<Response>(resolve => writes.push({ id, body, finish(ok) {
      if (!ok) {
        resolve(Response.json({ error: { code: 'internal', message: '저장 실패' } }, { status: 500 }));
        return;
      }
      const updated = { ...p, ...body };
      saved.set(id, updated);
      resolve(Response.json(updated));
    } }));
  }));
  render(<QueryClientProvider client={client}><LibraryPage /></QueryClientProvider>);
  return { client, writes, saved };
}

function row(id: string) {
  return within(screen.getByRole('link', { name: `논문 ${id}` }).closest('li')!);
}
const visibleIds = () => screen.queryAllByTestId('paper-row').map(el => el.dataset.paperId);
function selectStatus(id: string, value: string) {
  fireEvent.change(row(id).getByTestId('paper-reading-select'), { target: { value } });
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the original empty library without suggesting the filters hid any papers', async () => {
  renderShelf([]);
  await screen.findByTestId('rd-library-empty');
  expect(visibleIds()).toEqual([]);
  expect(screen.queryByTestId('lib-filter-empty')).toBeNull();
});

it('combines reading status with any selected tag, retaining options from the entire library', async () => {
  renderShelf([paper('A', 'inbox', ['지도']), paper('B', 'reading', ['지도']), paper('C', 'reading', ['수식']), paper('D', 'done', [])]);
  await screen.findByRole('link', { name: '논문 D' });
  expect(visibleIds()).toEqual(['A', 'B', 'C', 'D']);
  const filters = within(screen.getByTestId('lib-reading-filters'));
  fireEvent.change(filters.getByTestId('lib-filter-status'), { target: { value: 'reading' } });
  expect(visibleIds()).toEqual(['B', 'C']);
  fireEvent.click(filters.getByTestId('lib-filter-tags-toggle'));
  fireEvent.click(filters.getByRole('checkbox', { name: '지도' }));
  expect(visibleIds()).toEqual(['B']);
  fireEvent.click(filters.getByRole('checkbox', { name: '수식' }));
  expect(visibleIds()).toEqual(['B', 'C']);
  fireEvent.change(filters.getByTestId('lib-filter-status'), { target: { value: 'done' } });
  expect(visibleIds()).toEqual([]);
  expect(screen.getByTestId('lib-filter-empty')).toBeTruthy();
  expect(screen.queryByTestId('rd-library-empty')).toBeNull();
  fireEvent.click(filters.getByTestId('lib-filter-reset'));
  expect(visibleIds()).toEqual(['A', 'B', 'C', 'D']);
});

it('shows a new or removed tag before PATCH finishes and persists only tags', async () => {
  const { writes, saved } = renderShelf([paper('A', 'reading', ['지도'])]);
  await screen.findByRole('link', { name: '논문 A' });
  const draft = row('A').getByTestId('paper-tag-input');
  fireEvent.change(draft, { target: { value: ' 지도 ' } });
  expect(row('A').getByTestId<HTMLButtonElement>('paper-tag-add').disabled).toBe(true);
  fireEvent.change(draft, { target: { value: '  로봇  ' } });
  fireEvent.click(row('A').getByTestId('paper-tag-add'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toEqual({ tags: ['지도', '로봇'] });
  await row('A').findByRole('button', { name: '로봇 태그 삭제' });
  expect(saved.get('A')!.tags).toEqual(['지도']);
  await act(async () => writes[0]!.finish(true));
  const remove = row('A').getByRole<HTMLButtonElement>('button', { name: '지도 태그 삭제' });
  await waitFor(() => expect(remove.disabled).toBe(false));
  fireEvent.click(remove);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]!.body).toEqual({ tags: ['로봇'] });
  await waitFor(() => expect(row('A').queryByRole('button', { name: '지도 태그 삭제' })).toBeNull());
  expect(saved.get('A')!.tags).toEqual(['지도', '로봇']);
  await act(async () => writes[1]!.finish(true));
  await waitFor(() => expect(row('A').getByTestId<HTMLSelectElement>('paper-reading-select').disabled).toBe(false));
  expect(saved.get('A')).toMatchObject({ tags: ['로봇'], status: 'reading', collectionId: 'collection' });
});

it('keeps pending rows filtered during a list refresh, and rolls back only the rejected paper', async () => {
  const { client, writes, saved } = renderShelf([paper('A', 'inbox', []), paper('B', 'inbox', [])]);
  await screen.findByRole('link', { name: '논문 A' });
  fireEvent.change(screen.getByTestId('lib-filter-status'), { target: { value: 'inbox' } });
  selectStatus('A', 'reading');
  await waitFor(() => expect(visibleIds()).toEqual(['B']));
  selectStatus('B', 'done');
  await waitFor(() => expect(visibleIds()).toEqual([]));
  await waitFor(() => expect(writes.map(w => [w.id, w.body])).toEqual([['A', { status: 'reading' }], ['B', { status: 'done' }]]));
  await act(async () => client.refetchQueries({ queryKey: qk.papers, exact: true }));
  expect(visibleIds()).toEqual([]);
  await act(async () => writes[1]!.finish(true));
  await act(async () => writes[0]!.finish(false));
  await waitFor(() => expect(visibleIds()).toEqual(['A']));
  expect(row('A').getByTestId('paper-reading-status').textContent).toContain('읽을 예정');
  expect((await screen.findByRole('alert')).textContent).toMatch(/저장/);
  fireEvent.click(screen.getByTestId('lib-filter-reset'));
  expect(row('B').getByTestId('paper-reading-status').textContent).toContain('읽음');
  expect(row('B').getByTestId('paper-status').textContent).toBe('AI 사용 가능');
  expect(saved.get('B')!.status).toBe('done');
});

it('keeps an unsaved tag draft available for retry and reconciles both caches after success', async () => {
  const p = paper('A', 'inbox', []);
  const { client, writes } = renderShelf([p]);
  client.setQueryData(qk.paper(p.id), p);
  await screen.findByRole('link', { name: p.title });
  const input = row('A').getByTestId<HTMLInputElement>('paper-tag-input');
  const add = row('A').getByTestId<HTMLButtonElement>('paper-tag-add');
  fireEvent.change(input, { target: { value: '복습용' } });
  fireEvent.click(add);
  await waitFor(() => expect(writes).toHaveLength(1));
  await row('A').findByRole('button', { name: '복습용 태그 삭제' });
  await act(async () => writes[0]!.finish(false));
  await waitFor(() => expect(add.disabled).toBe(false));
  expect(row('A').queryByRole('button', { name: '복습용 태그 삭제' })).toBeNull();
  expect(input.value).toBe('복습용');
  fireEvent.click(add);
  await waitFor(() => expect(writes).toHaveLength(2));
  await act(async () => writes[1]!.finish(true));
  await waitFor(() => expect(input.value).toBe(''));
  expect(client.getQueryData(qk.paper('A'))).toMatchObject({ tags: ['복습용'], collectionId: 'collection' });
  expect(client.getQueryData(qk.papers)).toMatchObject({ papers: [{ id: 'A', tags: ['복습용'] }] });
});

it('lets a rejected removal of the last matching tag return its paper to the active filter', async () => {
  const { writes } = renderShelf([paper('A', 'done', ['단독 태그']), paper('B', 'done', [])]);
  await screen.findByRole('link', { name: '논문 A' });
  const filters = within(screen.getByTestId('lib-reading-filters'));
  fireEvent.click(filters.getByTestId('lib-filter-tags-toggle'));
  fireEvent.click(filters.getByRole('checkbox', { name: '단독 태그' }));
  expect(visibleIds()).toEqual(['A']);
  fireEvent.click(row('A').getByRole('button', { name: '단독 태그 태그 삭제' }));
  await waitFor(() => expect(visibleIds()).toEqual([]));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toEqual({ tags: [] });
  await act(async () => writes[0]!.finish(false));
  await waitFor(() => expect(visibleIds()).toEqual(['A']));
  expect(filters.getByRole<HTMLInputElement>('checkbox', { name: '단독 태그' }).checked).toBe(true);
  expect(row('A').getByTestId('paper-tag').textContent).toContain('단독 태그');
});
