import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../src/api/queryClient';
import { qk } from '../../src/api/queryKeys';
import { ReaderTextSearch, TextSearch } from '../../src/library/TextSearch';
import { createFakeServer } from '../panel/sseFake';

const paperId = '00000000-0000-4000-8000-000000000001';
const hit = { paperId, title: 'Synthetic geometry', page: 3, start: 4, end: 7, before: 'The ', match: 'ICP', after: ' step.' };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('drops library hits when the paper list changes and no searchable pages remain', async () => {
  let deleted = false;
  const server = createFakeServer(() => ({
    status: 200, json: { hits: deleted ? [] : [hit], truncated: false, hasText: !deleted },
  }));
  vi.stubGlobal('fetch', server.fetchFn);
  const qc = createAppQueryClient();
  render(<QueryClientProvider client={qc}><TextSearch onHit={vi.fn()} /></QueryClientProvider>);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' icp ' } });
  expect(server.calls).toHaveLength(0);
  fireEvent.submit(screen.getByRole('search'));
  expect((await screen.findByTestId('lib-text-search-hit')).querySelector('mark')?.textContent).toBe('ICP');
  expect(server.calls).toEqual([{ url: '/api/papers/search-text', method: 'POST', body: { query: 'icp' } }]);
  deleted = true;
  await act(async () => { await qc.invalidateQueries({ queryKey: qk.papers }); });
  await screen.findByText('본문 텍스트가 없어 검색할 수 없습니다.');
  expect(screen.queryByTestId('lib-text-search-hit')).toBeNull();
});

it('distinguishes an empty match from an unsearchable PDF and restores focus on Escape', async () => {
  const server = createFakeServer(() => ({ status: 200, json: { hits: [], truncated: false, hasText: true } }));
  vi.stubGlobal('fetch', server.fetchFn);
  render(<QueryClientProvider client={createAppQueryClient()}><ReaderTextSearch paperId={paperId} onReveal={vi.fn()} /></QueryClientProvider>);
  const toggle = screen.getByRole('button', { name: '본문 검색' });
  fireEvent.click(toggle);
  const box = screen.getByRole('searchbox');
  expect(document.activeElement).toBe(box);
  fireEvent.change(box, { target: { value: 'absent' } });
  fireEvent.submit(screen.getByRole('search'));
  await screen.findByText('일치하는 본문이 없습니다.');
  expect(server.calls.map(c => c.body)).toEqual(expect.arrayContaining([
    { query: 'absent', paperId }, { query: 'absent', excludePaperId: paperId },
  ]));
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

it('displays current and other-paper matches independently and preserves duplicate positions', async () => {
  const second = { ...hit, start: 14, end: 17 };
  const other = { ...hit, title: 'Another study', paperId: '00000000-0000-4000-8000-000000000002' };
  const server = createFakeServer(({ body }) => {
    if (body?.paperId === paperId) return { status: 200, json: { hits: [hit, second], truncated: false, hasText: true } };
    if (body?.excludePaperId === paperId) return { status: 200, json: { hits: [other], truncated: true, hasText: true } };
  });
  vi.stubGlobal('fetch', server.fetchFn);
  const onHit = vi.fn();
  render(<QueryClientProvider client={createAppQueryClient()}><TextSearch paperId={paperId} onHit={onHit} /></QueryClientProvider>);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ICP' } });
  fireEvent.submit(screen.getByRole('search'));
  const local = await within(screen.getByRole('region', { name: '현재 논문' })).findAllByRole('button');
  expect(local).toHaveLength(2);
  expect(local[1]!.querySelector('mark')?.textContent).toBe('ICP');
  fireEvent.click(local[1]!);
  expect(onHit).toHaveBeenLastCalledWith(second);
  const library = within(screen.getByRole('region', { name: '서재의 다른 논문' }));
  await library.findByText(/처음 1곳만 표시/);
  const buttons = library.getAllByRole('button');
  expect(buttons).toHaveLength(1);
  expect(buttons[0]!.textContent).toContain(other.title);
  fireEvent.click(buttons[0]!);
  expect(onHit).toHaveBeenLastCalledWith(other);
});
