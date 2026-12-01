import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ReferenceLinksProvider, useEquationMentions, usePdfLinkLookup } from '../../src/viewer/ReferenceLinksContext';
import { createReferenceResolver, type ReferencePage } from '../../src/viewer/referenceIndex';

vi.mock('../../src/viewer/referenceIndex', () => ({ createReferenceResolver: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const doc = (numPages: number) => ({ numPages }) as PDFDocumentProxy;
const empty: ReferencePage = { partial: false, links: [] };

function useReader({ pdf, open }: { pdf: PDFDocumentProxy; open: boolean }) {
  const lookup = usePdfLinkLookup(pdf);
  const first = useEquationMentions('first', open);
  const second = useEquationMentions('second', open);
  return { lookup, first, second };
}

it('reads only the focused page for a preview and shares one full scan across equation rows', async () => {
  const pdf = doc(3);
  const readPage = vi.fn(async () => empty);
  vi.mocked(createReferenceResolver).mockReturnValue({ readPage });
  const h = renderHook(useReader, { wrapper: ReferenceLinksProvider, initialProps: { pdf, open: false } });
  expect(readPage).not.toHaveBeenCalled();
  await h.result.current.lookup(2, 'missing');
  expect(readPage.mock.calls).toEqual([[2]]);
  h.rerender({ pdf, open: true });
  await waitFor(() => expect(h.result.current.second.status).toBe('ready'));
  expect(readPage.mock.calls).toEqual([[2], [1], [3]]);
  h.rerender({ pdf, open: false });
  h.rerender({ pdf, open: true });
  await waitFor(() => expect(h.result.current.first.status).toBe('ready'));
  expect(readPage).toHaveBeenCalledTimes(3);
});

it('aborts an old document scan and ignores its late result after switching papers', async () => {
  let finish!: (page: ReferencePage) => void;
  const pending = new Promise<ReferencePage>(resolve => { finish = resolve; });
  vi.mocked(createReferenceResolver)
    .mockReturnValueOnce({ readPage: () => pending })
    .mockReturnValueOnce({ readPage: async () => { throw Error('missing annotations'); } });
  const h = renderHook(useReader, { wrapper: ReferenceLinksProvider, initialProps: { pdf: doc(1), open: true } });
  expect(h.result.current.first.status).toBe('loading');
  h.rerender({ pdf: doc(2), open: true });
  expect(vi.mocked(createReferenceResolver).mock.calls[0]![2].aborted).toBe(true);
  await waitFor(() => expect(h.result.current.first.status).toBe('error'));
  await act(async () => { finish(empty); await pending; });
  expect(h.result.current.first.status).toBe('error');
});

it('reports incomplete results if an annotation page is unavailable but other pages were read', async () => {
  vi.mocked(createReferenceResolver).mockReturnValue({
    readPage: async page => { if (page === 2) throw Error('bad page'); return empty; },
  });
  const h = renderHook(useReader, { wrapper: ReferenceLinksProvider, initialProps: { pdf: doc(2), open: true } });
  await waitFor(() => expect(h.result.current.first.status).toBe('partial'));
});
