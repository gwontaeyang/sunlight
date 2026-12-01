import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { useLocation } from 'wouter';
import { TEXT_SEARCH_QUERY_MAX, type PaperTextSearchHit } from '@study-paper/shared/contracts/api';
import { api, ApiError } from '../api/client';
import { qk } from '../api/queryKeys';
import { Icon } from '../ui/icons';
import { openTextSearchHit } from '../viewer/searchJump';

type SearchProps = {
  paperId?: string;
  onHit: (hit: PaperTextSearchHit) => void;
  inputRef?: Ref<HTMLInputElement>;
};

function useTextSearch(query: string, scope: { paperId?: string; excludePaperId?: string }) {
  // Use the same invalidation prefix as the paper list/detail when imports, updates or deletes finish.
  return useQuery({
    queryKey: [...(scope.paperId ? qk.paper(scope.paperId) : qk.papers), 'textSearch', query, scope],
    queryFn: ({ signal }) => api.call('papers.searchText', { body: { query, ...scope }, signal }),
    enabled: !!query,
    retry: false,
    gcTime: 0,
  });
}

export function TextSearch({ paperId, onHit, inputRef }: SearchProps) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const inputId = useId();
  const prefix = paperId ? 'rd' : 'lib';
  const label = paperId ? '본문 검색' : '서재 전체 본문 검색';
  const search = useTextSearch(query, paperId ? { paperId } : {});
  const others = useTextSearch(paperId ? query : '', paperId ? { excludePaperId: paperId } : {});
  function submit(event: FormEvent) {
    event.preventDefault();
    const value = draft.trim();
    if (!value) return;
    if (value !== query) setQuery(value);
    else {
      void search.refetch();
      if (paperId) void others.refetch();
    }
  }
  return (
    <div className="text-sl-reading text-sl-body">
      <form role="search" aria-label={label} onSubmit={submit}>
        <label htmlFor={inputId} className="mb-1 block text-sl-ui font-semibold text-sl-ink">{label}</label>
        <div className="flex gap-2">
          <input id={inputId} ref={inputRef} type="search" data-testid={`${prefix}-text-search-input`}
            value={draft} onChange={(event) => { setDraft(event.target.value); setQuery(''); }}
            maxLength={TEXT_SEARCH_QUERY_MAX} placeholder="본문에서 찾을 단어나 구절"
            className="h-9 min-w-0 flex-1 rounded-sl-control border border-sl-edge bg-sl-surface px-2.5 text-sl-ink" />
          <button type="submit" data-testid={`${prefix}-text-search-submit`} disabled={!draft.trim() || search.isFetching || others.isFetching}
            className="rounded-sl-control border border-sl-edge px-3 text-sl-ui font-semibold hover:bg-sl-subtle disabled:text-sl-meta">
            검색
          </button>
        </div>
      </form>
      {query && <SearchResults search={search} prefix={prefix} onHit={onHit} />}
      {query && paperId && <SearchResults search={others} prefix="rd-library" onHit={onHit} />}
    </div>
  );
}

function SearchResults({ search, prefix, onHit }: {
  search: ReturnType<typeof useTextSearch>;
  prefix: 'rd' | 'lib' | 'rd-library';
  onHit: SearchProps['onHit'];
}) {
  const result = !search.isError && !search.isFetching ? search.data : undefined;
  const heading = prefix === 'rd' ? '현재 논문' : prefix === 'rd-library' ? '서재의 다른 논문' : '서재 전체';
  return (
    <section aria-label={heading} className="mt-3">
      {prefix !== 'lib' && <h3 className="text-sl-ui font-semibold text-sl-ink">{heading}</h3>}
      <p role="status" aria-live="polite" className="text-sl-label text-sl-muted">
        {search.isFetching ? '본문을 검색하고 있습니다…' : result && (
          !result.hasText && prefix !== 'rd-library' ? '본문 텍스트가 없어 검색할 수 없습니다.' :
          !result.hits.length ? (prefix === 'rd-library' ? '다른 논문에서 일치하는 본문이 없습니다.' : '일치하는 본문이 없습니다.') :
          result.truncated ? `본문 일치 · 처음 ${result.hits.length}곳만 표시합니다. 더 구체적인 구절로 검색해 보세요.` :
          `본문 일치 ${result.hits.length}곳`
        )}
      </p>
      {search.isError && <p role="alert" className="mt-2 text-sl-ui text-sl-body">
        {search.error instanceof ApiError && search.error.status === 404 ? '논문을 찾을 수 없습니다.' : '본문을 검색하지 못했습니다. 다시 검색해 주세요.'}
      </p>}
      {!!result?.hits.length && (
        <ul aria-label="본문 검색 결과" className={`mt-2 overflow-y-auto overscroll-contain border-t border-sl-line ${prefix === 'lib' ? 'max-h-[min(45dvh,24rem)]' : 'max-h-[min(24dvh,12rem)]'}`}>
          {result.hits.map((hit, index) => (
            <li key={`${hit.paperId}:${hit.page}:${hit.start}`} className="border-b border-sl-line">
              <button type="button" data-testid={`${prefix}-text-search-hit`} title="PDF에서 이 위치 열기" onClick={() => onHit(hit)}
                className="block w-full rounded-sl-chip px-2 py-2 text-start hover:bg-sl-subtle focus-visible:-outline-offset-2">
                <span className="block text-sl-label text-sl-muted">
                  {prefix !== 'rd' && <strong className="break-words text-sl-ink">{hit.title} · </strong>}
                  {hit.page}쪽 · 일치 {index + 1}
                </span>
                <span className="block whitespace-normal [overflow-wrap:anywhere]">
                  {hit.before}<mark className="rounded-sm bg-sl-accent-soft font-bold text-sl-accent-strong underline">{hit.match}</mark>{hit.after}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ReaderTextSearch({ paperId, onReveal }: { paperId: string; onReveal: () => void }) {
  const [, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  function close() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }
  return (
    <div ref={wrapper} className="relative" onBlur={e => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }} onKeyDown={e => {
      if (open && e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    }}>
      <button type="button" ref={toggle} data-testid="rd-text-search-toggle" aria-label="본문 검색" title="본문 검색"
        aria-expanded={open} aria-controls={panelId} aria-haspopup="dialog" onClick={() => setOpen(!open)}
        className={`inline-grid size-8 place-items-center rounded-sl-control ${open ? 'bg-sl-subtle text-sl-ink' : 'text-sl-muted hover:bg-sl-subtle hover:text-sl-ink'}`}>
        <Icon name="search" size={18} />
      </button>
      <div role="dialog" aria-label="본문 검색" id={panelId} hidden={!open}
        className="absolute top-full left-1/2 z-50 mt-2 max-h-[80dvh] w-[min(24rem,85vw)] -translate-x-1/2 overflow-y-auto rounded-sl-control border border-sl-edge bg-sl-raised p-3 whitespace-normal shadow-sl-card">
        <TextSearch paperId={paperId} inputRef={input} onHit={hit => {
          close();
          onReveal();
          openTextSearchHit(hit, navigate, paperId === hit.paperId);
        }} />
      </div>
    </div>
  );
}
