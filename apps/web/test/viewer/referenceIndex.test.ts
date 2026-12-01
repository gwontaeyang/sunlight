import { describe, expect, it, vi } from 'vitest';
import type { EquationDto, ReferenceDto, StructureResponse } from '@study-paper/shared/contracts/api';
import { createReferenceResolver } from '../../src/viewer/referenceIndex';

const tag = { page: 2, x: .48, y: .30, w: .024, h: .013 };
const equation: EquationDto = {
  id: 'eq5', htmlId: 'S3.E5', number: '5', sectionId: 'method', ordinal: 5,
  latex: 'q=r', latexRaw: 'q=r', katexOk: true, contextBefore: 'Define q', contextAfter: null,
  pdfPage: 2, pdfOffset: 50, pdfRect: tag,
};
const ref: ReferenceDto = {
  id: 'ref2', htmlId: 'bib.second', ordinal: 2, label: '[2]', title: 'Second study',
  authors: [], year: null, doi: null, arxivId: null, citationCount: null, venue: null,
  rawText: 'Second study', inLibraryPaperId: null,
};
const indexed: StructureResponse = {
  structureSource: 'latexml', equations: [equation],
  sections: [{ id: 'method', parentId: null, htmlId: 'S1', number: '1', title: 'Method',
    level: 1, ordinal: 1, pdfPage: 1, pdfOffset: 0, pdfRect: { page: 1, x: .10, y: .1, w: .15, h: .02 } }],
  references: [ref],
  figures: [{ id: 'fig2', htmlId: 'S2.F2', kind: 'figure', number: '2', caption: 'A test chart', pdfPage: 2, sectionId: null }],
};
const link = (id: string, dest: unknown, rect = [20, 500, 60, 520]) => ({ subtype: 'Link', id, dest, rect });
const xyz = (x = 100, y = 700) => [{ num: 44, gen: 0 }, { name: 'XYZ' }, x, y, null];
const item = (str: string, x: number, top: number) => ({ str, transform: [10, 0, 0, 10, x, 1000 - top - 10], hasEOL: false, width: 120, height: 10 });
function fixture(pages: unknown[][], destinations: Record<string, unknown>, labels: ReturnType<typeof item>[] = []) {
  const readLabels = vi.fn(() => new ReadableStream({ start(c) { c.enqueue({ items: labels }); c.close(); } }));
  const getDestination = vi.fn(async (name: string) => destinations[name] ?? null);
  const doc = { numPages: pages.length, getPage: async (n: number) => ({
    getAnnotations: async () => pages[n - 1] ?? [], streamTextContent: readLabels,
    getViewport: () => ({ width: 1000, height: 1000, convertToViewportPoint: (x: number, y: number) => [x, 1000 - y] }),
  }), getDestination, getPageIndex: async () => 1 };
  const controller = new AbortController();
  const resolver = (structure = indexed) => createReferenceResolver(doc as unknown as Parameters<typeof createReferenceResolver>[0], structure, controller.signal);
  return { resolver, getDestination, readLabels, controller };
}

