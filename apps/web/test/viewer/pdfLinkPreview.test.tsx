import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, expect, it, vi } from 'vitest';
import { structureFixture } from '../panel/structureFixture';
import { PdfLinkPreview } from '../../src/viewer/PdfLinkPreview';
import type { ReferenceTarget } from '../../src/viewer/referenceIndex';

afterEach(() => { cleanup(); document.body.replaceChildren(); vi.restoreAllMocks(); });

const structure = structureFixture();
const eq: ReferenceTarget = { kind: 'equation', equation: { ...structure.equations[0]!, contextAfter: 'Where x denotes a measured distance.' } };
const ref: ReferenceTarget = { kind: 'reference', reference: structure.references[1]! };
const dest = { page: 9, x: 0.2, y: 0.4 };

function mount(lookup: (page: number, id: string) => Promise<ReferenceTarget | null>, getPage = vi.fn()) {
  const frame = document.createElement('div');
  frame.innerHTML = '<div class="page" data-page-number="3"><div class="annotationLayer">' +
    '<section class="linkAnnotation" data-annotation-id="a" data-internal-link><a href="#equation.1" aria-describedby="original"></a></section>' +
    '<section class="linkAnnotation" data-annotation-id="b" data-internal-link><a href="#cite.paper"></a></section>' +
    '<section class="linkAnnotation" data-annotation-id="web"><a href="https://example.org"></a></section></div></div>';
  const host = document.createElement('div');
  frame.append(host);
  document.body.append(frame);
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 850));
  const [a, b, web] = frame.querySelectorAll('a');
  for (const link of [a!, b!, web!]) vi.spyOn(link, 'getBoundingClientRect').mockReturnValue(new DOMRect(160, 220, 17, 13));
  render(<PdfLinkPreview frame={frame} pdfDocument={{ getPage } as unknown as PDFDocumentProxy} lookup={lookup} />, { container: host });
  return { a: a!, b: b!, web: web!, frame };
}

