import { useCallback, useMemo, type RefObject } from 'react';
import type { HighlightDto, StructureResponse } from '@study-paper/shared/contracts/api';
import type { ReaderActionKind } from '@study-paper/shared/contracts/domain';
import type { useSelectionQuestions } from '../review/SelectionQuestions';
import { useReaderStore, type ReaderStore } from '../state/readerStore';
import { writeLastColor, type useHighlightMutations } from './highlights';
import { selectionSectionId } from './sections';
import { useReaderShortcuts, type HighlightColorValue, type ReaderShortcutAction } from './shortcuts';
import type { useReaderFrame } from './useReaderFrame';
import { NOTICE_CONTEXT_NOT_READY, type PendingArea, type useReaderSelection } from './useReaderSelection';

const NOTICE_NOT_READABLE = 'PDF 본문을 아직 읽을 수 없습니다.';

/** Selection-toolbar actions published to the panels (D). */
type SelectionActionKind = Extract<ReaderActionKind, 'explain' | 'translate' | 'ask' | 'glossary' | 'note'>;
/** What each action needs: translate → readable; explain / ask / glossary → the AI context; note → nothing. */
export const ACTION_NEEDS: Record<SelectionActionKind, 'readable' | 'context' | 'none'> = { explain: 'context', ask: 'context', glossary: 'context', translate: 'readable', note: 'none' };

export interface ReaderUi {
  highlights: readonly HighlightDto[];
  busy: boolean;
  area: PendingArea | null;
  captureBusy: boolean;
  explain(): void;
  makeQuestions(): void;
  act(kind: SelectionActionKind): void;
  highlight(color: HighlightColorValue | 'last'): void;
  capture(what: 'figure' | 'equation' | 'highlight'): void;
  recolor(id: string, color: HighlightColorValue): void;
  remove(id: string): void;
}

interface ActionOptions {
  frame: Pick<ReturnType<typeof useReaderFrame>, 'utilsRef' | 'cardPreview' | 'setCardReq' | 'cardSeq'>;
  selection: Pick<ReturnType<typeof useReaderSelection>, 'area' | 'captureBusy' | 'clearSelection' | 'doHighlight' | 'doCapture'>;
  questions: Pick<ReturnType<typeof useSelectionQuestions>, 'open' | 'active'>;
  location: string;
  structureRef: RefObject<StructureResponse | undefined>;
  requestAction: ReaderStore['requestAction'];
  setNotice(message: string | null): void;
  setExternal(value: null): void;
  dtos: readonly HighlightDto[];
  mutations: ReturnType<typeof useHighlightMutations>;
}

export function useReaderActions({
  frame, selection, questions, location, structureRef, requestAction, setNotice, setExternal, dtos, mutations,
}: ActionOptions) {
  const { utilsRef, cardPreview, setCardReq, cardSeq } = frame;
  const { area, captureBusy, clearSelection, doHighlight, doCapture } = selection;
  const { create, patch, remove } = mutations;
  const openQuestions = questions.open;

  /** Explain / translate / ask / glossary / note with the current selection (ask and note also without one). */
  const doAct = useCallback(
    (kind: SelectionActionKind) => {
      const { selection, paperState } = useReaderStore.getState();
      if (!selection && kind !== 'ask' && kind !== 'note') return;
      const need = ACTION_NEEDS[kind];
      if (need === 'context' && !paperState.contextReady) {
        setNotice(paperState.aiBlockedReason ?? NOTICE_CONTEXT_NOT_READY);
        return;
      }
      if (need === 'readable' && !paperState.readable) {
        setNotice(NOTICE_NOT_READABLE);
        return;
      }
      if (kind === 'explain' && cardPreview && selection?.anchor.kind === 'text' && selection.anchor.rects.length) {
        // M3a preview: the fixed-answer card under the selection, no run (FloatingCard.tsx)
        setCardReq({ id: ++cardSeq.current, rects: selection.anchor.rects, text: selection.text });
      } else if (!selection) {
        requestAction({ kind });
      } else {
        // a note / question on a selection belongs to the selection's section, not the viewport's (C-I10-01)
        const sectionId = selectionSectionId(kind, structureRef.current?.sections, selection.anchor);
        requestAction({ kind, anchor: selection.anchor, text: selection.text, ...(sectionId ? { sectionId } : {}) });
      }
      utilsRef.current?.setTip(null);
    },
    [requestAction, cardPreview],
  );
  const doExplain = useCallback(() => doAct('explain'), [doAct]);

  const makeQuestions = useCallback(() => {
    const { selection, paperState } = useReaderStore.getState();
    if (!paperState.readable || !selection) return;
    const { quote, rects, kind } = selection.anchor;
    const page = rects[0]?.page;
    if (kind !== 'text' || !quote?.exact.trim() || !page) return;
    openQuestions({ page, quote, rects });
    clearSelection();
  }, [openQuestions, clearSelection]);

  const onShortcut = useCallback(
    (a: ReaderShortcutAction) => {
      if (a.kind === 'highlight') doHighlight(a.color);
      else if (a.kind === 'reviewQuestions') makeQuestions();
      else if (a.kind === 'back') useReaderStore.getState().back();
      else if (a.kind === 'escape') {
        setCardReq(null);
        clearSelection();
        setNotice(null);
        setExternal(null);
      } else doAct(a.kind);
    },
    [doAct, doHighlight, clearSelection, makeQuestions],
  );
  useReaderShortcuts(() => ({ path: questions.active ? '' : location, hasSelection: !!useReaderStore.getState().selection, activeElement: document.activeElement }), onShortcut);

  const ui = useMemo<ReaderUi>(
    () => ({
      highlights: dtos,
      busy: create.isPending,
      area,
      captureBusy,
      explain: doExplain,
      makeQuestions,
      act: doAct,
      highlight: doHighlight,
      capture: (w) => void doCapture(w),
      recolor: (id, color) => {
        writeLastColor(color);
        patch.mutate({ id, color }, { onError: (e) => setNotice(`색을 바꾸지 못했습니다: ${e.message}`) });
      },
      remove: (id) => {
        utilsRef.current?.setTip(null);
        remove.mutate(id, { onError: (e) => setNotice(`삭제하지 못했습니다: ${e.message}`) });
      },
    }),
    [dtos, create.isPending, area, captureBusy, doExplain, doAct, doHighlight, makeQuestions, doCapture, patch, remove],
  );

  return ui;
}
