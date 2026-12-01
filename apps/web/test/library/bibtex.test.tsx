import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PaperSummaryDto } from '@study-paper/shared/contracts/api';
import { api } from '../../src/api/client';
import { qk } from '../../src/api/queryKeys';
import { BibtexButton } from '../../src/ui/BibtexButton';

const paper: PaperSummaryDto = {
  id: 'second', source: 'upload', title: 'Grid', authors: [], year: null, arxivId: null, arxivVersion: null,
  status: 'inbox', ingestStatus: 'done', state: { readable: true, contextReady: true, structureReady: true },
  ai: { available: true, reason: null }, pageCount: 1, collectionId: null, tags: [], createdAt: 2, updatedAt: 2,
  lastOpenedAt: null, structureSource: 'pdf-inferred', supplementVersion: 2, structureUpgradeAvailable: false,
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('waits for the local library on a direct reader visit and retries instead of guessing the key', async () => {
  const older = { ...paper, id: 'first', createdAt: 1 };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = vi.spyOn(api, 'call').mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce({ papers: [paper, older] });
  render(<QueryClientProvider client={client}><BibtexButton paper={paper} /></QueryClientProvider>);
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'BibTeX' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'BibTeX 내용' });
  expect(box.value).toContain('@misc{grida,');
  expect(list.mock.calls.map(([route]) => route)).toEqual(['papers.list', 'papers.list']);
  fireEvent.change(box, { target: { value: '고친 서지정보' } });
  act(() => { client.setQueryData(qk.papers, { papers: [paper] }); });
  expect(box.value).toBe('고친 서지정보');
});

it('keeps a pending copy from announcing success for a newer edit', async () => {
  let copied!: () => void;
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(() => new Promise<void>(resolve => { copied = resolve; }));
  render(<BibtexButton paper={paper} citeKey="grid" />);
  fireEvent.click(screen.getByRole('button', { name: 'BibTeX' }));
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'BibTeX 내용' });
  fireEvent.change(box, { target: { value: '첫 번째 편집' } });
  fireEvent.click(screen.getByRole('button', { name: '복사' }));
  fireEvent.change(box, { target: { value: '두 번째 편집' } });
  await act(async () => copied());
  expect(write).toHaveBeenCalledWith('첫 번째 편집');
  expect(box.value).toBe('두 번째 편집');
  expect(screen.getByRole('status').textContent).toBe('');
});
