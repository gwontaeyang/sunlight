import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PaperSummaryDto, ReferenceComparisonEntry, ReferenceComparisonResponse } from '@study-paper/shared/contracts/api';
import { ReferencesTab } from '../../src/panel/ReferencesTab';
import { useReaderStore } from '../../src/state/readerStore';
import { PAPER, renderWithApi, resetReader } from './panelHarness';
import type { JsonHandler, JsonReply } from './sseFake';
import { structureFixture } from './structureFixture';

const OTHER = 'paper-b', THIRD = 'paper-c';
const endpoint = (id: string) => `/api/papers/${PAPER}/references/compare/${id}`;
function paper(id: string, title: string): PaperSummaryDto {
  return { id, title, source: 'arxiv', arxivId: null, arxivVersion: null, authors: [], year: null, status: 'inbox',
    ingestStatus: 'done', state: { readable: true, contextReady: true, structureReady: true }, ai: { available: true, reason: null },
    pageCount: 2, collectionId: null, tags: [], createdAt: 1, updatedAt: 1, lastOpenedAt: null,
    structureSource: 'latexml', supplementVersion: 2, structureUpgradeAvailable: false };
}
const papers = [paper(PAPER, '논문 하나'), paper(OTHER, '논문 둘'), paper(THIRD, '공통 문헌')];
const entry = (id: string, ordinal: number, title: string): ReferenceComparisonEntry =>
  ({ id, ordinal, label: null, title, rawText: title, doi: null, arxivId: null });
const results: ReferenceComparisonResponse = {
  current: { id: PAPER, title: '논문 하나', source: 'arxiv', hasIdentifier: true, referenceCount: 4 },
  other: { id: OTHER, title: '논문 둘', source: 'arxiv', hasIdentifier: true, referenceCount: 2 },
  direct: [{ ...entry('R2', 2, '논문 둘'), matchedBy: 'arxiv-work' }],
  common: [{
    current: [entry('R1', 1, '공통 문헌'), entry('R4', 4, '같은 문헌의 다른 항목')],
    other: [entry('B9', 9, '공통 문헌')], matchedBy: 'arxiv-work', inLibraryPaperId: THIRD, libraryVersionUnconfirmed: true,
  }],
  unresolved: [{ side: 'current', reference: entry('R3', 3, '번호 없음'), reason: 'missing_id' },
    { side: 'other', reference: entry('B5', 5, '이전 판'), reason: 'version_mismatch' }],
};

beforeEach(() => {
  resetReader(true);
  useReaderStore.setState({ paperState: { readable: true, contextReady: true, structureReady: true }, panelFocus: null });
  window.history.replaceState(null, '', '/paper/' + PAPER);
});
afterEach(cleanup);

function show(handler: JsonHandler, options: { uploaded?: boolean; library?: PaperSummaryDto[]; focusId?: string; focusOrdinal?: number } = {}) {
  const { library = papers, ...props } = options;
  return renderWithApi(<ReferencesTab paperId={PAPER} {...props} />, call => {
    if (call.url === '/api/papers') return { status: 200, json: { papers: library } };
    if (call.url === `/api/papers/${PAPER}/structure`) return { status: 200, json: structureFixture() };
    return handler(call);
  });
}

async function open() {
  fireEvent.click(screen.getByTestId('pn-ref-compare-toggle'));
  return screen.findByRole('combobox', { name: '비교할 논문 (B)' });
}

