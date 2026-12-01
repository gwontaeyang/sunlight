import { StrictMode, useLayoutEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EventBus, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfHighlighterUtils } from '../../src/vendor/pdf-highlighter';

const viewers: TestViewer[] = [];
// Control when PDF.js evicts/renders a page. Use its real link service and real React
// roots with mount/unmount effects inside the page. Node 22 lacks the PDF.js bus's Map upsert.
class TestBus extends EventTarget {
  on = this.addEventListener;
  off = this.removeEventListener;
  dispatch(name: string) { this.dispatchEvent(new Event(name)); }
}
class TestViewer {
  pdfDocument: PDFDocumentProxy | null = null;
  readonly l10n = { destroy: vi.fn() };
  readonly container: HTMLElement;
  readonly viewer: HTMLElement;
  readonly eventBus: EventBus;
  readonly linkService: PDFLinkService;
  readonly abortSignal: AbortSignal;
  readonly scrollPageIntoView = vi.fn();
  pageLayer = document.createElement('div');
  constructor(options: { container: HTMLElement; eventBus: EventBus; linkService: PDFLinkService; abortSignal: AbortSignal }) {
    this.container = options.container;
    this.viewer = this.container.firstElementChild as HTMLElement;
    this.eventBus = options.eventBus;
    this.linkService = options.linkService;
    this.abortSignal = options.abortSignal;
    viewers.push(this);
  }
  setDocument(doc: PDFDocumentProxy | null) {
    this.pdfDocument = doc;
    if (doc) this.renderPage();
    else this.viewer.replaceChildren();
  }
  renderPage() {
    this.pageLayer = document.createElement('div');
    this.pageLayer.append(document.createElement('span'));
    this.viewer.replaceChildren(this.pageLayer);
    this.eventBus.dispatch('textlayerrendered', {});
  }
  getPageView() {
    return { textLayer: { div: this.pageLayer }, viewport: { width: 100, height: 100, convertToPdfPoint: () => [0, 0] } };
  }
}

vi.mock('pdfjs-dist/web/pdf_viewer.mjs', async importOriginal => ({
  ...await importOriginal<typeof import('pdfjs-dist/web/pdf_viewer.mjs')>(), EventBus: TestBus, PDFViewer: TestViewer,
}));
const { PdfHighlighter } = await import('../../src/vendor/pdf-highlighter/components/PdfHighlighter');

const doc = () => ({ numPages: 1 }) as PDFDocumentProxy;
const rect = { x1: 0, y1: 0, x2: 1, y2: 1, width: 100, height: 100, pageNumber: 1 };
const highlights = [{ id: 'one', position: { boundingRect: rect, rects: [rect] } }];
let activeHighlights = 0;
function Highlight() {
  useLayoutEffect(() => { activeHighlights++; return () => { activeHighlights--; }; }, []);
  return <span>highlight</span>;
}
const element = (pdf: PDFDocumentProxy, utilsRef = (_: PdfHighlighterUtils) => {}) => (
  <StrictMode><PdfHighlighter pdfDocument={pdf} highlights={highlights} utilsRef={utilsRef}><Highlight /></PdfHighlighter></StrictMode>
);
const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(110); });
beforeEach(() => {
  viewers.length = 0;
  activeHighlights = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(async () => {
  await act(async () => cleanup());
  vi.useRealTimers();
});

it('releases page roots on eviction, document replacement and closing the reader', async () => {
  let pdf = doc();
  const reader = render(element(pdf));
  for (let i = 0; i < 3; i++) {
    await advance();
    const viewer = viewers[i]!;
    expect(viewer.pdfDocument).toBe(pdf);
    expect(viewer.linkService.pdfDocument).toBe(pdf);
    expect(activeHighlights).toBe(1);

    const oldLayer = viewer.pageLayer;
    await act(async () => viewer.renderPage());
    expect(oldLayer.textContent).toBe('');
    expect(viewer.pageLayer.textContent).toBe('highlight');
    expect(activeHighlights).toBe(1);

    pdf = doc();
    await act(async () => { if (i < 2) reader.rerender(element(pdf)); else reader.unmount(); });
    expect(viewer.abortSignal.aborted).toBe(true);
    expect(viewer.pdfDocument).toBeNull();
    expect(viewer.linkService.pdfDocument).toBeNull();
    expect(viewer.linkService.pdfViewer).toBeNull();
    expect(viewer.l10n.destroy).toHaveBeenCalledOnce();
    expect(activeHighlights).toBe(0);
  }
});

it('cancels delayed initialization and scroll listeners when a reader closes', async () => {
  const early = render(element(doc()));
  early.unmount();
  await advance();
  expect(viewers).toHaveLength(0);

  let utils!: PdfHighlighterUtils;
  const reader = render(element(doc(), u => { utils = u; }));
  await advance();
  const viewer = viewers[0]!;
  const container = viewer.container;
  const add = vi.spyOn(container, 'addEventListener');
  act(() => utils.scrollToHighlight(highlights[0]!));
  expect(viewer.scrollPageIntoView).toHaveBeenCalledOnce();
  await act(async () => reader.unmount());
  await advance();
  expect(add.mock.calls.filter(([name]) => name === 'scroll')).toHaveLength(0);
  expect(utils.getViewer()).toBeNull();
});
