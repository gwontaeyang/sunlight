// A PDF and its structure belong to one reader. Previews read only their source page;
// expanding any equation shares one document scan with the other rows.
import { createContext, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { StructureResponse } from '@study-paper/shared/contracts/api';
import { createReferenceResolver, type ReferenceOccurrence, type ReferenceTarget } from './referenceIndex';

const EMPTY_STRUCTURE: StructureResponse = { structureSource: null, sections: [], figures: [], equations: [], references: [] };
const MAX_SCAN_PAGES = 2_000;
const MAX_MENTIONS = 10_000;
const RECENT_PAGES = 16;
const EMPTY_MENTIONS: readonly ReferenceOccurrence[] = [];

interface MentionIndex {
  byEquation: Map<string, ReferenceOccurrence[]>;
  status: 'ready' | 'partial' | 'error';
}

function referenceSession(doc: PDFDocumentProxy, structure: StructureResponse, signal: AbortSignal) {
  const resolver = createReferenceResolver(doc, structure, signal);
  const recent = new Map<number, ReturnType<typeof resolver.readPage>>();
  let scan: Promise<MentionIndex> | undefined;

  function pageLinks(page: number) {
    let result = recent.get(page);
    if (!result) {
      result = resolver.readPage(page);
      recent.set(page, result);
      if (recent.size > RECENT_PAGES) recent.delete(recent.keys().next().value!);
    }
    return result;
  }

  async function scanMentions(): Promise<MentionIndex> {
    const byEquation = new Map<string, ReferenceOccurrence[]>();
    const total = Math.min(doc.numPages, MAX_SCAN_PAGES);
    let partial = total < doc.numPages;
    let read = 0;
    let count = 0;
    for (let page = 1; page <= total; page++) {
      signal.throwIfAborted();
      try {
        const result = await pageLinks(page);
        read++;
        partial ||= result.partial;
        for (const link of result.links) {
          if (link.target.kind !== 'equation') continue;
          if (count === MAX_MENTIONS) return { byEquation, status: 'partial' };
          const id = link.target.equation.id;
          const mentions = byEquation.get(id);
          if (mentions) mentions.push(link);
          else byEquation.set(id, [link]);
          count++;
        }
      } catch {
        signal.throwIfAborted();
        partial = true;
      }
      if (page % 16 === 0 && page < total) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    return { byEquation, status: !read ? 'error' : partial ? 'partial' : 'ready' };
  }

  return {
    doc, structure,
    async lookup(page: number, id: string): Promise<ReferenceTarget | null> {
      if (!Number.isInteger(page) || page < 1 || page > doc.numPages || signal.aborted) return null;
      const { links } = await pageLinks(page);
      return signal.aborted ? null : links.find(link => link.annotationId === id)?.target ?? null;
    },
    mentions: () => (scan ??= scanMentions()),
  };
}

type Session = ReturnType<typeof referenceSession>;
const SessionContext = createContext<Session | null>(null);
const PublishContext = createContext<Dispatch<SetStateAction<Session | null>> | null>(null);
const noTarget = async () => null;

export function ReferenceLinksProvider({ children }: { children: ReactNode }) {
  const [session, publish] = useState<Session | null>(null);
  return <PublishContext.Provider value={publish}><SessionContext.Provider value={session}>{children}</SessionContext.Provider></PublishContext.Provider>;
}

export function usePdfLinkLookup(doc: PDFDocumentProxy, structure: StructureResponse = EMPTY_STRUCTURE) {
  const publish = useContext(PublishContext);
  const current = useContext(SessionContext);
  useEffect(() => {
    if (!publish) return;
    const lifetime = new AbortController();
    const session = referenceSession(doc, structure, lifetime.signal);
    publish(session);
    return () => {
      lifetime.abort();
      publish(previous => previous === session ? null : previous);
    };
  }, [publish, doc, structure]);
  return current?.doc === doc && current.structure === structure ? current.lookup : noTarget;
}

export function useEquationMentions(id: string, open: boolean): {
  status: MentionIndex['status'] | 'idle' | 'loading' | 'unavailable';
  mentions: readonly ReferenceOccurrence[];
} {
  const session = useContext(SessionContext);
  const [result, setResult] = useState<{ session: Session; index: MentionIndex } | null>(null);
  useEffect(() => {
    if (!session || !open) return;
    let active = true;
    void session.mentions().then(index => {
      if (active) setResult({ session, index });
    }, () => {
      if (active) setResult({ session, index: { status: 'error', byEquation: new Map() } });
    });
    return () => { active = false; };
  }, [session, open]);
  const index = result && result.session === session ? result.index : null;
  return {
    status: !open ? 'idle' : !session ? 'unavailable' : index?.status ?? 'loading',
    mentions: index?.byEquation.get(id) ?? EMPTY_MENTIONS,
  };
}
