import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { ApiBody, ApiResponse, PaperSummaryDto } from '@study-paper/shared/contracts/api';
import { api } from '../api/client';
import { qk } from '../api/queryKeys';

export type ReadingListPatch = Pick<ApiBody<'papers.patch'>, 'status' | 'tags'>;
type Edit = { id: string; title: string; patch: ReadingListPatch };
const mutationKey = ['reading-list-edit'] as const;

export function useReadingList() {
  const qc = useQueryClient();
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  // Overlay pending edits on the latest list. A poll can still update ingest state, and a
  // failed write rolls back just its own row even if a filter unmounted it in the meantime.
  const pending = useMutationState({
    filters: { mutationKey, exact: true, status: 'pending' },
    select: mutation => mutation.state.variables as Edit,
  });
  const pendingById = useMemo(() => new Map(pending.map(edit => [edit.id, edit.patch])), [pending]);
  const edit = useMutation({
    mutationKey,
    mutationFn: ({ id, patch }: Edit) => api.call('papers.patch', { params: { id }, body: patch }),
    onSuccess: (saved, { id, patch }) => {
      const fields: ReadingListPatch = {};
      if (patch.status !== undefined) fields.status = saved.status;
      if (patch.tags !== undefined) fields.tags = saved.tags;
      qc.setQueryData<ApiResponse<'papers.list'>>(qk.papers, list => list && ({
        papers: list.papers.map(paper => paper.id === id ? { ...paper, ...fields } : paper),
      }));
      qc.setQueryData<ApiResponse<'papers.get'>>(qk.paper(id), detail => detail && ({ ...detail, ...fields }));
    },
    onError: (_cause, { id, title }) => setError({ id, message: `‘${title}’의 변경 사항을 저장하지 못했습니다. 다시 시도해 주세요.` }),
    onSettled: (_data, _error, { id }) => {
      // Reconcile on ambiguous network failures too; do not wait for a refetch to roll back the UI.
      void qc.invalidateQueries({ queryKey: qk.papers, exact: true });
      void qc.invalidateQueries({ queryKey: qk.paper(id), exact: true });
    },
  });

  async function save(paper: PaperSummaryDto, patch: ReadingListPatch): Promise<boolean> {
    // Tags are replaced as a list. Serialize edits to one paper, including clicks before React paints.
    if (qc.isMutating({ mutationKey, exact: true, predicate: mutation => (mutation.state.variables as Edit).id === paper.id })) return false;
    setError(previous => previous?.id === paper.id ? null : previous);
    try {
      await edit.mutateAsync({ id: paper.id, title: paper.title, patch });
      return true;
    } catch {
      return false; // onError displays the failure even if the filter has hidden the edited row.
    }
  }
  return { pendingById, save, error: error?.message };
}
