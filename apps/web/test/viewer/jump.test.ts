// Navigator (PLAN 5.3 web flow / 8.2 contract) against a fake pdf.js viewer in happy-dom.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Citation } from '@study-paper/shared/contracts/domain';
import { quoteEqualsN1 } from '@study-paper/shared/anchor/matchQuote';
import { createNavigator, FLASH_MS, type ViewerLike } from '../../src/viewer/jump';
import { finishTextSearchJump, jumpToTextSearchHit, openTextSearchHit, pendingTextSearchHit } from '../../src/viewer/searchJump';

const PAGE_TEXT = [
  ['SYNTHETIC TEST PAPER - NOT A REAL PUBLICATION'],
  ['We estimate the robot pose by minimizing the point-to-'],
  ['point residual between consecutive scans. The data asso-'],
  ['ciation uses a fixed threshold of 0.5 m and a robust kernel.'],
  ['The robust kernel down-weights outliers.'],
];
const TEXT = PAGE_TEXT.map((l) => l.join('') + '\n').join('');

function makePage(n: number, rendered = true): HTMLElement {
  const page = document.createElement('div');
  page.className = 'page';
  page.dataset.pageNumber = String(n);
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  if (rendered) {
    layer.innerHTML = PAGE_TEXT.map((l) => l.map((t) => `<span>${t}</span>`).join('') + '<br>').join('') + '<div class="endOfContent"></div>';
  }
  page.appendChild(layer);
  page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
  document.body.appendChild(page);
  return page;
}

function fakeViewer(pages: HTMLElement[]) {
  const scrollPageIntoView = vi.fn<(o: { pageNumber: number }) => void>();
  const viewer: ViewerLike = { pagesCount: pages.length, scrollPageIntoView, getPageView: (i: number) => (pages[i] ? { div: pages[i]! } : undefined) };
  return Object.assign(viewer, { scrollPageIntoView });
}

const citation = (c: Partial<Citation>): Citation => ({ ordinal: 1, kind: 'quote', status: 'verbatim', score: 1, quote: '', ...c }) as Citation;

let rectsSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  document.body.innerHTML = '';
  // happy-dom has no layout: every Range gets one 100×12 box at (10, 20) of the page.
  rectsSpy = vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(
    () => [{ left: 10, top: 20, width: 100, height: 12, right: 110, bottom: 32, x: 10, y: 20, toJSON() {} }] as unknown as DOMRectList,
  );
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  rectsSpy.mockRestore();
  vi.useRealTimers();
});