it('compares on selection, omits the open paper, keeps all row links and the Library link', async () => {
  const { server } = show(() => ({ status: 200, json: results }));
  expect(server.calls.some(c => c.url === '/api/papers')).toBe(false);
  const select = await open();
  expect(within(select).queryByText('논문 하나')).toBeNull();
  expect(server.calls.some(c => c.url.includes('/compare/'))).toBe(false);
  fireEvent.change(select, { target: { value: OTHER } });
  const group = within(await screen.findByTestId('pn-ref-compare-common'));
  expect(group.getByText('arXiv ID 일치 · 양쪽 버전 미표기')).toBeTruthy();
  expect(group.getAllByTestId('pn-ref-compare-current')).toHaveLength(2);
  fireEvent.click(group.getByRole('button', { name: 'A의 참고문헌 [4]' }));
  expect(useReaderStore.getState().panelFocus).toEqual({ tab: 'references', referenceId: 'R4' });
  expect(group.getByRole('link', { name: 'B의 참고문헌 [9]' }).getAttribute('href')).toBe('/paper/paper-b?reference=B9');
  expect(group.getByRole('link', { name: '서재 판본 열기 · 인용 판본 미확인' }).getAttribute('href')).toBe('/paper/paper-c');
  const direct = within(screen.getByTestId('pn-ref-compare-direct'));
  expect(direct.getByTestId('pn-ref-compare-current').textContent).toContain('[2]');
  expect(direct.getByText(/인용 판본 미확인/)).toBeTruthy();
  expect(direct.getByRole('link', { name: '인용된 논문 B 열기' }).getAttribute('href')).toBe('/paper/paper-b');
  expect(screen.getByTestId('pn-ref-compare-unknown').textContent).toContain('arXiv 버전이 다름');
  expect(server.calls.filter(c => c.url.includes('/compare/')).map(c => c.url)).toEqual([endpoint(OTHER)]);
});

it('on an upload with no index or identifier, explains the local evidence limits and leaves the selector available', async () => {
  const current = { ...results.current, source: 'upload', referenceCount: 0, hasIdentifier: false };
  const other = { ...results.other, hasIdentifier: false };
  show(() => ({ status: 200, json: { current, other, common: [], direct: [], unresolved: [] } }), { uploaded: true });
  expect(screen.getByText(/이 PDF의 참고문헌은 자동으로 색인되지 않습니다/)).toBeTruthy();
  fireEvent.change(await open(), { target: { value: OTHER } });
  expect((await screen.findByTestId('pn-ref-compare-result')).textContent).toContain('(업로드 PDF) · 색인에 저장된 참고문헌이 없습니다');
  expect(screen.getByTestId('pn-ref-compare-direct').textContent).toContain('직접 인용 여부를 확인할 수 없습니다');
  expect(screen.getByTestId('pn-ref-compare-common').textContent).toContain('저장된 식별자로 확인한 공통 참고문헌이 없습니다');
  expect(screen.queryByTestId('pn-ref-compare-other')).toBeNull();
  expect(screen.queryByTestId('pn-ref-compare-cited-paper')).toBeNull();
});

it('requests no comparison when the current paper is alone', async () => {
  const { server } = show(() => undefined, { library: [papers[0]!] });
  fireEvent.click(screen.getByTestId('pn-ref-compare-toggle'));
  await screen.findByText('비교하려면 서재에 다른 논문 한 편이 필요합니다.');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(server.calls.some(c => c.url.includes('/compare/'))).toBe(false);
});

it('discards a late response for a previous selection and reports a deleted paper', async () => {
  let resolve!: (r: JsonReply) => void;
  show(c => c.url === endpoint(OTHER) ? new Promise(r => { resolve = r; }) :
    { status: 404, json: { error: { code: 'not_found', message: 'missing' } } });
  const select = await open();
  fireEvent.change(select, { target: { value: OTHER } });
  await waitFor(() => expect(resolve).toBeTypeOf('function'));
  fireEvent.change(select, { target: { value: THIRD } });
  expect((await screen.findByRole('alert')).textContent).toContain('선택한 논문이 서재에 없습니다.');
  await act(async () => resolve({ status: 200, json: results }));
  expect(screen.queryByTestId('pn-ref-compare-result')).toBeNull();
});

it('puts keyboard focus on the selected row by ID and does not redirect a missing ID to the old ordinal', async () => {
  const mounted = show(() => undefined, { focusId: 'R2' });
  await waitFor(() => expect(document.activeElement?.getAttribute('data-ordinal')).toBe('2'));
  mounted.unmount();
  show(() => undefined, { focusId: 'old-reference-id', focusOrdinal: 2 });
  await screen.findByText('현재 색인에서 선택한 참고문헌 항목을 찾을 수 없습니다.');
  expect(screen.getAllByTestId('pn-ref-item').every(row => !row.dataset.focused)).toBe(true);
});
