import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'wouter';
import type { ApiResponse, GlossaryTermDto } from '@study-paper/shared/contracts/api';
import { normalizeTerm, type Citation, type GlossaryOrigin } from '@study-paper/shared/contracts/domain';
import { ApiError } from '../api/client';
import { qk } from '../api/queryKeys';
import { UNCHECKED_TEXT, UPLOAD_EQUATION_NOTICE } from '../markdown/chips';
import { useStoredPair } from '../markdown/renderStored';
import { SpMarkdown } from '../markdown/SpMarkdown';
import { usePanelApi } from './panelApi';

export const ORIGIN_TEXT: Record<GlossaryOrigin, string> = { llm: 'AI 제안', llm_edited: 'AI 제안 · 수정됨', manual: '직접 추가' };
type Match = ApiResponse<'glossary.otherPapers'>['matches'][number];
const linkStyle = 'rounded-sl-control text-sl-accent underline underline-offset-2 focus-visible:outline-2';

function sourceLabel(c: Citation, pdfOnly: boolean): string {
  if (pdfOnly && c.kind === 'equation') return '수식 번호 미확인';
  switch (c.status) {
    case 'verbatim': return '원문에서 찾음';
    case 'fuzzy': return '원문과 비슷한 문장';
    case 'ambiguous': return '위치가 여러 곳';
    case 'unchecked': return c.uncheckedReason ? UNCHECKED_TEXT[c.uncheckedReason].chip : '원문 대조 미확인';
    case 'resolved': return '수식 색인에 있음';
    case 'no_anchor': return '수식 색인에 있음 · PDF 위치 없음';
    case 'unindexed': return '수식 번호 미확인';
    case 'not_found': return c.kind === 'quote' ? '원문에서 찾지 못함' : '수식 색인에서 찾지 못함';
  }
}

function MatchCard({ match: { paperTitle, pdfOnly, term } }: { match: Match }) {
  const { parsed, paired } = useStoredPair(term.definitionKo ?? '', term.citations);
  const citations = paired ? [...paired.values()] : [];
  return (
    <li data-testid="pn-glossary-other-match" data-paper-id={term.paperId} data-term-id={term.id}
      className="min-w-0 space-y-1.5 rounded-sl-control border border-sl-line bg-sl-surface p-2.5 [overflow-wrap:anywhere]">
      <h4 className="font-semibold text-sl-ink">{paperTitle}</h4>
      <p className="text-sl-label text-sl-muted">{term.term} · {ORIGIN_TEXT[term.origin]}</p>
      {term.definitionKo ? (
        <SpMarkdown displayMd={parsed.displayMd} blocks={parsed.blocks} phase="final" readOnlyLinks
          citations={pdfOnly ? citations.filter(c => c.kind === 'quote') : citations} unpaired={paired === null} />
      ) : <p className="text-sl-muted">저장된 정의가 없습니다.</p>}
      {pdfOnly && <p className="text-sl-label text-sl-muted">{UPLOAD_EQUATION_NOTICE}.</p>}
      {paired && (citations.length ? (
        <ol aria-label="저장된 인용과 출처" className="space-y-1.5 border-l-2 border-sl-line pl-2">
          {citations.map(c => <li key={c.ordinal} data-testid="pn-glossary-other-source">
            <span className="text-sl-label text-sl-muted">
              {c.kind === 'quote' ? `인용 ${c.ordinal}` : `식 (${c.eqNumber})`} · {sourceLabel(c, pdfOnly)}
              {(c.kind === 'quote' || !pdfOnly) && c.position && ` · ${c.position.page}쪽`}
            </span>
            {c.kind === 'quote' && <blockquote className="text-sl-ui text-sl-body">{c.quote}</blockquote>}
          </li>)}
        </ol>
      ) : <p className="text-sl-label text-sl-muted">저장된 원문 인용이나 식 참조가 없습니다.</p>)}
      <Link data-testid="pn-glossary-other-link" className={linkStyle}
        aria-label={`${paperTitle}에서 ${term.term} 용어 열기`}
        href={`/paper/${encodeURIComponent(term.paperId)}?glossary=${encodeURIComponent(term.id)}`}>이 논문에서 용어 열기</Link>
    </li>
  );
}

function OtherDefinitions({ term }: { term: GlossaryTermDto }) {
  const client = usePanelApi();
  const result = useQuery({
    queryKey: [...qk.otherGlossaries, term.id, normalizeTerm(term.term)],
    queryFn: ({ signal }) => client.call('glossary.otherPapers', { params: { id: term.id }, signal }),
  });
  if (result.isError) return <p role="alert">{result.error instanceof ApiError && result.error.status === 404
    ? '현재 용어가 용어집에 없습니다.' : '다른 논문의 용어를 불러오지 못했습니다.'}{' '}
    <button type="button" className={linkStyle} onClick={() => void result.refetch()}>다시 시도</button></p>;
  if (!result.data) return <p role="status">다른 논문의 용어집을 찾는 중…</p>;
  if (!result.data.matches.length) return <p role="status">다른 논문의 용어집에 같은 표기로 저장된 항목이 없습니다.</p>;
  return <>
    <p role="status" className="mb-1.5 text-sl-label text-sl-muted">같은 표기로 저장한 논문 {result.data.matches.length}편 · 뜻은 논문마다 다를 수 있습니다.</p>
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-2">
      {result.data.matches.map(match => <MatchCard key={match.term.id} match={match} />)}
    </ul>
  </>;
}

export function CrossPaperGlossary({ term }: { term: GlossaryTermDto }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="my-1 text-sl-ui text-sl-body">
    <button type="button" data-testid="pn-glossary-other-toggle" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(value => !value)} className="rounded-sl-control border border-sl-edge px-2 py-1 text-sl-body hover:bg-sl-subtle focus-visible:outline-2">
      다른 논문에서는?
    </button>
    <section id={id} hidden={!open} data-testid="pn-glossary-other-results" aria-label={`${term.term}의 논문별 정의`} className="mt-1.5">
      {open && <OtherDefinitions term={term} />}
    </section>
  </div>;
}
