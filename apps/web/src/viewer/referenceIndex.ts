// Cross-references in the current PDF. Only a Link annotation's GoTo target can create an occurrence.
// An equation number in the surrounding prose, an external URL or a bare page destination cannot.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EquationDto, FigureDto, ReferenceDto, StructureResponse } from '@study-paper/shared/contracts/api';
import { eqNumberKey, type NormRect } from '@study-paper/shared/contracts/domain';
import { isTextItem, itemRect, TEXT_CONTENT_OPTIONS, type ViewportLike } from '@study-paper/shared/anchor/pageText';
import { scaledToNormRect } from './coords';
import { referenceForNumber } from './links';
import { columnOf, createSectionLocator } from './sections';

export interface ReferenceDestination { page: number; x: number | null; y: number | null; rect?: NormRect }
export type ReferenceTarget =
  | { kind: 'equation'; equation: EquationDto }
  | { kind: 'figure'; figure: FigureDto; destination: ReferenceDestination }
  | { kind: 'reference'; reference: ReferenceDto }
  | { kind: 'pdf'; type: 'equation' | 'figure' | 'reference'; destination: ReferenceDestination };
export interface ReferenceOccurrence {
  page: number;
  annotationId: string;
  rect: NormRect;
  sectionId: string | null;
  target: ReferenceTarget;
}
export interface ReferencePage { links: ReferenceOccurrence[]; partial: boolean }

type Doc = Pick<PDFDocumentProxy, 'numPages' | 'getPage' | 'getPageIndex' | 'getDestination'>;
type Label = { kind: 'equation' | 'figure' | 'reference'; number: string; rect: NormRect };
const PAGE_ANNOTATIONS = 256;
const TEXT_ITEMS = 10_000;
const TEXT_CHARS = 200_000;

/** Annotation rectangles in PDF space use a bottom-left origin and may have reversed corners or /Rotate. */
function annotationRect(page: number, box: unknown, viewport: ViewportLike): NormRect | null {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || !(viewport.width > 0 && viewport.height > 0)) return null;
  const [x1, y1] = viewport.convertToViewportPoint(box[0], box[1]);
  const [x2, y2] = viewport.convertToViewportPoint(box[2], box[3]);
  if (![x1, x2, y1, y2].every(Number.isFinite)) return null;
  const rect = scaledToNormRect({ pageNumber: page, x1: x1!, y1: y1!, x2: x2!, y2: y2!, width: viewport.width, height: viewport.height }, page);
  return rect.w > 0 && rect.h > 0 ? rect : null;
}

// pdf.js /XYZ may omit either coordinate ("retain the current coordinate"). In that case we deliberately
// don't invent a side of the page, particularly with rotated pages.
async function destinationOf(doc: Doc, value: string | unknown[], signal: AbortSignal): Promise<ReferenceDestination | null> {
  const dest = typeof value === 'string' ? await doc.getDestination(value) : value;
  signal.throwIfAborted();
  if (!Array.isArray(dest) || !dest[1]) return null;
  // Real pdf.js returns a validated destination array. Explicit annotation values are checked below too.
  const [ref, view] = dest as [number | { num: number; gen: number }, { name: string }];
  if (!['XYZ', 'Fit', 'FitB', 'FitH', 'FitBH', 'FitV', 'FitBV', 'FitR'].includes(view.name)) return null;
  let index: number;
  if (typeof ref === 'number' && Number.isInteger(ref)) index = ref;
  else if (ref && typeof ref === 'object' && Number.isInteger(ref.num) && Number.isInteger(ref.gen)) index = await doc.getPageIndex(ref);
  else return null;
  signal.throwIfAborted();
  if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) return null;
  const page = index + 1;
  const left = dest[2], top = view.name === 'FitR' ? dest[5] : dest[3];
  if (!['XYZ', 'FitR'].includes(view.name) || !Number.isFinite(left) || !Number.isFinite(top)) {
    return { page, x: null, y: null };
  }
  const viewport = (await doc.getPage(page)).getViewport({ scale: 1 });
  signal.throwIfAborted();
  if (view.name === 'FitR') {
    const rect = annotationRect(page, dest.slice(2, 6), viewport);
    return rect ? { page, x: rect.x, y: rect.y, rect } : null;
  }
  const point = viewport.convertToViewportPoint(Number(left), Number(top));
  const x = point[0]! / viewport.width, y = point[1]! / viewport.height;
  return Number.isFinite(x) && x >= 0 && x <= 1 && Number.isFinite(y) && y >= 0 && y <= 1 ? { page, x, y } : null;
}