describe('jumpToCitation', () => {
  it('verbatim quote: scrolls to position.page, flashes the re-checked Range, resolves located', async () => {
    const pages = [makePage(1), makePage(2)];
    const viewer = fakeViewer(pages);
    const nav = createNavigator({ getViewer: () => viewer });
    const quote = 'The data association uses a fixed threshold of 0.5 m';
    const start = TEXT.indexOf('The data');
    await expect(nav.jumpToCitation(citation({ quote, position: { page: 2, start, end: start + 60 } }))).resolves.toBe('located');
    expect(viewer.scrollPageIntoView).toHaveBeenCalledWith({ pageNumber: 2 });
    const flash = pages[1]!.querySelector<HTMLElement>('[data-testid="citation-flash"]')!;
    expect(flash).not.toBeNull();
    expect(quoteEqualsN1(quote, flash.getAttribute('data-flash-text')!)).toBe(true);
    expect(flash.querySelectorAll('.sp-flash-part')).toHaveLength(1);
    expect((flash.firstElementChild as HTMLElement).style.left).toBe(`${(10 / 600) * 100}%`);
    expect(pages[0]!.querySelector('[data-testid="citation-flash"]')).toBeNull();
  });

  it('the flash is removed after 2 s', async () => {
    vi.useFakeTimers();
    const pages = [makePage(1)];
    const nav = createNavigator({ getViewer: () => fakeViewer(pages) });
    const p = nav.jumpToCitation(citation({ quote: 'The robust kernel down-weights outliers.', position: { page: 1, start: 0, end: 5 } }));
    await vi.advanceTimersByTimeAsync(0);
    await expect(p).resolves.toBe('located');
    expect(pages[0]!.querySelector('.sp-flash')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(FLASH_MS + 10);
    expect(pages[0]!.querySelector('.sp-flash')).toBeNull();
  });

  it('a repeated quote uses the server position.start to pick the occurrence', async () => {
    const pages = [makePage(1)];
    const nav = createNavigator({ getViewer: () => fakeViewer(pages) });
    const second = TEXT.lastIndexOf('robust kernel');
    await expect(nav.jumpToCitation(citation({ quote: 'robust kernel', position: { page: 1, start: second, end: second + 13 } }))).resolves.toBe('located');
  });

  it('ambiguous / not_found citations (no position) do not move the viewer', async () => {
    const pages = [makePage(1)];
    const viewer = fakeViewer(pages);
    const nav = createNavigator({ getViewer: () => viewer });
    await expect(nav.jumpToCitation(citation({ quote: 'robust kernel', status: 'ambiguous', score: 0, candidates: 3 }))).resolves.toBe('page_only');
    await expect(nav.jumpToCitation(citation({ quote: 'invented', status: 'not_found', score: 0 }))).resolves.toBe('page_only');
    expect(viewer.scrollPageIntoView).not.toHaveBeenCalled();
    expect(document.querySelector('.sp-flash')).toBeNull();
  });

  it('fuzzy citation: moves to the page, never flashes (re-check fails) → page_only', async () => {
    const pages = [makePage(1)];
    const viewer = fakeViewer(pages);
    const nav = createNavigator({ getViewer: () => viewer });
    const r = await nav.jumpToCitation(citation({ status: 'fuzzy', score: 0.9, quote: 'We estimate the robot pose by maximizing the point-to-point residual', position: { page: 1, start: 47, end: 117 } }));
    expect(r).toBe('page_only');
    expect(viewer.scrollPageIntoView).toHaveBeenCalledWith({ pageNumber: 1 });
    expect(document.querySelector('.sp-flash')).toBeNull();
  });

  it('a verbatim citation whose DOM text differs (re-check / search fails) → page_only without highlight', async () => {
    const pages = [makePage(1)];
    (pages[0]!.querySelector('span')!.firstChild as Text).data = 'SYNTHETIC TEST PAPER - NOT A REAL PUBLICATIOM';
    const nav = createNavigator({ getViewer: () => fakeViewer(pages) });
    await expect(nav.jumpToCitation(citation({ quote: 'SYNTHETIC TEST PAPER - NOT A REAL PUBLICATION', position: { page: 1, start: 0, end: 45 } }))).resolves.toBe('page_only');
    expect(document.querySelector('.sp-flash')).toBeNull();
  });

  it('waits for the text layer to finish rendering (endOfContent) before anchoring', async () => {
    const pages = [makePage(1, false)];
    const nav = createNavigator({ getViewer: () => fakeViewer(pages) });
    const p = nav.jumpToCitation(citation({ quote: 'The robust kernel down-weights outliers.', position: { page: 1, start: 0, end: 5 } }));
    await new Promise((r) => setTimeout(r, 120));
    pages[0]!.querySelector('.textLayer')!.innerHTML = PAGE_TEXT.map((l) => `<span>${l.join('')}</span><br>`).join('') + '<div class="endOfContent"></div>';
    await expect(p).resolves.toBe('located');
  });

  it('no registered viewer / page out of range → page_only', async () => {
    await expect(createNavigator({ getViewer: () => null }).jumpToCitation(citation({ quote: 'x', position: { page: 1, start: 0, end: 1 } }))).resolves.toBe('page_only');
    const nav = createNavigator({ getViewer: () => fakeViewer([makePage(1)]) });
    await expect(nav.jumpToCitation(citation({ quote: 'x', position: { page: 5, start: 0, end: 1 } }))).resolves.toBe('page_only');
  });
});

describe('jumpToAnchor', () => {
  it('scrolls to rects[0].page and flashes the stored rects', () => {
    const pages = [makePage(1), makePage(2)];
    const viewer = fakeViewer(pages);
    createNavigator({ getViewer: () => viewer }).jumpToAnchor({
      kind: 'text',
      quote: { exact: 'robust kernel' },
      rects: [
        { page: 2, x: 0.1, y: 0.2, w: 0.3, h: 0.02 },
        { page: 2, x: 0.1, y: 0.23, w: 0.2, h: 0.02 },
      ],
    });
    expect(viewer.scrollPageIntoView).toHaveBeenCalledWith({ pageNumber: 2 });
    const parts = pages[1]!.querySelectorAll<HTMLElement>('.sp-flash-part');
    expect(parts).toHaveLength(2);
    expect(parts[0]!.style.top).toBe('20%');
  });
});

describe('plain text search navigation', () => {
  const start = TEXT.lastIndexOf('robust kernel');
  const hit = { paperId: 'paper-a', page: 2, start, end: start + 13, before: 'The ', match: 'robust kernel', after: ' down-weights outliers.' };
  const signal = () => new AbortController().signal;

  it('waits for a virtual page and uses the selected occurrence, even when the same words appear twice', async () => {
    vi.useFakeTimers();
    const pages = [makePage(1), makePage(2, false)];
    const viewer = fakeViewer(pages);
    const jump = jumpToTextSearchHit(viewer, hit, signal());
    expect(viewer.scrollPageIntoView).toHaveBeenCalledWith({ pageNumber: 2 });
    expect(pages[1]!.querySelector('[data-testid="rd-search-hit"]')).toBeNull();
    // Give each of the two occurrences a different on-screen coordinate.
    rectsSpy.mockImplementation(function (this: Range) {
      const x = this.startContainer.textContent?.includes('down-weights') ? 260 : 10;
      return [{ left: x, top: 20, width: 100, height: 12, right: x + 100, bottom: 32 }] as unknown as DOMRectList;
    });
    pages[1]!.querySelector('.textLayer')!.innerHTML = pages[0]!.querySelector('.textLayer')!.innerHTML;
    await vi.advanceTimersByTimeAsync(55);
    expect(await jump).toBe('located');
    const flash = pages[1]!.querySelector<HTMLElement>('[data-testid="rd-search-hit"]')!;
    expect(flash.dataset.start).toBe(String(start));
    expect(flash.querySelector<HTMLElement>('.sp-flash-part')?.style.left).toBe(`${260 / 600 * 100}%`);
    expect(document.querySelector('[data-testid="citation-flash"]')).toBeNull();
  });

  it('uses raw offsets for a line-wrapped phrase whose display match has a single space', async () => {
    const page = makePage(1);
    const raw = 'robust kernel.\nThe robust';
    const offset = TEXT.indexOf(raw);
    const result = await jumpToTextSearchHit(fakeViewer([page]), {
      ...hit, page: 1, start: offset, end: offset + raw.length, before: '', after: '', match: 'robust kernel. The robust',
    }, signal());
    expect(result).toBe('located');
    expect(page.querySelector<HTMLElement>('.sp-flash')?.dataset.flashText).toBe(raw);
  });

  it('stays on the requested page when reindexing changes the text or its context; a removed page does not scroll', async () => {
    const page = makePage(2);
    const viewer = fakeViewer([makePage(1), page]);
    const textNode = page.querySelectorAll('span')[4]!.firstChild as Text;
    textNode.data = 'Our robust kernel down-weights outliers.'; // same offset and words, different sentence.
    expect(await jumpToTextSearchHit(viewer, hit, signal())).toBe('page_only');
    textNode.data = 'The other  method down-weights outliers.';
    expect(await jumpToTextSearchHit(viewer, hit, signal())).toBe('page_only');
    expect(await jumpToTextSearchHit(viewer, { ...hit, page: 4 }, signal())).toBe('no_page');
    expect(viewer.scrollPageIntoView.mock.calls).toEqual([[{ pageNumber: 2 }], [{ pageNumber: 2 }]]);
    expect(page.querySelector('.sp-flash')).toBeNull();
  });

  it('cancels an old request while its text layer is rendering', async () => {
    vi.useFakeTimers();
    const page = makePage(2, false);
    const controller = new AbortController();
    const jump = jumpToTextSearchHit(fakeViewer([makePage(1), page]), hit, controller.signal);
    controller.abort();
    await vi.advanceTimersByTimeAsync(55);
    expect(await jump).toBe('cancelled');
    expect(page.querySelector('.sp-flash')).toBeNull();
  });

  it('uses a single-use paper-scoped ticket; navigation history carries no PDF text', () => {
    const navigate = vi.fn();
    openTextSearchHit(hit, navigate, false);
    const [url, options] = navigate.mock.calls[0]!;
    expect(url).toBe('/paper/paper-a');
    expect(options.replace).toBe(false);
    expect(Object.keys(options.state)).toEqual(['textSearchTicket']);
    const ticket: string = options.state.textSearchTicket;
    expect(pendingTextSearchHit('other', ticket)).toBeNull();
    expect(pendingTextSearchHit(hit.paperId, ticket)).toBe(hit);
    openTextSearchHit(hit, navigate, true);
    expect(navigate.mock.calls[1]![1].replace).toBe(true);
    const nextTicket = navigate.mock.calls[1]![1].state.textSearchTicket;
    finishTextSearchJump(ticket);
    expect(pendingTextSearchHit(hit.paperId, ticket)).toBeNull();
    expect(pendingTextSearchHit(hit.paperId, nextTicket)).toBe(hit);
    finishTextSearchJump(nextTicket);
    expect(pendingTextSearchHit(hit.paperId, nextTicket)).toBeNull();
  });
});
