import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RIS_MAX_BYTES } from '@study-paper/shared/ris';
import { createAppQueryClient } from '../../src/api/queryClient';
import { qk } from '../../src/api/queryKeys';
import { RisImport } from '../../src/library/RisImport';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function mount() {
  const client = createAppQueryClient();
  client.setQueryData(qk.papers, { papers: [] });
  const view = render(<QueryClientProvider client={client}><RisImport /></QueryClientProvider>);
  return { client, view };
}
function select(file: File) { fireEvent.change(screen.getByTestId('lib-ris-file'), { target: { files: [file] } }); }
function bundle(...titles: string[]) {
  return new File([titles.map(title => `TY  - JOUR\nTI  - ${title}\nER  -\n`).join('\n')], 'references.RIS');
}
const states = () => screen.getAllByTestId('lib-ris-row').map(row => row.dataset.state);
const saved = (existing: boolean) => Response.json({ paperId: 'paper-1', existing });

it('stores records one at a time, keeps both local and server row failures and continues with later entries', async () => {
  let finish!: (value: Response) => void;
  const fetch = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(saved(true))
    .mockResolvedValueOnce(Response.json({ error: { code: 'conflict', message: 'conflict', details: 'ris_identity_conflict' } }, { status: 409 }))
    .mockResolvedValueOnce(saved(false));
  vi.stubGlobal('fetch', fetch);
  const { client } = mount();
  select(bundle('First', '', 'Duplicate', 'Conflicting IDs', 'Last'));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(states()).toEqual(['saving', 'failed', 'queued', 'queued', 'queued']);
  expect(fetch.mock.calls[0]![0]).toBe('/api/papers/import-ris');
  expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: expect.stringContaining('"title":"First"') });
  await act(async () => finish(saved(false)));
  await waitFor(() => expect(states()).toEqual(['saved', 'failed', 'duplicate', 'failed', 'saved']));
  expect(screen.getAllByTestId('lib-ris-row')[3]!.textContent).toContain('충돌');
  expect(fetch.mock.calls.map(call => JSON.parse(call[1].body).title)).toEqual(['First', 'Duplicate', 'Conflicting IDs', 'Last']);
  expect(client.getQueryState(qk.papers)?.isInvalidated).toBe(true);
});

it('shows the DOI of an unconfirmed title match and does not label it as imported', async () => {
  const doi = '10.1234/second';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: {
    code: 'conflict', message: '같은 제목의 서지정보가 있습니다.',
    details: { reason: 'ris_duplicate_candidate', paperId: 'existing', doi, arxivId: null, arxivVersion: null },
  } }, { status: 409 })));
  mount();
  select(new File(['TY  - JOUR\nTI  - Editorial\nDO  - ' + doi + '\nER  -'], 'entries.ris'));
  await waitFor(() => expect(states()).toEqual(['failed']));
  const row = screen.getByTestId('lib-ris-row');
  expect(row.textContent).toContain(doi);
  expect(row.textContent).toContain('식별자를 확인');
});

it('stops before the next record and keeps a lost in-flight reply distinct from a confirmed cancellation', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(saved(false))
    .mockImplementationOnce((_url: string, { signal }: RequestInit) => new Promise<Response>((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
  vi.stubGlobal('fetch', fetch);
  mount();
  select(bundle('Saved', 'In flight', 'Unsent'));
  await waitFor(() => expect(states()).toEqual(['saved', 'saving', 'queued']));
  fireEvent.click(screen.getByRole('button', { name: '반입 취소' }));
  await waitFor(() => expect(states()).toEqual(['saved', 'unconfirmed', 'cancelled']));
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('drops unsent records on Library unmount and refreshes the shared list for an already committed response', async () => {
  let finish!: (value: Response) => void;
  const fetch = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const { client, view } = mount();
  select(bundle('Submitted', 'Unsent'));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const signal = fetch.mock.calls[0]![1].signal as AbortSignal;
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => finish(saved(false)));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(qk.papers)?.isInvalidated).toBe(true);
});

it('rejects non-RIS, oversized, and invalid UTF-8 files before sending records', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  mount();
  const picker = vi.spyOn(screen.getByTestId('lib-ris-file'), 'click');
  fireEvent.click(screen.getByRole('button', { name: 'RIS 가져오기' }));
  expect(picker).toHaveBeenCalledOnce();
  select(new File(['a'], 'notes.txt'));
  expect(screen.getByRole('alert').textContent).toContain('.ris');
  const oversized = bundle('Large');
  Object.defineProperty(oversized, 'size', { value: RIS_MAX_BYTES + 1 });
  select(oversized);
  expect(screen.getByRole('alert').textContent).toContain('MiB');
  select(new File([new Uint8Array([0xff, 0xff])], 'bad.ris'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('UTF-8'));
  select(new File([' \n '], 'empty.ris'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('항목이 없'));
  expect(fetch).not.toHaveBeenCalled();
});
