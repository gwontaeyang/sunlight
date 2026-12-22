import { useCallback, useEffect, useRef, useState } from 'react';
import { isE2e } from '../api/token';
import type { PdfHighlighterUtils } from '../vendor/pdf-highlighter';
import { cardPreviewEnabled, type FloatingCardRequest } from './FloatingCard';
import type { PositionViewerLike } from './position';

/** Exposes viewer internals to Playwright only (parity.spec.ts, reader.spec.ts): the page has <meta name="sp-e2e">. */
export function exposeForE2e(key: '__spViewer' | '__spReader', value: unknown) {
  if (isE2e()) (window as unknown as Record<string, unknown>)[key] = value;
}

/**
 * Without a PDF /Lang, pdf.js measures text on a canvas with lang="". In Korean Chrome on Windows that canvas
 * uses the default Latin fonts, while DOM spans with lang="" use the browser UI language's generic fonts.
 * The width mismatch shifts selections and citation links. Use English on .pdfViewer to match the canvas,
 * preserving any /Lang set by pdf.js and leaving the surrounding Korean UI alone.
 */
export function matchTextLayerLang(viewerEl: Element | null | undefined) {
  if (viewerEl && !viewerEl.hasAttribute('lang')) viewerEl.setAttribute('lang', 'en');
}

/** pdf.js PDFViewer as used by the reader (positions + its event bus). */
export type ReaderPdfViewer = PositionViewerLike & {
  linkService: { goToDestination(name: string): Promise<void> };
  currentScaleValue: string;
  currentPageNumber: number;
  scrollPageIntoView(o: { pageNumber: number }): void;
  eventBus: { on(name: string, fn: (...a: unknown[]) => void): void; off(name: string, fn: (...a: unknown[]) => void): void };
};

export function useReaderFrame() {
  const utilsRef = useRef<PdfHighlighterUtils | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  // M3a: the floating card host (sibling of the PDF scroll container) and its preview switch (?sl-card=fixed).
  const [frameEl, setFrameEl] = useState<HTMLDivElement | null>(null);
  const setFrame = useCallback((el: HTMLDivElement | null) => {
    frameRef.current = el;
    setFrameEl(el);
  }, []);
  const [cardPreview] = useState(() => cardPreviewEnabled());
  const [cardReq, setCardReq] = useState<FloatingCardRequest | null>(null);
  const cardSeq = useRef(0);
  useEffect(() => {
    const el = frameRef.current?.querySelector('.pdfViewer');
    if (!el) return;
    matchTextLayerLang(el);
    // PDFViewer.setDocument() removes `lang` again (and may set the PDF's own): re-apply whenever it is removed.
    const mo = new MutationObserver(() => matchTextLayerLang(el));
    mo.observe(el, { attributes: true, attributeFilter: ['lang'] });
    return () => mo.disconnect();
  }, []);

  // The pdf.js viewer once the vendored highlighter created it (published outside render, see utilsCallback).
  const [viewer, setViewer] = useState<ReaderPdfViewer | null>(null);
  const viewerSeen = useRef<unknown>(null);
  const getViewer = useCallback(() => (utilsRef.current?.getViewer() as unknown as ReaderPdfViewer | null) ?? null, []);
  const utilsCallback = useCallback((u: PdfHighlighterUtils) => {
    utilsRef.current = u;
    exposeForE2e('__spViewer', u);
    // Called while the highlighter renders: publish a new viewer outside that render.
    const v = u.getViewer();
    if (v && viewerSeen.current !== v) {
      viewerSeen.current = v;
      queueMicrotask(() => setViewer(v as unknown as ReaderPdfViewer));
    }
  }, []);
  const enableAreaSelection = useCallback((e: MouseEvent) => e.ctrlKey, []);

  return {
    frameRef, frameEl, setFrame, utilsRef, viewer, getViewer, utilsCallback, enableAreaSelection,
    cardPreview, cardReq, setCardReq, cardSeq,
  };
}