/** Read only short caption / bibliography labels on destination pages. Never rasterize or build text-layer DOM. */
async function pageLabels(doc: Doc, pageNo: number, signal: AbortSignal): Promise<Label[]> {
  const page = await doc.getPage(pageNo);
  signal.throwIfAborted();
  const viewport = page.getViewport({ scale: 1 });
  const reader = page.streamTextContent(TEXT_CONTENT_OPTIONS).getReader();
  const labels: Label[] = [];
  let count = 0, chars = 0, done = false;
  try {
    for (;;) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) { done = true; return labels; }
      for (const item of part.value.items) {
        if (++count > TEXT_ITEMS) throw new Error('PDF label scan limit');
        if (!isTextItem(item)) continue;
        chars += item.str.length;
        if (chars > TEXT_CHARS) throw new Error('PDF label scan limit');
        const start = item.str.slice(0, 96).trimStart();
        const ref = /^\[(\d{1,3})\](?:\s|$)/.exec(start);
        const fig = /^(?:Fig\.|Figure)\s*([A-Za-z\d]+(?:\.[A-Za-z\d]+)*)\s*(?:[:.]\s|[:.]?$)/i.exec(start);
        const eq = item.str.length <= 64 ? /^(?:eq\.|equation)\s*\(\s*([a-z\d.]+)\s*\)\s*$/i.exec(start) : null;
        const match = ref ?? fig ?? eq;
        if (match) labels.push({ kind: ref ? 'reference' : fig ? 'figure' : 'equation', number: match[1]!, rect: itemRect(pageNo, item, viewport) });
      }
    }
  } finally {
    if (!done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Bounded per-reader caches include in-flight requests (one bibliography page often serves dozens of links).
function remember<K,V>(cache: Map<K, Promise<V>>, key: K, limit: number, read: () => Promise<V>): Promise<V> {
  let p = cache.get(key);
  if (p) return p;
  if (cache.size >= limit) cache.delete(cache.keys().next().value!);
  p = read();
  cache.set(key, p);
  return p;
}

function atEquation(rect: NormRect, dest: ReferenceDestination): boolean {
  if (dest.x === null || dest.y === null || rect.page !== dest.page) return false;
  // Hyperref generally places XYZ at the start of a formula and the indexed printed tag at its right edge.
  // Don't cross the gutter to the same-height tag of the other column. Ambiguous single-column layouts
  // still have a PDF destination preview; they do not acquire a potentially wrong indexed equation.
  if (columnOf({ x: dest.x, w: 0 }) !== columnOf(rect)) return false;
  const dx = rect.x - dest.x;
  return Math.abs(rect.y - dest.y) <= Math.min(.025, Math.max(.011, rect.h * 1.5)) && dx >= -.02 && dx <= .48;
}

function nearLabel(label: Label, dest: ReferenceDestination): boolean {
  if (dest.x === null || dest.y === null) return false;
  const r = label.rect;
  return Math.abs(r.y - dest.y) <= Math.min(.018, Math.max(.008, r.h)) &&
    dest.x >= r.x - .015 && dest.x <= r.x + r.w + .015;
}

export function createReferenceResolver(doc: Doc, structure: StructureResponse, signal: AbortSignal) {
  const targets = new Map<string, Promise<ReferenceTarget | null>>();
  const sectionFor = createSectionLocator(structure.sections);
  const figures = structure.figures.filter(f => f.kind === 'figure');
  const equationsByPage = new Map<number, EquationDto[]>();
  for (const e of structure.equations) {
    if (!e.pdfRect || e.pdfPage !== e.pdfRect.page) continue;
    const group = equationsByPage.get(e.pdfPage);
    if (group) group.push(e);
    else equationsByPage.set(e.pdfPage, [e]);
  }
  const labelPages = new Map<number, Promise<Label[]>>();
  const ids = new Map<string, ('equation' | 'figure' | 'reference')[]>();
  for (const [kind, rows] of [['equation', structure.equations], ['figure', figures], ['reference', structure.references]] as const) {
    for (const row of rows) if (row.htmlId) ids.set(row.htmlId, [...(ids.get(row.htmlId) ?? []), kind]);
  }
  async function resolve(name: string): Promise<ReferenceTarget | null> {
    const direct = ids.get(name);
    if (direct && direct.length !== 1) return null;
    const prefix = name.startsWith('equation.') ? 'equation' : name.startsWith('figure.') ? 'figure' : name.startsWith('cite.') ? 'reference' : null;
    if (direct && prefix && direct[0] !== prefix) return null;
    const kind = prefix ?? direct?.[0];
    if (!kind) return null;
    const destination = await destinationOf(doc, name, signal);
    if (!destination) return null;
    const { page } = destination;
    const fallback: ReferenceTarget | null = destination.y === null ? null : { kind: 'pdf', type: kind, destination };
    if (kind === 'equation') {
      let equation: EquationDto | undefined;
      if (direct) equation = structure.equations.find(e => e.htmlId === name);
      else {
        const suffix = eqNumberKey(name.slice('equation.'.length));
        // The PDF counter "equation.3.5" can print "(5)" OR "(3.5)". Its suffix alone cannot choose.
        const hits = (equationsByPage.get(page) ?? []).filter(e => atEquation(e.pdfRect!, destination));
        if (hits.length === 1 && hits[0]!.number) {
          const n = eqNumberKey(hits[0]!.number);
          if (suffix === n || suffix.endsWith('.' + n)) equation = hits[0];
        }
      }
      if (!equation) return fallback;
      if (equation.pdfPage !== null && equation.pdfPage !== page) return null;
      if (equation.pdfRect && destination.y !== null && !atEquation(equation.pdfRect, destination)) return null;
      return { kind, equation };
    }
    const rows = kind === 'figure' ? figures : structure.references;
    if (!rows.length) return fallback;
    const labels = destination.y !== null ? await remember(labelPages, page, 16, () => pageLabels(doc, page, signal)) : [];
    const hits = labels.filter(l => l.kind === kind && nearLabel(l, destination));
    if (hits.length > 1) return null;
    if (kind === 'figure') {
      const tag = hits[0]?.number;
      const number = name.slice('figure.'.length);
      // figure.caption.2 is a caption counter, not necessarily the printed figure number.
      if (!direct && tag && !name.startsWith('figure.caption.') && number !== tag && !number.endsWith('.' + tag)) return null;
      const figs = figures.filter(f => direct ? f.htmlId === name : tag !== undefined && f.number === tag);
      if (figs.length !== 1) return fallback;
      const figure = figs[0]!;
      if ((tag && figure.number !== tag) || (figure.pdfPage !== null && figure.pdfPage !== page)) return null;
      return { kind, figure, destination };
    }
    const labeled = hits[0] ? referenceForNumber(Number(hits[0].number), structure.references) : null;
    const key = name.slice('cite.'.length);
    const keyedRows = structure.references.filter(r => r.htmlId === name ||
      (prefix === 'reference' && (r.htmlId === key || r.htmlId === 'bib.' + key)));
    if (keyedRows.length > 1) return null;
    const keyed = keyedRows[0];
    if (keyed && hits.length && labeled?.id !== keyed.id) return null;
    const reference = keyed ?? labeled;
    return reference ? { kind, reference } : fallback;
  }

  // An explicit array carries no target type. Accept only an explicit "Eq. (n)" fully inside the link AND
  // an exact destination on the single indexed equation tag. A naked "3" can be a footnote or figure.
  async function explicitEquation(dest: unknown[], source: NormRect): Promise<ReferenceTarget | null> {
    if (!equationsByPage.size || dest.length > 6 || !(dest[1] && typeof dest[1] === 'object' && 'name' in dest[1] &&
        (dest[1].name === 'XYZ' || dest[1].name === 'FitR'))) return null;
    const point = await destinationOf(doc, dest, signal);
    if (!point || point.x === null || point.y === null) return null;
    const { x, y, rect } = point;
    const tags = (equationsByPage.get(point.page) ?? []).filter(e => {
      const tag = e.pdfRect!;
      if (!rect) return x >= tag.x && x <= tag.x + tag.w && y >= tag.y && y <= tag.y + tag.h;
      return Math.abs(tag.x - rect.x) <= .002 && Math.abs(tag.y - rect.y) <= .002 &&
        Math.abs(tag.w - rect.w) <= .002 && Math.abs(tag.h - rect.h) <= .002;
    });
    if (tags.length !== 1 || !tags[0]!.number) return null;
    const labels = await remember(labelPages, source.page, 16, () => pageLabels(doc, source.page, signal));
    const hits = labels.filter(l => l.kind === 'equation' && l.rect.x >= source.x - .001 && l.rect.y >= source.y - .001 &&
      l.rect.x + l.rect.w <= source.x + source.w + .001 && l.rect.y + l.rect.h <= source.y + source.h + .001);
    return hits.length === 1 && eqNumberKey(hits[0]!.number) === eqNumberKey(tags[0]!.number!) ? { kind: 'equation', equation: tags[0]! } : null;
  }

  async function readPage(pageNo: number): Promise<ReferencePage> {
    const links: ReferenceOccurrence[] = [];
    signal.throwIfAborted();
    const page = await doc.getPage(pageNo);
    signal.throwIfAborted();
    const annotations: unknown[] = await page.getAnnotations({ intent: 'display' });
    signal.throwIfAborted();
    const viewport = page.getViewport({ scale: 1 });
    let partial = annotations.length > PAGE_ANNOTATIONS;
    for (const raw of annotations.slice(0, PAGE_ANNOTATIONS)) {
      signal.throwIfAborted();
      const a = raw as { subtype?: string; id?: string; dest?: unknown; rect?: unknown; url?: string; unsafeUrl?: string; action?: string; attachment?: unknown };
      if (!a || a.subtype !== 'Link' || typeof a.id !== 'string' || !a.id || a.url || a.unsafeUrl || a.action || a.attachment) continue;
      const dest = a.dest;
      if (!Array.isArray(dest) && (typeof dest !== 'string' || !dest || dest.length > 512)) continue;
      const rect = annotationRect(pageNo, a.rect, viewport);
      if (!rect) continue;
      try {
        const target = Array.isArray(dest) ? await explicitEquation(dest, rect) : await remember(targets, dest, 2048, () => resolve(dest));
        signal.throwIfAborted();
        if (!target) continue;
        // A clickable equation tag at the definition is not a place in the prose that refers to it.
        const tag = target.kind === 'equation' ? target.equation.pdfRect : null;
        if (tag?.page === pageNo && tag.x < rect.x + rect.w && rect.x < tag.x + tag.w &&
            tag.y < rect.y + rect.h && rect.y < tag.y + tag.h) continue;
        links.push({ page: pageNo, annotationId: a.id, rect, sectionId: sectionFor(rect), target });
      } catch { signal.throwIfAborted(); partial = true; }
    }
    return { links, partial };
  }
  return { readPage };
}
