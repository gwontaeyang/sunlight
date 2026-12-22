import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import type { StructureResponse } from '@study-paper/shared/contracts/api';
import { useReaderStore, type ReaderStore } from '../state/readerStore';
import type { useHighlights } from './highlights';
import { createNavigator } from './jump';
import { readViewerPosition, RestoreGate, scrollToViewerPosition, ZOOM_MAX, ZOOM_MIN } from './position';
import { PositionStack, type StackPosition } from './positionStack';
import { finishTextSearchJump, jumpToTextSearchHit, pendingTextSearchHit } from './searchJump';
import { exposeForE2e, type ReaderPdfViewer } from './useReaderFrame';

interface NavigationOptions {
  paperId: string;
  viewer: ReaderPdfViewer | null;
  getViewer(): ReaderPdfViewer | null;
  structureRef: RefObject<StructureResponse | undefined>;
  highlightsQ: ReturnType<typeof useHighlights>;
  navigation: { textSearchTicket?: string } | null;
  searchParams: URLSearchParams;
  registerNavigator: ReaderStore['registerNavigator'];
  setCanGoBack: ReaderStore['setCanGoBack'];
  setScale(scale: number): void;
  setNotice(message: string | null): void;
}

export function useReaderNavigation({
  paperId, viewer, getViewer, structureRef, highlightsQ, navigation, searchParams,
  registerNavigator, setCanGoBack, setScale, setNotice,
}: NavigationOptions) {
  const searchTicket = navigation?.textSearchTicket;
  const sourceHighlight = searchParams.get('highlight');
  const evidencePage = searchParams.get('evidencePage');
  const jumpedHighlight = useRef<string | null>(null);

  // Position stack ("뒤로") and the restore gate (a jump before the restore wins).
  const stack = useMemo(() => new PositionStack((b) => setCanGoBack(b)), [setCanGoBack]);
  const gate = useMemo(() => new RestoreGate(), []);
  const cancelSearchJump = useRef<(() => void) | null>(null);
  useEffect(() => () => setCanGoBack(false), [setCanGoBack]);

  const applyPosition = useCallback(
    (p: StackPosition) => {
      const v = getViewer();
      if (!v) return;
      if (Math.abs(p.zoom - v.currentScale) > 1e-3) {
        const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p.zoom));
        setScale(z);
        v.currentScaleValue = String(z);
      }
      scrollToViewerPosition(v, p);
      // pdf.js may lay the pages out again after a zoom change: apply once more on the next frame.
      requestAnimationFrame(() => scrollToViewerPosition(getViewer(), p));
    },
    [getViewer],
  );
  const beforeJump = useCallback(() => {
    cancelSearchJump.current?.();
    gate.markJumped();
    const p = readViewerPosition(getViewer());
    if (p) stack.push(p);
  }, [gate, getViewer, stack]);
  const goBack = useCallback(() => {
    const p = stack.pop();
    if (!p) return false;
    cancelSearchJump.current?.();
    applyPosition(p);
    return true;
  }, [stack, applyPosition]);

  // Navigator for D (jumps, back) and e2e handles.
  useEffect(() => {
    if (!viewer) return;
    const nav = createNavigator({ getViewer, getStructure: () => structureRef.current, beforeJump, back: goBack });
    // The PDF metadata and its page count can appear before pdf.js has built its page views.
    const ready = () => registerNavigator(nav);
    viewer.eventBus.on('pagesinit', ready);
    if (viewer.pagesCount > 0) ready();
    exposeForE2e('__spReader', useReaderStore);
    return () => {
      viewer.eventBus.off('pagesinit', ready);
      if (useReaderStore.getState().navigator === nav) registerNavigator(null);
    };
  }, [viewer, registerNavigator, getViewer, beforeJump, goBack]);

  // A manual relation stores a PDF page, not a quote. Wait for the normal navigator to own this document.
  useEffect(() => {
    if (!viewer || !evidencePage || !/^[1-9]\d*$/.test(evidencePage)) return;
    const page = Number(evidencePage);
    const jump = () => {
      if (!viewer.pagesCount) return;
      viewer.eventBus.off('pagesinit', jump);
      if (page <= viewer.pagesCount) useReaderStore.getState().jumpToPage(page);
      else setNotice('저장된 근거 쪽이 현재 PDF에 없습니다.');
    };
    viewer.eventBus.on('pagesinit', jump);
    jump();
    return () => viewer.eventBus.off('pagesinit', jump);
  }, [viewer, evidencePage, navigation]);

  // A review card carries the persisted highlight id, including after the reader remounts.
  useEffect(() => {
    if (!viewer || !sourceHighlight || jumpedHighlight.current === sourceHighlight || !highlightsQ.data) return;
    const source = highlightsQ.data.highlights.find(h => h.id === sourceHighlight);
    if (!source) { setNotice('복습 카드의 원문 위치를 찾지 못했습니다.'); return; }
    const jump = () => {
      if (jumpedHighlight.current === sourceHighlight || !viewer.pagesCount) return;
      jumpedHighlight.current = sourceHighlight;
      useReaderStore.getState().jumpToAnchor({ kind: source.kind, rects: source.rects, quote: source.quote ?? undefined });
    };
    viewer.eventBus.on('pagesinit', jump);
    jump();
    return () => viewer.eventBus.off('pagesinit', jump);
  }, [viewer, sourceHighlight, highlightsQ.data]);

  // A library result can arrive before pdf.js has created pages. Share the restore gate and
  // position stack with normal jumps, and stop locating a virtual page if another jump wins.
  useEffect(() => {
    const hit = pendingTextSearchHit(paperId, searchTicket);
    if (!viewer || !hit) return;
    const controller = new AbortController();
    const cancel = () => {
      controller.abort();
      finishTextSearchJump(searchTicket);
    };
    const jump = async () => {
      if (!viewer.pagesCount || controller.signal.aborted || !pendingTextSearchHit(paperId, searchTicket)) return;
      viewer.eventBus.off('pagesinit', jump);
      if (hit.page <= viewer.pagesCount) beforeJump();
      cancelSearchJump.current = cancel;
      setNotice(null);
      const result = await jumpToTextSearchHit(viewer, hit, controller.signal);
      if (controller.signal.aborted) return;
      if (result === 'no_page') setNotice('검색 결과의 쪽이 현재 PDF에 없습니다. 다시 검색해 주세요.');
      if (result === 'page_only') setNotice('해당 쪽을 열었습니다. 검색한 글자의 위치를 찾지 못했습니다.');
      finishTextSearchJump(searchTicket);
      cancelSearchJump.current = null;
    };
    viewer.eventBus.on('pagesinit', jump);
    void jump();
    return () => {
      viewer.eventBus.off('pagesinit', jump);
      controller.abort();
      if (cancelSearchJump.current === cancel) cancelSearchJump.current = null;
    };
  }, [viewer, paperId, searchTicket, beforeJump]);

  return { gate, beforeJump };
}