it('previews a confirmed equation at keyboard focus; Escape keeps focus and preserves PDF link behavior and descriptions', async () => {
  const lookup = vi.fn().mockResolvedValue(eq);
  const { a } = mount(lookup);
  act(() => a.focus());
  const tip = await screen.findByRole('tooltip');
  expect(lookup).toHaveBeenCalledWith(3, 'a');
  expect(tip.textContent).toContain('수식 (1)');
  expect(tip.querySelector('.katex')).not.toBeNull();
  expect(tip.textContent).toContain('Where x denotes a measured distance.');
  expect(a.getAttribute('aria-describedby')?.split(' ')).toEqual(['original', tip.id]);
  expect(a.getAttribute('aria-label')).toBe('수식 (1) 참조');
  expect(document.activeElement).toBe(a);
  fireEvent.keyDown(a, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(a.getAttribute('aria-describedby')).toBe('original');
  expect(a.hasAttribute('aria-label')).toBe(false);
  expect(document.activeElement).toBe(a);
  const follow = vi.fn((e: Event) => { expect(e.defaultPrevented).toBe(false); e.preventDefault(); });
  a.addEventListener('click', follow);
  fireEvent.click(a);
  expect(follow).toHaveBeenCalledOnce();
});

it('keeps a previous asynchronous result from replacing a new source, and skips external or unresolved links', async () => {
  let finish!: (target: ReferenceTarget) => void;
  const lookup = vi.fn((_page: number, id: string): Promise<ReferenceTarget | null> => id === 'a' ? new Promise<ReferenceTarget>(resolve => { finish = resolve; }) : Promise.resolve(ref));
  const { a, b, web } = mount(lookup);
  fireEvent.pointerOver(web);
  expect(lookup).not.toHaveBeenCalled();
  fireEvent.pointerOver(a);
  act(() => b.focus());
  const tip = await screen.findByRole('tooltip');
  expect(tip.textContent).toContain(ref.reference.rawText);
  await act(async () => finish(eq));
  expect(tip.dataset.kind).toBe('reference');
  fireEvent.keyDown(b, { key: 'Escape' });
  lookup.mockResolvedValueOnce(null);
  await act(async () => { fireEvent.pointerOver(a); });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('shows a figure caption with its actual destination page; a PDF-only preview cancels rendering when dismissed', async () => {
  const renderPage = vi.fn().mockReturnValue({ promise: Promise.resolve(), cancel: vi.fn() });
  const getPage = vi.fn().mockResolvedValue({ getViewport: ({ scale }: { scale: number }) => ({ width: 900 * scale, height: 1200 * scale }), render: renderPage });
  const figure: ReferenceTarget = {
    kind: 'figure', figure: { id: 'f', htmlId: null, number: '1', sectionId: null, kind: 'figure', caption: 'Measured errors by scan', pdfPage: 9 }, destination: dest,
  };
  const { a, b } = mount(vi.fn().mockResolvedValueOnce(figure).mockResolvedValueOnce({ kind: 'pdf', type: 'figure', destination: dest }), getPage);
  fireEvent.pointerOver(a);
  expect((await screen.findByRole('tooltip')).textContent).toContain('Measured errors by scan');
  await waitFor(() => expect(screen.getByTestId('rd-link-preview-page').dataset.state).toBe('ready'));
  expect(getPage).toHaveBeenCalledWith(9);
  expect(renderPage.mock.lastCall![0].canvas.height).toBeLessThanOrEqual(360);
  expect(renderPage.mock.lastCall![0].canvas.width).toBeLessThanOrEqual(480);
  const cancel = vi.fn();
  renderPage.mockReturnValueOnce({ promise: new Promise<void>(() => {}), cancel });
  act(() => b.focus());
  await waitFor(() => expect(screen.getByRole('tooltip').dataset.kind).toBe('pdf'));
  expect(screen.getByRole('tooltip').textContent).toContain('PDF 목적지');
  expect(screen.getByRole('tooltip').textContent).not.toContain('Measured errors by scan');
  await waitFor(() => expect(renderPage).toHaveBeenCalledTimes(2));
  fireEvent.keyDown(b, { key: 'Escape' });
  expect(cancel).toHaveBeenCalledOnce();
});

it('keeps figure metadata when its thumbnail fails and closes if a virtualized PDF page removes the source', async () => {
  const figure = { id: 'f', htmlId: null, number: '2', sectionId: null, kind: 'figure', caption: 'Registration residuals', pdfPage: null };
  const { a } = mount(vi.fn().mockResolvedValue({ kind: 'figure', figure, destination: dest }), vi.fn().mockRejectedValue(new Error('unavailable')));
  fireEvent.pointerOver(a);
  await waitFor(() => expect(screen.getByTestId('rd-link-preview-page').dataset.state).toBe('failed'));
  expect(screen.getByRole('tooltip').textContent).toContain(figure.caption);
  act(() => a.closest('.page')!.remove());
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
});

it('renders the exact FitR box when the link supplies one, without rendering the entire page into the canvas', async () => {
  const paint = vi.fn().mockReturnValue({ promise: Promise.resolve(), cancel: vi.fn() });
  const getPage = vi.fn().mockResolvedValue({ getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }), render: paint });
  const rect = { page: 9, x: 0.25, y: 0.2, w: 0.4, h: 0.2 };
  const { a } = mount(vi.fn().mockResolvedValue({ kind: 'pdf', type: 'figure', destination: { ...dest, rect } }), getPage);
  act(() => a.focus());
  await waitFor(() => expect(screen.getByTestId('rd-link-preview-page').dataset.state).toBe('ready'));
  expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/9쪽 지정 영역/);
  expect(paint.mock.lastCall![0]).toMatchObject({ canvas: { width: 480, height: 320 }, transform: [1, 0, 0, 1, -300, -320] });
});
