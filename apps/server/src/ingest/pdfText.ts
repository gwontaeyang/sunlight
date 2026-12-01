// PDF → PageText[] with pdfjs-dist (legacy build for Node). Owner A (v0 by S0).
// Limits (PLAN 3 "PDF 처리량"): more than 300 pages → IngestError('too_large') before any page is read;
// the whole extraction (load + every page) must finish within 120 s → IngestError('timeout'). A caller
// signal (shutdown, paper deleted) → IngestError('cancelled'). The pdf.js task is destroyed in every case.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { buildPageText, TEXT_CONTENT_OPTIONS } from '@study-paper/shared/anchor/pageText';
import { LIMITS } from '@study-paper/shared/contracts/api';
import type { PageText } from '@study-paper/shared/contracts/domain';
import type { PDFPageProxy, TextContent } from 'pdfjs-dist/types/src/display/api';
import { IngestError } from './errors';
import { cleanPdfTitle, UploadLayout, uploadBookmarks, type OutlineKind, type UploadSection } from './uploadOutline';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));
/** Version recorded in page_texts.pdfjsVersion (server and web must use the same pdfjs-dist). */
export const PDFJS_VERSION: string = (require('pdfjs-dist/package.json') as { version: string }).version;

export const MAX_PDF_PAGES: number = LIMITS.maxPdfPages;
export const TEXT_TIMEOUT_MS = 120_000;
const TEXT_LIMITS = { pageItems: 50_000, pageChars: 800_000, documentItems: 250_000, documentChars: 4_000_000 };

type PdfjsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsPromise: Promise<PdfjsModule> | null = null;
function loadPdfjs(): Promise<PdfjsModule> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

export interface ExtractedPdf {
  pageCount: number;
  pages: PageText[];
}

export interface ExtractOptions {
  maxPages?: number;
  /** Decoded text limits for tests. Characters are UTF-16 units, including inserted newlines. */
  textLimits?: Partial<typeof TEXT_LIMITS>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Clock for the between-page deadline check (tests). */
  now?: () => number;
}

export interface ExtractedUpload extends ExtractedPdf {
  title: string;
  outlineKind: OutlineKind;
  sections: UploadSection[];
}

type Guard = <T>(p: Promise<T>) => Promise<T>;
interface TextBudget { limits: typeof TEXT_LIMITS; items: number; chars: number }

