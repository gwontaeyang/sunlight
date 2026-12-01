import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'wouter';
import type { ReferenceComparisonEntry, ReferenceComparisonResponse } from '@study-paper/shared/contracts/api';
import { ApiError } from '../api/client';
import { qk } from '../api/queryKeys';
import { useReaderStore } from '../state/readerStore';
import { usePanelApi } from './panelApi';

type Comparison = ReferenceComparisonResponse;
type Entry = ReferenceComparisonEntry;
const action = 'rounded-sl-control px-1 py-0.5 text-sl-accent underline underline-offset-2 hover:bg-sl-subtle focus-visible:outline-2';
const subheading = 'font-semibold text-sl-ink';
const reasons = {
  missing_id: '유효한 DOI 또는 arXiv ID 없음',
  version_mismatch: 'arXiv 버전이 다름',
  version_unknown: 'arXiv 버전 대조 불가',
  conflicting_ids: '식별자 간 불일치',
} satisfies Record<Comparison['unresolved'][number]['reason'], string>;

function entryName(entry: Entry) {
  return entry.title?.trim() || entry.rawText.trim() || entry.doi || entry.arxivId || '제목 없음';
}

function EntryJump({ paper, entry, other }: { paper: Comparison['current']; entry: Entry; other?: boolean }) {
  const focus = useReaderStore(s => s.focusPanel);
  const printed = entry.label?.trim() || String(entry.ordinal);
  const label = (other ? 'B' : 'A') + '의 참고문헌 ' + (printed.startsWith('[') ? printed : '[' + printed + ']');
  return other
    ? <Link href={`/paper/${encodeURIComponent(paper.id)}?reference=${encodeURIComponent(entry.id)}`}
        className={action} data-testid="pn-ref-compare-other">{label}</Link>
    : <button type="button" className={action} data-testid="pn-ref-compare-current"
        onClick={() => focus({ tab: 'references', referenceId: entry.id })}>{label}</button>;
}

function ComparisonResult({ result }: { result: Comparison }) {
  const { current, other, direct, common, unresolved } = result;
  return (
    <div className="space-y-3 break-words [overflow-wrap:anywhere]" data-testid="pn-ref-compare-result">
      <p role="status" className="sr-only">비교 완료 · 직접 인용 {direct.length}곳, 공통 참고문헌 {common.length}편, 미확인 {unresolved.length}곳</p>
      <p className="text-sl-label text-sl-muted">A · {current.title}<br />B · {other.title}</p>
      {[current, other].filter(p => p.referenceCount === 0).map(p =>
        <p key={p.id} className="text-sl-muted">{p.title}{p.source === 'upload' ? ' (업로드 PDF)' : ''} · 색인에 저장된 참고문헌이 없습니다.</p>)}
      <section aria-label="A가 B를 인용" data-testid="pn-ref-compare-direct">
        <h4 className={subheading}>A가 B를 인용</h4>
        {!other.hasIdentifier ? <p>B의 식별자가 없어 직접 인용 여부를 확인할 수 없습니다.</p>
          : !direct.length && <p>저장된 식별자로 확인한 직접 인용이 없습니다.</p>}
        <ul>{direct.map(entry => <li key={entry.id} className="border-b border-sl-line py-1">
          {entryName(entry)} <EntryJump paper={current} entry={entry} />
          {entry.matchedBy === 'arxiv-work' && <span className="text-sl-label text-sl-muted"> · 인용 판본 미확인</span>}
        </li>)}</ul>
        {direct.length > 0 && <Link href={`/paper/${encodeURIComponent(other.id)}`} className={action}
          data-testid="pn-ref-compare-cited-paper">인용된 논문 B 열기</Link>}
      </section>
      <section aria-label="공통 참고문헌" data-testid="pn-ref-compare-common">
        <h4 className={subheading}>공통 참고문헌 · {common.length}편</h4>
        {!common.length && <p>저장된 식별자로 확인한 공통 참고문헌이 없습니다.</p>}
        <ul>{common.map(group => <li key={group.current[0]!.id} className="space-y-1 border-b border-sl-line py-1">
          <p>{entryName(group.current[0]!)}</p>
          <p className="text-sl-label text-sl-muted">{group.matchedBy === 'doi' ? 'DOI 일치'
            : group.matchedBy === 'arxiv-version' ? 'arXiv ID와 버전 일치' : 'arXiv ID 일치 · 양쪽 버전 미표기'}</p>
          <div className="flex flex-wrap gap-1 text-sl-label">
            {group.current.map(entry => <EntryJump key={entry.id} paper={current} entry={entry} />)}
            {group.other.map(entry => <EntryJump key={entry.id} paper={other} entry={entry} other />)}
            {group.inLibraryPaperId && <Link href={`/paper/${encodeURIComponent(group.inLibraryPaperId)}`}
              className={action} data-testid="pn-ref-compare-library">
              {group.libraryVersionUnconfirmed ? '서재 판본 열기 · 인용 판본 미확인' : '서재에서 논문 열기'}
            </Link>}
          </div>
        </li>)}</ul>
      </section>
      <section aria-label="식별 불가 또는 미확인" data-testid="pn-ref-compare-unknown">
        <h4 className={subheading}>식별 불가 · 미확인</h4>
        {!unresolved.length && <p>미확인 항목이 없습니다.</p>}
        <ul>{unresolved.map(({ side, reference, reason }) => <li key={side + reference.id} className="border-b border-sl-line py-1">
          <p>{entryName(reference)}</p>
          <span className="text-sl-label text-sl-muted">{reasons[reason]} · </span>
          <EntryJump paper={side === 'other' ? other : current} entry={reference} other={side === 'other'} />
        </li>)}</ul>
      </section>
    </div>
  );
}

