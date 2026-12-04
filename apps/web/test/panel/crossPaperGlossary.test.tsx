import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ApiResponse, GlossaryTermDto } from '@study-paper/shared/contracts/api';
import { CrossPaperGlossary } from '../../src/panel/CrossPaperGlossary';
import { GlossaryTab } from '../../src/panel/GlossaryTab';
import { PAPER, renderWithApi } from './panelHarness';

const sample = (id: string, paperId: string, definitionKo: string | null): GlossaryTermDto =>
  ({ id, paperId, definitionKo, term: 'ESKF', origin: 'manual', createdAt: 1, citations: [] });
const current = sample('source', PAPER, '이 논문의 정의');
const endpoint = '/api/glossary/source/other-papers';
const toggle = () => fireEvent.click(screen.getByRole('button', { name: '다른 논문에서는?' }));
const quote = 'Measurements adjust the estimated state.';
const result: ApiResponse<'glossary.otherPapers'> = { matches: [
  { paperTitle: '추정 이론', pdfOnly: false, term: {
    ...sample('term-b', 'paper-b', `오차 상태를 추정한다. <q>${quote}</q> [[P]]\n\n이 논문의 <eq n="2"/>`), origin: 'llm_edited',
    citations: [
      { kind: 'quote', ordinal: 1, quote, status: 'verbatim', score: 1, position: { page: 3, start: 0, end: 10 } },
      { kind: 'equation', ordinal: 2, eqNumber: '2', status: 'resolved', score: 1, equationId: 'other-eq' },
    ],
  } },
  { paperTitle: '시스템 설계', pdfOnly: true, term: { ...sample('term-c', 'paper-c', '키를 선택하는 함수.'), term: 'eskf' } },
] };
afterEach(cleanup);

it('requests only on demand, separates different meanings, and links to exact glossary entries', async () => {
  const { server } = renderWithApi(<CrossPaperGlossary term={current} />, c => c.url === endpoint ? { status: 200, json: result } : undefined);
  expect(server.calls).toEqual([]);
  toggle();
  const [filter, key] = (await screen.findAllByTestId('pn-glossary-other-match')).map(row => within(row));
  expect(filter!.getByRole('heading', { name: '추정 이론' })).toBeTruthy();
  expect(filter!.getByText(/AI 제안 · 수정됨/)).toBeTruthy();
  expect(filter!.getByText(quote)).toBeTruthy();
  expect(filter!.getByText(/원문에서 찾음 · 3쪽/)).toBeTruthy();
  expect(filter!.getByText(/식 \(2\) · 수식 색인에 있음/)).toBeTruthy();
  expect(filter!.queryAllByRole('button')).toHaveLength(0);
  expect(filter!.getByRole('link').getAttribute('href')).toBe('/paper/paper-b?glossary=term-b');
  expect(key!.getByRole('heading', { name: '시스템 설계' })).toBeTruthy();
  expect(key!.getByText('키를 선택하는 함수.')).toBeTruthy();
  expect(key!.getByText(/저장된 원문 인용이나 식 참조가 없습니다/)).toBeTruthy();
  expect(key!.getByRole('link').getAttribute('href')).toBe('/paper/paper-c?glossary=term-c');
  expect(server.calls.map(c => [c.method, c.url])).toEqual([['GET', endpoint]]);
});

it.each([false, true])('withholds mismatched evidence, marks ambiguous and unchecked quotes (pdfOnly=%s), and respects the target source', async pdfOnly => {
  const ambiguous = { ...sample('ambiguous', 'paper-a', '<q>반복된 문장</q> <q>긴 문장</q>'), citations: [
    { kind: 'quote', ordinal: 1, quote: '반복된 문장', score: 0, status: 'ambiguous', candidates: 2 },
    { kind: 'quote', ordinal: 2, quote: '긴 문장', score: 0, status: 'unchecked', uncheckedReason: 'quote_too_long' },
  ] };
  const b = result.matches[0]!;
  const data = { matches: [{ ...b, term: { ...b.term, definitionKo: '다른 내용 <q>인용이 바뀜</q> [[P]]' } },
    { paperTitle: '다른 PDF', pdfOnly: true, term: { ...b.term, id: 'upload', paperId: 'paper-upload' } },
    { paperTitle: '나머지', pdfOnly, term: ambiguous }] };
  renderWithApi(<CrossPaperGlossary term={current} />, () => ({ status: 200, json: data }));
  toggle();
  const [mismatch, uploaded, unresolved] = (await screen.findAllByTestId('pn-glossary-other-match')).map(row => within(row));
  expect(mismatch!.getByTestId('pn-unpaired-note')).toBeTruthy();
  expect(mismatch!.queryByText(quote)).toBeNull();
  expect(uploaded!.getByText(quote)).toBeTruthy();
  expect(uploaded!.getByText(/원문에서 찾음 · 3쪽/)).toBeTruthy();
  expect(uploaded!.getByTestId('sp-badge').getAttribute('data-status')).toBe('p-grounded');
  expect(uploaded!.getByText(/식 \(2\) · 수식 번호 미확인/)).toBeTruthy();
  expect(uploaded!.queryByText(/수식 색인에 있음/)).toBeNull();
  expect(unresolved!.getByText(/위치가 여러 곳/)).toBeTruthy();
  expect(unresolved!.getByText(/인용이 너무 김/)).toBeTruthy();
});

it('distinguishes a deleted source term from a successful search without matches', async () => {
  let deleted = true;
  renderWithApi(<CrossPaperGlossary term={current} />, () => deleted
    ? { status: 404, json: { error: { code: 'not_found', message: 'deleted term' } } }
    : { status: 200, json: { matches: [] } });
  toggle();
  expect((await screen.findByRole('alert')).textContent).toContain('현재 용어가 용어집에 없습니다');
  deleted = false;
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect((await screen.findByRole('status')).textContent).toContain('같은 표기로 저장된 항목이 없습니다');
});

it('refreshes an open comparison after a saved glossary entry changes', async () => {
  let matches = result.matches;
  const { server } = renderWithApi(<GlossaryTab paperId={PAPER} />, c => {
    if (c.url === endpoint) return { status: 200, json: { matches } };
    if (c.method === 'POST') {
      matches = [];
      return { status: 200, json: sample('added', PAPER, null) };
    }
    if (c.url.endsWith('/glossary')) return { status: 200, json: { terms: [current] } };
  });
  fireEvent.click(await screen.findByTestId('pn-glossary-other-toggle'));
  await screen.findAllByTestId('pn-glossary-other-match');
  fireEvent.click(screen.getByTestId('pn-glossary-add'));
  fireEvent.change(screen.getByTestId('pn-glossary-add-term'), { target: { value: '새 용어' } });
  fireEvent.click(screen.getByTestId('pn-glossary-add-save'));
  await screen.findByText(/같은 표기로 저장된 항목이 없습니다/);
  await waitFor(() => expect(server.calls.filter(c => c.url === endpoint)).toHaveLength(2));
});
