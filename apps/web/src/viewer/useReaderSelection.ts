import { useCallback, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { NormRect } from '@study-paper/shared/contracts/domain';
import type { CaptureSize } from '@study-paper/shared/image/capture';
import { useReaderStore, type ReaderStore } from '../state/readerStore';
import type { PdfHighlighterUtils, PdfSelection } from '../vendor/pdf-highlighter';
import { CAPTURE_ERROR_TEXT, CaptureError, captureArea, captureSizeFor } from './AreaCapture';
import { scaledToNormRect } from './coords';
import { readLastColor, writeLastColor, type useHighlightMutations } from './highlights';
import { SELECTION_NOTICES, selectionFromRange } from './selection';
import type { HighlightColorValue } from './shortcuts';

export const NOTICE_CONTEXT_NOT_READY = '색인 준비 중입니다. 설명은 준비가 끝난 뒤 쓸 수 있습니다.';

/** A finished Ctrl+drag selection waiting for the capture menu. */
export interface PendingArea {
  rect: NormRect;
  size: CaptureSize;
}

interface SelectionOptions {
  pdfDocument: PDFDocumentProxy;
  utilsRef: RefObject<PdfHighlighterUtils | null>;
  create: ReturnType<typeof useHighlightMutations>['create'];
  setSelection: ReaderStore['setSelection'];
  requestAction: ReaderStore['requestAction'];
  setNotice(message: string | null): void;
}

export function useReaderSelection({ pdfDocument, utilsRef, create, setSelection, requestAction, setNotice }: SelectionOptions) {
  const [area, setArea] = useState<PendingArea | null>(null);
  const areaRef = useRef(area);
  areaRef.current = area;
  const [captureBusy, setCaptureBusy] = useState(false);

  const clearArea = useCallback(() => {
    if (!areaRef.current) return;
    setArea(null);
    utilsRef.current?.resetAreaSelection();
  }, []);
  const clearSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    clearArea();
    utilsRef.current?.setTip(null);
  }, [setSelection, clearArea]);

  const onSelection = useCallback(
    (sel: PdfSelection) => {
      if (sel.type === 'area') {
        // Ctrl+drag: the rect on the page where the drag started, cut to that page (scaledToNormRect clamps).
        const rect = scaledToNormRect(sel.position.boundingRect);
        setSelection(null);
        setNotice(null);
        void pdfDocument.getPage(rect.page).then(
          (page) => {
            const size = rect.w > 0 && rect.h > 0 ? captureSizeFor(page, rect) : null;
            if (!size) {
              // an output side under 8 px: the selection is ignored (no menu)
              utilsRef.current?.resetAreaSelection();
              utilsRef.current?.setTip(null);
              return;
            }
            setArea({ rect, size });
          },
          () => utilsRef.current?.setTip(null),
        );
        return;
      }
      if (sel.type !== 'text') return;
      clearArea();
      const domSel = window.getSelection();
      const range = domSel && domSel.rangeCount ? domSel.getRangeAt(0) : null;
      const r = range ? selectionFromRange(range) : ({ ok: false, reason: 'empty' } as const);
      if (r.ok) {
        setSelection({ anchor: r.anchor, text: r.text });
        setNotice(null);
      } else {
        setSelection(null);
        setNotice(SELECTION_NOTICES[r.reason] || null);
        if (r.reason === 'multi_page') utilsRef.current?.setTip(null);
      }
    },
    [setSelection, pdfDocument, clearArea],
  );

  const doHighlight = useCallback(
    (color: HighlightColorValue | 'last') => {
      const sel = useReaderStore.getState().selection;
      if (!sel || sel.anchor.kind !== 'text' || !sel.anchor.quote || !sel.anchor.rects.length) return;
      const page = sel.anchor.rects[0]!.page;
      if (sel.anchor.rects.some((r) => r.page !== page)) {
        setNotice(SELECTION_NOTICES.multi_page);
        return;
      }
      const c = color === 'last' ? readLastColor() : color;
      writeLastColor(c);
      create.mutate(
        { kind: 'text', color: c, quote: sel.anchor.quote, page, rects: sel.anchor.rects },
        { onSuccess: clearSelection, onError: (e) => setNotice(`하이라이트를 저장하지 못했습니다: ${e.message}`) },
      );
    },
    [create, clearSelection],
  );

  const doCapture = useCallback(
    async (what: 'figure' | 'equation' | 'highlight') => {
      const a = areaRef.current;
      if (!a) return;
      const { paperState } = useReaderStore.getState();
      if (what !== 'highlight' && !paperState.contextReady) {
        setNotice(paperState.aiBlockedReason ?? NOTICE_CONTEXT_NOT_READY);
        return;
      }
      setCaptureBusy(true);
      try {
        const page = await pdfDocument.getPage(a.rect.page);
        const cap = await captureArea(page, a.rect);
        if (!cap) return; // smaller than the server accepts: ignored
        if (what === 'highlight') {
          create.mutate(
            { kind: 'area', color: readLastColor(), page: a.rect.page, rects: [a.rect], imagePng: cap.pngBase64 },
            { onError: (e) => setNotice(`영역 하이라이트를 저장하지 못했습니다: ${e.message}`) },
          );
        } else {
          requestAction({ kind: what, anchor: { kind: 'area', rects: [a.rect] }, imagePng: cap.pngBase64, capture: { widthPx: cap.widthPx, heightPx: cap.heightPx } });
        }
      } catch (e) {
        setNotice(e instanceof CaptureError ? CAPTURE_ERROR_TEXT[e.code] : `영역을 캡처하지 못했습니다: ${(e as Error).message}`);
      } finally {
        setCaptureBusy(false);
        setArea(null);
        utilsRef.current?.resetAreaSelection();
        utilsRef.current?.setTip(null);
      }
    },
    [pdfDocument, create, requestAction],
  );

  return { area, areaRef, setArea, captureBusy, clearSelection, onSelection, doHighlight, doCapture };
}
