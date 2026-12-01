import { useId, useState, type FormEvent } from 'react';
import type { PaperSummaryDto } from '@study-paper/shared/contracts/api';
import { PaperStatus } from '@study-paper/shared/contracts/domain';
import { Icon } from '../ui/icons';
import type { ReadingListPatch } from './useReadingList';

const statusLabel: Record<PaperStatus, string> = { inbox: '읽을 예정', reading: '읽는 중', done: '읽음' };
const control = 'rounded-sl-control border border-sl-edge bg-sl-surface px-2 py-1 text-sl-ui text-sl-body focus-visible:outline-sl-accent';

function ReadingStatusOptions() {
  return PaperStatus.options.map(status => <option key={status} value={status}>{statusLabel[status]}</option>);
}

export function ReadingListFilters({ status, selectedTags, tags, onStatus, onTags, onReset }: {
  status: PaperStatus | 'all';
  selectedTags: string[];
  tags: string[];
  onStatus: (value: PaperStatus | 'all') => void;
  onTags: (value: string[]) => void;
  onReset: () => void;
}) {
  return (
    <div role="group" aria-label="서재 필터" data-testid="lib-reading-filters" className="my-3 flex flex-wrap items-start gap-x-4 gap-y-2 text-sl-ui text-sl-body">
      <label className="inline-flex items-center gap-2">읽기 상태
        <select data-testid="lib-filter-status" value={status} className={control}
          onChange={event => onStatus(event.target.value as PaperStatus | 'all')}>
          <option value="all">전체</option>
          <ReadingStatusOptions />
        </select>
      </label>
      <details className="min-w-0 max-w-full">
        <summary data-testid="lib-filter-tags-toggle" className={`${control} cursor-pointer hover:bg-sl-subtle`}>
          주제 태그 · {selectedTags.length ? `${selectedTags.length}개 선택` : '전체'}
        </summary>
        <fieldset className="mt-2 max-h-48 max-w-sm overflow-y-auto rounded-sl-control border border-sl-line p-2">
          <legend className="px-1 text-sl-label text-sl-muted">선택한 태그 중 하나 이상 포함</legend>
          {tags.length === 0 && <p className="text-sl-label text-sl-muted">등록된 태그가 없습니다.</p>}
          {tags.map(tag => (
            <label key={tag} className="flex cursor-pointer items-start gap-2 py-1 [overflow-wrap:anywhere]">
              <input type="checkbox" data-testid="lib-filter-tag" value={tag} checked={selectedTags.includes(tag)}
                className="mt-1 shrink-0 accent-sl-accent" onChange={event => onTags(
                  event.target.checked ? [...selectedTags, tag] : selectedTags.filter(value => value !== tag)
                )} />
              {tag}
            </label>
          ))}
        </fieldset>
      </details>
      <button type="button" data-testid="lib-filter-reset" onClick={onReset} disabled={status === 'all' && !selectedTags.length}
        className="rounded-sl-control px-2 py-1 text-sl-accent hover:underline disabled:text-sl-meta disabled:no-underline">
        필터 초기화
      </button>
    </div>
  );
}

// Match the existing papers.patch request limits. Tags are unique after trimming, with case preserved.
const MAX_TAGS = 50;
const TAG_LENGTH = 100;

export function PaperReadingControls({ paper, pending, onPatch }: {
  paper: PaperSummaryDto;
  pending: boolean;
  onPatch: (patch: ReadingListPatch) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState('');
  const tagHint = useId();
  const tag = draft.trim();
  const duplicate = paper.tags.includes(tag);
  const atLimit = paper.tags.length >= MAX_TAGS;
  const canAdd = !!tag && !duplicate && !atLimit && tag.length <= TAG_LENGTH && !pending;

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!canAdd) return;
    if (await onPatch({ tags: [...paper.tags, tag] })) setDraft(current => current === draft ? '' : current);
  }

  return (
    <div role="group" aria-label={`${paper.title}의 읽기 상태와 태그`} className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sl-label text-sl-muted">
      <label className="inline-flex items-center gap-1.5">
        읽기 상태
        <span className="relative inline-flex min-h-7 items-center gap-1 rounded-sl-chip border border-sl-edge bg-sl-subtle px-2 text-sl-body focus-within:outline-2 focus-within:outline-sl-accent">
          <span data-testid="paper-reading-status" aria-hidden="true">{statusLabel[paper.status]}</span>
          <span aria-hidden="true">▾</span>
          <select aria-label="읽기 상태 변경" data-testid="paper-reading-select" value={paper.status} disabled={pending}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-wait"
            onChange={event => void onPatch({ status: event.target.value as PaperStatus })}>
            <ReadingStatusOptions />
          </select>
        </span>
      </label>
      <div role="group" aria-label="주제 태그" className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span>주제 태그</span>
        {paper.tags.map(value => (
          <span key={value} data-testid="paper-tag" className="inline-flex max-w-full items-center rounded-sl-chip bg-sl-subtle pl-2 text-sl-body">
            <span className="[overflow-wrap:anywhere]">{value}</span>
            <button type="button" data-testid="paper-tag-remove" aria-label={`${value} 태그 삭제`} disabled={pending}
              className="grid size-7 shrink-0 place-items-center rounded-sl-chip hover:bg-sl-hover focus-visible:outline-sl-accent"
              onClick={() => void onPatch({ tags: paper.tags.filter(current => current !== value) })}>
              <Icon name="close" size={13} />
            </button>
          </span>
        ))}
        <form onSubmit={add} className="inline-flex max-w-full items-center gap-1.5">
          <input aria-label="새 주제 태그" data-testid="paper-tag-input" value={draft} placeholder="새 태그" maxLength={TAG_LENGTH}
            aria-describedby={!pending && (duplicate || atLimit) ? tagHint : undefined} disabled={pending || atLimit}
            onChange={event => setDraft(event.target.value)} className={`${control} w-28 min-w-0`} />
          <button type="submit" data-testid="paper-tag-add" disabled={!canAdd}
            className="rounded-sl-control px-2 py-1 text-sl-accent hover:bg-sl-subtle disabled:text-sl-meta">
            추가
          </button>
        </form>
        {!pending && (duplicate || atLimit) && <span id={tagHint} role="status" className="text-sl-label text-sl-muted">
          {atLimit ? '태그는 논문당 50개까지 추가할 수 있습니다.' : '이미 추가한 태그입니다.'}
        </span>}
      </div>
    </div>
  );
}
