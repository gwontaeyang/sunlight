import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { LastPositionDto, PaperDetailDto, StructureResponse } from '@study-paper/shared/contracts/api';
import { api } from '../api/client';
import { qk } from '../api/queryKeys';
import type { useStructure } from '../api/structure';
import { useReaderStore } from '../state/readerStore';
import type { PdfHighlighterUtils } from '../vendor/pdf-highlighter';
import { createPositionSaver, createPositionSlots, initialScale, POSITION_PUT_TIMEOUT_MS, readViewerPosition, restoreTarget, scrollToViewerPosition, ZOOM_MAX, ZOOM_MIN, type RestoreGate } from './position';
import { currentSectionAt } from './sections';
import type { ReaderPdfViewer } from './useReaderFrame';

/**
 * The position save state of each paper, shared by the readers of that paper in this tab: PUTs go one at a time in
 * order, also across reader mounts, and a reader opened again starts from the newest place still being saved (m-M2-1,
 * C2-R1-01).
 */
const positionSlots = createPositionSlots();
/** Current-section updates while scrolling (BRIEF_C C7). */
export const SECTION_THROTTLE_MS = 200;

interface ControlOptions {
  paperId: string;
  initialPosition: LastPositionDto | null;
  viewer: ReaderPdfViewer | null;
  utilsRef: RefObject<PdfHighlighterUtils | null>;
  pdfDocument: PDFDocumentProxy;
}

export function useReaderControls({ paperId, initialPosition, viewer, utilsRef, pdfDocument }: ControlOptions) {
  // The place to restore: the stored one (papers.get), or the newest one still being saved by a reader of this paper
  // that was just left (its PUT has not settled, so the cached papers.get does not carry it yet — C2-R1-01).
  const [startPosition] = useState(() => positionSlots.get(paperId).restoreBase(initialPosition));
  const [scale, setScale] = useState<number | 'page-width'>(() => initialScale(startPosition));
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // M3a: the page shown in the top bar ("3 / 8") and the page-number box.
  const pageNo = useReaderStore((s) => s.currentPage) ?? 1;
  const setPageNo = useReaderStore((s) => s.setCurrentPage);
  const [pageDraft, setPageDraft] = useState<string | null>(null);

  const zoomBy = (factor: number) => {
    const current = utilsRef.current?.getViewer()?.currentScale ?? 1;
    setScale(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(current * factor * 100) / 100)));
  };

  const pagesCount = viewer?.pagesCount || pdfDocument.numPages;
  const submitPage = (e: FormEvent) => {
    e.preventDefault();
    const n = Number((pageDraft ?? '').trim());
    setPageDraft(null);
    if (Number.isInteger(n) && n >= 1 && n <= pagesCount && n !== pageNo) useReaderStore.getState().jumpToPage(n);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  return { startPosition, scale, scaleRef, setScale, zoomBy, pageNo, setPageNo, pageDraft, setPageDraft, pagesCount, submitPage };
}

interface PositionOptions {
  paperId: string;
  viewer: ReaderPdfViewer | null;
  getViewer(): ReaderPdfViewer | null;
  structureQ: ReturnType<typeof useStructure>;
  structureRef: RefObject<StructureResponse | undefined>;
  gate: RestoreGate;
  qc: QueryClient;
  controls: Pick<ReturnType<typeof useReaderControls>, 'startPosition' | 'scaleRef' | 'setPageNo'>;
}

export function useReaderPosition({ paperId, viewer, getViewer, structureQ, structureRef, gate, qc, controls }: PositionOptions) {
  const { startPosition, scaleRef, setPageNo } = controls;

  // Position restore / save and the current section — once the pdf.js viewer exists.
  useEffect(() => {
    if (!viewer) return;
    const readDto = (): LastPositionDto | null => {
      const p = readViewerPosition(viewer);
      return p ? { page: p.page, zoom: p.zoom, mode: scaleRef.current === 'page-width' ? 'page-width' : 'custom', top: p.top } : null;
    };
    const saver = createPositionSaver({
      read: readDto,
      slot: positionSlots.get(paperId),
      // the deadline also aborts the request itself (the saver counts it as failed after the same time, C2-R1-04)
      save: (body, o) => api.call('papers.position', { params: { id: paperId }, body, keepalive: o.keepalive, signal: AbortSignal.timeout(POSITION_PUT_TIMEOUT_MS) }),
      // The cached papers.get must carry the saved position: reopening the paper in this tab renders from the cache
      // first, and PdfReader keeps the lastPosition of its first render (C-R1-01). Only a position the server confirmed
      // goes there (m-M2-1): a failed PUT must not look saved.
      onSaved: (body) => qc.setQueryData<PaperDetailDto>(qk.paper(paperId), (old) => (old ? { ...old, lastPosition: body } : old)),
    });
    let sectionTimer: ReturnType<typeof setTimeout> | null = null;
    const updateSection = () => {
      const sections = structureRef.current?.sections;
      if (!sections) return;
      const id = currentSectionAt(sections, readViewerPosition(viewer));
      if (useReaderStore.getState().currentSectionId !== id) useReaderStore.getState().setCurrentSectionId(id);
    };
    const onViewArea = () => {
      saver.touch();
      if (sectionTimer) return;
      updateSection();
      sectionTimer = setTimeout(() => {
        sectionTimer = null;
        updateSection();
      }, SECTION_THROTTLE_MS);
    };
    let inited = false;
    let raf = 0;
    const onPagesInit = () => {
      if (inited) return;
      inited = true;
      raf = requestAnimationFrame(() => {
        if (gate.take()) {
          const target = restoreTarget(startPosition, viewer.pagesCount);
          if (target) scrollToViewerPosition(viewer, target);
        }
        saver.start(startPosition);
        updateSection();
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saver.flush(true);
    };
    const onPageHide = () => saver.flush(true);
    viewer.eventBus.on('pagesinit', onPagesInit);
    viewer.eventBus.on('updateviewarea', onViewArea);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    if (viewer.pagesCount > 0) onPagesInit();
    return () => {
      viewer.eventBus.off('pagesinit', onPagesInit);
      viewer.eventBus.off('updateviewarea', onViewArea);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      cancelAnimationFrame(raf);
      if (sectionTimer) clearTimeout(sectionTimer);
      // keepalive: leaving the reader may be the last chance to send; the DOM is already detached, so no fresh read
      saver.flush(true, false);
    };
  }, [viewer, paperId, gate, startPosition, qc]);

  // M3a: the current page for the top bar.
  useEffect(() => {
    if (!viewer) return;
    const onPage = (...a: unknown[]) => {
      const n = (a[0] as { pageNumber?: number } | undefined)?.pageNumber;
      if (typeof n === 'number') setPageNo(n);
    };
    const onInit = () => setPageNo(viewer.currentPageNumber || 1);
    viewer.eventBus.on('pagechanging', onPage);
    viewer.eventBus.on('pagesinit', onInit);
    if (viewer.pagesCount > 0) onInit();
    return () => {
      viewer.eventBus.off('pagechanging', onPage);
      viewer.eventBus.off('pagesinit', onInit);
      setPageNo(null);
    };
  }, [viewer, setPageNo]);

  // The current section once the structure arrives (no scroll needed).
  useEffect(() => {
    const v = getViewer();
    if (!v || !structureQ.data || !v.pagesCount) return;
    useReaderStore.getState().setCurrentSectionId(currentSectionAt(structureQ.data.sections, readViewerPosition(v)));
  }, [structureQ.data, getViewer, viewer]);
}