export function ReferenceComparison({ paperId }: { paperId: string }) {
  const client = usePanelApi();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const contentId = useId();
  const library = useQuery({
    queryKey: qk.papers,
    queryFn: ({ signal }) => client.call('papers.list', { signal }),
    enabled: open,
  });
  const choices = library.data?.papers.filter(p => p.id !== paperId) ?? [];
  const otherId = choices.find(p => p.id === selected)?.id;
  const compare = useQuery({
    queryKey: [...qk.papers, 'referenceComparison', paperId, otherId],
    queryFn: ({ signal }) => client.call('references.compare', { params: { id: paperId, otherId: otherId! }, signal }),
    enabled: open && !!otherId,
  });
  return (
    <section aria-label="서재 논문 비교" className="mb-2 shrink-0 border-b border-sl-line pb-2 text-sl-ui text-sl-body">
      <button type="button" data-testid="pn-ref-compare-toggle" aria-expanded={open} aria-controls={contentId}
        className="rounded-sl-control border border-sl-edge px-2 py-1 font-semibold text-sl-ink hover:bg-sl-subtle"
        onClick={() => setOpen(v => !v)}>두 논문의 참고문헌 비교</button>
      <div id={contentId} hidden={!open} className="mt-2 space-y-2">
        <p className="text-sl-label text-sl-muted">서재에 저장한 DOI와 arXiv ID로 비교합니다.</p>
        {library.isError
          ? <p role="alert">서재 목록을 불러오지 못했습니다. <button type="button" className={action} onClick={() => void library.refetch()}>다시 시도</button></p>
          : !library.data ? <p role="status">서재 목록을 불러오는 중…</p>
          : !choices.length ? <p>비교하려면 서재에 다른 논문 한 편이 필요합니다.</p>
          : <label className="block">비교할 논문 (B)
              <select value={otherId ?? ''} onChange={e => setSelected(e.target.value)} data-testid="pn-ref-compare-paper"
                className="mt-1 block w-full rounded-sl-control border border-sl-edge bg-sl-surface px-2 py-1 text-sl-ink">
                <option value="">서재에서 선택</option>
                {choices.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </label>}
        {open && otherId && !library.isError && (compare.isError
          ? <p role="alert">{compare.error instanceof ApiError && compare.error.status === 404
              ? '선택한 논문이 서재에 없습니다.' : '참고문헌을 비교하지 못했습니다.'}{' '}
              <button type="button" className={action} onClick={() => { void library.refetch(); void compare.refetch(); }}>다시 시도</button></p>
          : compare.data ? <ComparisonResult result={compare.data} /> : <p role="status">저장된 참고문헌을 비교하는 중…</p>)}
      </div>
    </section>
  );
}