describe('confirmed PDF reference occurrences', () => {
  it('uses an actual typed destination, its indexed tag, and each occurrence’s own source coordinates and section', async () => {
    const name = 'equation.3.5';
    const f = fixture([[link('first', name), link('second', name, [30, 800, 60, 810]),
      link('footnote', 'Hfootnote.5'), link('page-link', xyz()), { ...link('other-file', name), url: 'https://example.org/' }],
      [link('definition', name, [480, 690, 506, 700])]], { [name]: xyz() });
    const resolver = f.resolver();
    const source = await resolver.readPage(1);
    expect(source.partial).toBe(false);
    expect(source.links.map(l => [l.annotationId, l.sectionId, l.target])).toEqual([
      ['first', 'method', { kind: 'equation', equation }], ['second', 'method', { kind: 'equation', equation }],
    ]);
    expect(source.links[0]?.rect).toMatchObject({ page: 1, x: .02, y: .48 });
    expect(source.links[1]?.rect.y).toBe(.19);
    expect((await resolver.readPage(2)).links).toEqual([]);
    expect(f.getDestination.mock.calls).toEqual([[name]]);
    expect(f.readLabels).not.toHaveBeenCalled();
  });

  it('does not associate a counter with a different line, a different printed number, or two possible equation tags', async () => {
    const f = fixture([[link('wrong-row', 'equation.5'), link('wrong-number', 'equation.9'), link('missing', 'equation.7')], []],
      { 'equation.5': xyz(100, 500), 'equation.9': xyz() });
    expect((await f.resolver().readPage(1)).links.map(l => [l.annotationId, l.target.kind])).toEqual([['wrong-row', 'pdf'], ['wrong-number', 'pdf']]);
    const dup = fixture([[link('ambiguous', 'equation.5')], []], { 'equation.5': xyz() });
    expect((await dup.resolver({ ...indexed, equations: [equation, { ...equation, id: 'other' }] }).readPage(1)).links[0]?.target.kind).toBe('pdf');
  });

  it('accepts an explicit XYZ or FitR only when the source itself names the same equation and the target is on the unique tag', async () => {
    const source = [20, 480, 150, 502];
    const fit = [1, { name: 'FitR' }, 480, 687, 504, 700];
    const f = fixture([[link('xyz', xyz(486, 695), source), link('fit', fit, source),
      link('outside-tag', xyz(440, 695), source), link('number-only', xyz(486, 695), [85, 480, 150, 502]),
      link('only-page', [1, { name: 'Fit' }], source)], []], {}, [item('Eq. (5)', 22, 500)]);
    const { links } = await f.resolver().readPage(1);
    expect(links.map(l => [l.annotationId, l.target.kind])).toEqual([['xyz', 'equation'], ['fit', 'equation']]);
    for (const text of ['(5)', 'Eq. (4)', 'Fig. (5)']) {
      const other = fixture([[link('no', xyz(486, 695), source)], []], {}, [item(text, 22, 500)]);
      expect((await other.resolver().readPage(1)).links).toEqual([]);
    }
  });

  it('does not associate a left-column destination with a same-height equation tag in the right column', async () => {
    const f = fixture([[link('cross', 'equation.5')], []], { 'equation.5': xyz(460, 700) });
    const right = { ...equation, pdfRect: { ...tag, x: .79 } };
    const { links } = await f.resolver({ ...indexed, equations: [right] }).readPage(1);
    expect(links[0]?.target).toMatchObject({ kind: 'pdf', type: 'equation' });
  });

  it('propagates a page read failure but keeps other annotations when one destination lookup fails', async () => {
    const f = fixture([[link('broken', 'equation.broken'), link('ok', 'equation.5')], []], { 'equation.5': xyz() });
    f.getDestination.mockRejectedValueOnce(new Error('broken name'));
    const { links, partial } = await f.resolver().readPage(1);
    expect(partial).toBe(true);
    expect(links.map(l => l.annotationId)).toEqual(['ok']);
    const failed = { numPages: 1, getPage: async () => { throw new Error('unreadable'); } } as unknown as Parameters<typeof createReferenceResolver>[0];
    await expect(createReferenceResolver(failed, indexed, f.controller.signal).readPage(1)).rejects.toThrow('unreadable');
  });

  it('uses bibliography and caption labels AT the PDF destination and rejects a conflicting known key or figure number', async () => {
    const f = fixture([[link('a', 'cite.key'), link('b', 'figure.caption.8'), link('wrong', 'figure.1'), link('other', 'cite.second')], []],
      { 'cite.key': xyz(100, 560), 'figure.caption.8': xyz(100, 320), 'figure.1': xyz(100, 320), 'cite.second': xyz(100, 160) },
      [item('[2] Second study', 100, 440), item('Fig. 2: A test chart', 98, 680), item('[1] First study', 100, 840)]);
    const got = await f.resolver().readPage(1);
    expect(got.links.map(l => [l.annotationId, l.target.kind])).toEqual([['a', 'reference'], ['b', 'figure']]);
    expect(f.readLabels).toHaveBeenCalledTimes(1);
  });

  it('keeps an uploaded PDF’s real destination clipping rectangle separate from indexed content; missing destinations have no preview', async () => {
    const structure = { ...indexed, structureSource: 'pdf-outline' as const, equations: [], references: [], figures: [] };
    const f = fixture([[link('figure', 'figure.1'), link('lost', 'cite.lost'), link('outside', 'figure.2')], []],
      { 'figure.1': [1, { name: 'FitR' }, 150, 200, 750, 800], 'figure.2': xyz(100, 1101) });
    const { links } = await f.resolver(structure).readPage(1);
    expect(links).toHaveLength(1);
    expect(links[0]?.target).toMatchObject({ kind: 'pdf', type: 'figure', destination: { page: 2, x: .15, y: .2, rect: { page: 2, w: .6 } } });
  });

  it('signals an incomplete page when over the limit and stops work when the paper is closed', async () => {
    const f = fixture([Array.from({ length: 300 }, (_, i) => link(String(i), 'equation.3.5')), []], { 'equation.3.5': xyz() });
    const resolver = f.resolver();
    const result = await resolver.readPage(1);
    expect(result.partial).toBe(true);
    expect(result.links.length).toBe(256);
    f.controller.abort();
    await expect(resolver.readPage(2)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
