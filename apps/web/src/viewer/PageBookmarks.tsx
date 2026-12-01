import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BOOKMARK_NAME_MAX } from '@study-paper/shared/contracts/api';
import { useId, useState } from 'react';
import { api } from '../api/client';
import { qk } from '../api/queryKeys';
import { useReaderStore } from '../state/readerStore';

export function PageBookmarks({ paperId, viewingPdf, reveal }: { paperId: string; viewingPdf: boolean; reveal?: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState('');
  const regionId = useId();
  const page = useReaderStore(s => s.currentPage);
  const navigator = useReaderStore(s => s.navigator);
  const qc = useQueryClient();
  const queryKey = qk.bookmarks(paperId);
  const list = useQuery({
    queryKey, enabled: expanded,
    queryFn: () => api.call('bookmarks.list', { params: { id: paperId } }),
  });
  const change = useMutation({
    mutationFn: async (action: { page: number; name?: string }) => {
      const params = { id: paperId, page: String(action.page) };
      if (action.name === undefined) await api.call('bookmarks.delete', { params });
      else await api.call('bookmarks.put', { params, body: { name: action.name } });
    },
    onSuccess: async (_, action) => {
      if (action.name !== undefined) setName('');
      await qc.invalidateQueries({ queryKey });
    },
  });
  const exists = list.data?.bookmarks.some(b => b.page === page);
  const canSave = viewingPdf && navigator && page !== null && list.isSuccess && !change.isPending && name.trim().length > 0;

  return (
    <section className="max-h-[45%] shrink-0 overflow-auto border-t border-sl-line px-3 py-2 text-sl-ui text-sl-ink" aria-label="내 페이지 북마크">
      <button type="button" data-testid="rd-bookmarks-toggle" aria-expanded={expanded} aria-controls={regionId}
        className="rounded font-semibold hover:text-sl-accent" onClick={() => setExpanded(!expanded)}>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> 내 페이지 북마크
      </button>
      <div id={regionId} hidden={!expanded}>
        <form className="my-2 flex flex-wrap items-end gap-1" onSubmit={e => {
          e.preventDefault();
          if (canSave && page !== null) change.mutate({ page, name: name.trim() });
        }}>
          <label className="min-w-0 flex-1 text-sl-label text-sl-muted">
            {viewingPdf && page !== null ? `현재 ${page}쪽 북마크 이름` : '북마크 이름'}
            <input className="block w-full rounded-sl-control border border-sl-edge bg-sl-surface px-1.5 py-1 text-sl-ui text-sl-ink"
              data-testid="rd-bookmark-name" maxLength={BOOKMARK_NAME_MAX} value={name} disabled={!viewingPdf || !navigator || change.isPending}
              onChange={e => setName(e.target.value)} />
          </label>
          <button type="submit" data-testid="rd-bookmark-save" className="rounded-sl-control border border-sl-edge px-2 py-1 text-sl-accent disabled:opacity-50" disabled={!canSave}>
            {exists ? '이름 변경' : '저장'}
          </button>
        </form>
        {list.isLoading && <p role="status">북마크를 읽는 중…</p>}
        {list.isError && <p role="alert">북마크를 불러오지 못했습니다. <button type="button" className="underline" onClick={() => void list.refetch()}>다시 시도</button></p>}
        {change.isError && <p role="alert">북마크 변경을 저장하지 못했습니다.</p>}
        {list.isSuccess && list.data.bookmarks.length === 0 && <p className="text-sl-label text-sl-muted">저장한 북마크가 없습니다.</p>}
        <ul>
          {list.data?.bookmarks.map(bookmark => (
            <li key={bookmark.page} className="flex items-baseline justify-between gap-1">
              <button type="button" data-testid="rd-bookmark-jump" data-page={bookmark.page} disabled={!navigator}
                className="min-w-0 rounded px-1 text-left text-sl-accent hover:underline [overflow-wrap:anywhere]"
                onClick={() => { reveal?.(); navigator?.jumpToPage(bookmark.page); }}>
                {bookmark.page}쪽 · {bookmark.name}
              </button>
              <button type="button" data-testid="rd-bookmark-delete" data-page={bookmark.page}
                aria-label={`${bookmark.page}쪽 ${bookmark.name} 북마크 삭제`} disabled={change.isPending}
                className="shrink-0 rounded px-1 text-sl-label text-sl-muted hover:underline" onClick={() => change.mutate({ page: bookmark.page })}>삭제</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
