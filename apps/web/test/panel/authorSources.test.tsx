import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { FigureDto } from '@study-paper/shared/contracts/api';
import { StructureContext } from '../../src/markdown/chips';
import { AiTab } from '../../src/panel/AiTab';
import { AuthorAbstract, FigureCaptionComparison } from '../../src/panel/AuthorSources';
import { OverviewPanel } from '../../src/panel/OverviewPanel';
import { PAPER, messageDto, renderWithApi, threadDto, threadsApi } from './panelHarness';
import { structureFixture } from './structureFixture';
import { testPngBytes } from './testPng';

afterEach(cleanup);

it('reads the saved author abstract in a collapsed disclosure without starting an AI run', async () => {
  const text = 'We measured drift on three sequences.';
  const { server } = renderWithApi(<OverviewPanel paperId={PAPER} uploaded={false} abstract={text} />, () => ({
    status: 200, json: { result: null, pending: null },
  }));
  await screen.findByRole('button', { name: '요약 만들기' });
  const details = screen.getByTestId<HTMLDetailsElement>('pn-author-abstract');
  expect(details.open).toBe(false);
  fireEvent.click(within(details).getByText('저자 초록'));
  expect(details.open).toBe(true);
  expect(within(details).getByRole('blockquote').textContent).toBe(text);
  expect(server.calls.map(c => c.method)).toEqual(['GET']);
});

it.each([undefined, null, '   '])('omits the disclosure for an absent abstract (%s)', text => {
  render(<AuthorAbstract text={text} />);
  expect(screen.queryByTestId('pn-author-abstract')).toBeNull();
});

const figure = (id: string, caption: string, kind = 'figure'): FigureDto => ({
  id, caption, kind, number: '1', sectionId: null, htmlId: null, pdfPage: 1,
});

it('only compares a figure chosen by ID beside its capture thread; page and printed number never select one', async () => {
  const figures = [figure('f1', 'Scan axes.'), figure('f2', 'Residual histogram.'), figure('t1', 'Table caption.', 'table'), figure('f3', ' ')];
  const captures = ['first', 'second', 'equation'].map(id => threadDto(id, {
    kind: id === 'equation' ? 'equation' : 'figure', imageFileId: id, title: id,
    anchor: { kind: 'area', rects: [{ page: 1, x: 0, y: 0, w: 1, h: 1 }] },
  }));
  const threads = threadsApi({ threads: captures, messages: { first: [messageDto('a', 'first', 'assistant', '그림에 관한 답변 [[G]]')] } });
  const { server } = renderWithApi(
    <StructureContext.Provider value={{ ...structureFixture(), figures }}><AiTab paperId={PAPER} /></StructureContext.Provider>,
    c => c.url.startsWith(`/api/papers/${PAPER}/captures/`) ? { status: 200, png: testPngBytes() } : threads(c),
  );
  const rows = await screen.findAllByTestId('thread-item');
  fireEvent.click(rows[0]!);
  await screen.findByTestId('message-assistant');
  const details = screen.getByTestId<HTMLDetailsElement>('pn-author-figure');
  expect(details.open).toBe(false);
  fireEvent.click(within(details).getByText('저자 그림 캡션과 비교'));
  const select = within(details).getByRole<HTMLSelectElement>('combobox', { name: /캡처와 비교할 그림/ });
  expect([...select.options].map(o => o.value)).toEqual(['', 'f1', 'f2']);
  expect(select.value).toBe('');
  expect(screen.queryByTestId('pn-author-caption')).toBeNull();
  fireEvent.change(select, { target: { value: 'f2' } });
  expect(screen.getByTestId('pn-author-caption').textContent).toBe('Residual histogram.');
  fireEvent.change(select, { target: { value: 'f1' } });
  expect(screen.getByTestId('pn-author-caption').textContent).toBe('Scan axes.');
  fireEvent.click(rows[1]!);
  await screen.findByText('[그림] second');
  expect(screen.getByTestId<HTMLDetailsElement>('pn-author-figure').open).toBe(false);
  expect(screen.queryByTestId('pn-author-caption')).toBeNull();
  fireEvent.click(rows[2]!);
  await screen.findByText('[수식] equation');
  expect(screen.queryByTestId('pn-author-figure')).toBeNull();
  expect(server.calls.every(c => c.method === 'GET')).toBe(true);
});

it('hides the comparison without an indexed caption and leaves even a sole figure unselected', () => {
  const { rerender } = render(<FigureCaptionComparison figures={[]} />);
  expect(screen.queryByTestId('pn-author-figure')).toBeNull();
  rerender(<FigureCaptionComparison figures={[figure('t1', 'Table.', 'table'), figure('f1', ' ')]} />);
  expect(screen.queryByTestId('pn-author-figure')).toBeNull();
  rerender(<FigureCaptionComparison figures={[figure('f2', 'Only caption.')]} />);
  fireEvent.click(screen.getByText('저자 그림 캡션과 비교'));
  expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('');
  expect(screen.queryByTestId('pn-author-caption')).toBeNull();
});
