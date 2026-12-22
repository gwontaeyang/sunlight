import { useEffect, useState, type RefObject } from 'react';
import type { StructureResponse } from '@study-paper/shared/contracts/api';
import { useReaderStore } from '../state/readerStore';
import { handleLinkClick, type LinkHandlerContext } from './links';
import type { ReaderPdfViewer } from './useReaderFrame';

interface PdfLinkOptions {
  frameRef: RefObject<HTMLDivElement | null>;
  structureRef: RefObject<StructureResponse | undefined>;
  lookupReference: LinkHandlerContext['lookup'];
  getViewer(): ReaderPdfViewer | null;
  beforeJump(): void;
}

export function usePdfLinkClicks({ frameRef, structureRef, lookupReference, getViewer, beforeJump }: PdfLinkOptions) {
  const [external, setExternal] = useState<{ url: string; host: string } | null>(null);

  // PDF links: one capture-phase click / auxclick handler that runs before pdf.js (links.ts).
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let lastClick = 0;
    const onClick = (e: MouseEvent) => {
      const sequence = ++lastClick;
      void handleLinkClick(e, {
        references: () => structureRef.current?.references ?? [],
        lookup: lookupReference,
        isCurrent: () => sequence === lastClick,
        followDestination: name => { void getViewer()?.linkService.goToDestination(name).catch(() => {}); },
        focusReference: (referenceOrdinal) => useReaderStore.getState().focusPanel({ tab: 'references', referenceOrdinal }),
        beforeInternalJump: beforeJump,
        confirmExternal: (url, host) => setExternal({ url, host }),
      });
    };
    frame.addEventListener('click', onClick, true);
    frame.addEventListener('auxclick', onClick, true); // middle click: same confirmation (links.ts)
    return () => {
      lastClick++;
      frame.removeEventListener('click', onClick, true);
      frame.removeEventListener('auxclick', onClick, true);
    };
  }, [beforeJump, getViewer, lookupReference]);

  return { external, setExternal };
}