/** Check decoded sizes before indexing each chunk. Only uploads retain raw items for layout analysis. */
async function readPageText(page: PDFPageProxy, guard: Guard, budget: TextBudget,
    viewport: ReturnType<PDFPageProxy['getViewport']>, layoutContent: TextContent | null): Promise<PageText> {
  const reader = page.streamTextContent(TEXT_CONTENT_OPTIONS).getReader();
  const text: PageText = { page: page.pageNumber, text: '', items: [] };
  let pageItems = 0;
  try {
    for (;;) {
      const { value, done } = await guard(reader.read());
      if (done) return text;
      const chunk = value as TextContent;
      pageItems += chunk.items.length;
      budget.items += chunk.items.length;
      if (pageItems > budget.limits.pageItems || budget.items > budget.limits.documentItems)
        throw new IngestError('too_large', 'PDF text item limit exceeded');
      let chunkChars = 0;
      for (const item of chunk.items) {
        if ('str' in item) chunkChars += item.str.length + (item.hasEOL ? 1 : 0);
      }
      budget.chars += chunkChars;
      if (text.text.length + chunkChars > budget.limits.pageChars || budget.chars > budget.limits.documentChars)
        throw new IngestError('too_large', 'PDF text length limit exceeded');
      if (layoutContent) {
        for (const item of chunk.items) layoutContent.items.push(item);
        Object.assign(layoutContent.styles, chunk.styles);
      }
      // Chunk-local offsets start at zero. Shift them by the preceding text's UTF-16 length.
      const part = buildPageText(page.pageNumber, chunk.items, viewport);
      for (const item of part.items) {
        item.start += text.text.length;
        text.items.push(item);
      }
      text.text += part.text;
    }
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function extractUploadedPdf(data: Uint8Array, filename: string, opts: ExtractOptions = {}): Promise<ExtractedUpload> {
  return extractPdf(data, opts, filename);
}
export async function extractPageTexts(data: Uint8Array, opts: ExtractOptions = {}): Promise<ExtractedPdf> {
  return extractPdf(data, opts);
}
function extractPdf(data: Uint8Array, opts: ExtractOptions, filename: string): Promise<ExtractedUpload>;
function extractPdf(data: Uint8Array, opts: ExtractOptions): Promise<ExtractedPdf>;
async function extractPdf(data: Uint8Array, opts: ExtractOptions, filename?: string): Promise<ExtractedPdf | ExtractedUpload> {
  const maxPages = opts.maxPages ?? MAX_PDF_PAGES;
  const timeoutMs = opts.timeoutMs ?? TEXT_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const deadline = now() + timeoutMs;
  if (opts.signal?.aborted) throw new IngestError('cancelled', 'text extraction cancelled');

  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: data.slice(),
    useSystemFonts: false,
    standardFontDataUrl: join(pdfjsRoot, 'standard_fonts') + '/',
    cMapUrl: join(pdfjsRoot, 'cmaps') + '/',
    cMapPacked: true,
  });

  // Rejects when the wall-clock limit passes or the caller aborts; raced against every pdf.js await.
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new IngestError('timeout', `text extraction exceeded ${timeoutMs} ms`)), timeoutMs);
    onAbort = () => reject(new IngestError('cancelled', 'text extraction cancelled'));
    opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
  stop.catch(() => {}); // observed through the races below
  const guard = <T>(p: Promise<T>): Promise<T> => Promise.race([p, stop]);
  const checkClock = () => {
    if (opts.signal?.aborted) throw new IngestError('cancelled', 'text extraction cancelled');
    if (now() > deadline) throw new IngestError('timeout', `text extraction exceeded ${timeoutMs} ms`);
  };

  try {
    let doc: Awaited<typeof task.promise>;
    try {
      doc = await guard(task.promise);
    } catch (e) {
      if (e instanceof IngestError) throw e;
      throw new IngestError('invalid_pdf', `pdf.js cannot open the file: ${(e as Error).message}`);
    }
    if (doc.numPages > maxPages) throw new IngestError('too_large', `PDF has ${doc.numPages} pages (limit ${maxPages})`);
    const pages: PageText[] = [];
    const layout = filename !== undefined ? new UploadLayout() : null;
    const budget = { items: 0, chars: 0, limits: { ...TEXT_LIMITS, ...opts.textLimits } };
    for (let n = 1; n <= doc.numPages; n++) {
      checkClock();
      const page = await guard(doc.getPage(n));
      try {
        const viewport = page.getViewport({ scale: 1 });
        const content = layout ? { items: [], styles: Object.create(null), lang: null } : null;
        const text = await readPageText(page, guard, budget, viewport, content);
        pages.push(text);
        if (layout && content) await layout.add(text, content, viewport, checkClock);
      } finally { page.cleanup(); }
    }
    checkClock();
    const extracted = { pageCount: doc.numPages, pages };
    if (!layout || filename === undefined) return extracted;
    // Missing or malformed optional metadata/bookmarks do not prevent reading an otherwise valid PDF.
    const meta = await guard(doc.getMetadata().catch(() => null));
    const info = meta?.info as { Title?: unknown } | undefined;
    const title = cleanPdfTitle(info?.Title) || cleanPdfTitle(meta?.metadata?.get('dc:title'))
      || cleanPdfTitle(filename.replace(/\.pdf$/i, '')) || 'PDF';
    let sections = await guard(uploadBookmarks(doc, layout, checkClock).catch((error: unknown) => {
      if (error instanceof IngestError) throw error;
      return [];
    }));
    const bookmarked = sections.length > 0;
    if (!bookmarked) sections = await layout.estimate(title, checkClock);
    checkClock();
    return { ...extracted, title, sections, outlineKind: bookmarked ? 'bookmarks' : sections.length ? 'estimated' : 'none' };
  } finally {
    clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    await task.destroy().catch(() => {});
  }
}
