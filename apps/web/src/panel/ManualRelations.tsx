import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'wouter';
import { RELATION_NOTE_MAX, type ManualRelationDto } from '@study-paper/shared/contracts/api';
import { qk } from '../api/queryKeys';
import { usePanelApi } from './panelApi';

type Stance = ManualRelationDto['stance'];
const labels: Record<Stance, string> = { supports: '지지', disputes: '반박', related: '관련' };
const input = 'w-full rounded-sl-control border border-sl-edge bg-sl-surface px-2 py-1 text-sl-ink';
const action = 'rounded-sl-control border border-sl-edge px-2 py-1 text-sl-ink hover:bg-sl-subtle';

function Evidence({ paper, page, side }: { paper: ManualRelationDto['source']; page: number | null; side: 'from' | 'to' }) {
  if (page === null) return null;
  return <Link href={`/paper/${encodeURIComponent(paper.id)}?evidencePage=${page}`} state={{ relationEvidence: true }}
    className="text-sl-accent underline" data-testid={`pn-relation-${side}-evidence`}>{paper.title} · {page}쪽</Link>;
}

export function ManualRelations({ paperId }: { paperId: string }) {
  const [open, setOpen] = useState(false);
  const region = useId();
  return <section aria-label="내 논문 관계 메모" className="mb-2 shrink-0 border-b border-sl-line pb-2 text-sl-ui text-sl-body">
    <button type="button" className={action} aria-expanded={open} aria-controls={region} data-testid="pn-relations-toggle"
      onClick={() => setOpen(v => !v)}>내 논문 관계 메모</button>
    <div id={region} hidden={!open}>{open && <RelationList paperId={paperId} />}</div>
  </section>;
}

function RelationList({ paperId }: { paperId: string }) {
  const api = usePanelApi();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: qk.relations(paperId), queryFn: ({ signal }) => api.call('relations.list', { params: { id: paperId }, signal }) });
  const library = useQuery({ queryKey: qk.papers, queryFn: ({ signal }) => api.call('papers.list', { signal }) });
  const [editing, setEditing] = useState<ManualRelationDto | null>(null);
  const [targetId, setTargetId] = useState('');
  const [stance, setStance] = useState<Stance>('related');
  const [note, setNote] = useState('');
  const [sourcePage, setSourcePage] = useState('');
  const [targetPage, setTargetPage] = useState('');
  const [notice, setNotice] = useState('');
  const choices = library.data?.papers ?? [];
  const sourceId = editing?.source.id ?? paperId;
  const source = choices.find(p => p.id === sourceId);
  const target = choices.find(p => p.id === targetId);

  function load(row: ManualRelationDto | null) {
    setEditing(row);
    setTargetId(row?.target.id ?? '');
    setStance(row?.stance ?? 'related');
    setNote(row?.note ?? '');
    setSourcePage(row?.sourcePage?.toString() ?? '');
    setTargetPage(row?.targetPage?.toString() ?? '');
  }

  const refresh = (from: string, to: string) => Promise.all([from, to].map(id => qc.invalidateQueries({ queryKey: qk.relations(id) })));
  const save = useMutation({
    mutationFn: () => {
      const body = { stance, note, sourcePage: sourcePage ? Number(sourcePage) : null, targetPage: targetPage ? Number(targetPage) : null };
      return editing
        ? api.call('relations.update', { params: { id: editing.id }, body })
        : api.call('relations.create', { params: { id: paperId }, body: { ...body, targetPaperId: targetId } });
    },
    onSuccess: async row => {
      load(null);
      setNotice('메모를 저장했습니다.');
      await refresh(row.source.id, row.target.id);
    },
    onError: () => setNotice('메모를 저장하지 못했습니다. 논문과 쪽 번호를 확인한 뒤 다시 시도하세요.'),
  });
  const remove = useMutation({
    mutationFn: (row: ManualRelationDto) => api.call('relations.delete', { params: { id: row.id } }),
    onSuccess: async (_, row) => {
      if (editing?.id === row.id) load(null);
      setNotice('메모를 삭제했습니다.');
      await refresh(row.source.id, row.target.id);
    },
    onError: () => setNotice('메모를 삭제하지 못했습니다. 다시 시도하세요.'),
  });
  const busy = save.isPending || remove.isPending;
  return <div className="mt-2 space-y-3">
    <p className="text-sl-label text-sl-muted">두 논문의 관계를 읽고 직접 기록합니다. 저자의 인용은 참고문헌 목록에서 확인하세요.</p>
    {library.isError && <p role="alert">서재 목록을 불러오지 못했습니다. <button className={action} onClick={() => void library.refetch()}>다시 시도</button></p>}
    {library.data && (choices.length < 2 ? <p>메모를 쓰려면 서재에 논문 두 편이 필요합니다.</p>
      : <form aria-label="관계 메모 편집" onSubmit={e => { e.preventDefault(); if (!busy && target && note.trim()) save.mutate(); }}>
        <fieldset disabled={busy} className="space-y-2">
          <legend className="font-semibold text-sl-ink">{editing ? '메모 수정' : '새 메모'}</legend>
          <p>기준 논문 · {source?.title}</p>
          <label className="block">대상 논문
            <select className={input} data-testid="pn-relation-target" value={targetId} required disabled={!!editing}
              onChange={e => { setTargetId(e.target.value); setTargetPage(''); }}>
              <option value="">서재에서 선택</option>
              {choices.filter(p => p.id !== sourceId).map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <label className="block">기준 논문에서 대상 논문을 보는 입장
            <select className={input} data-testid="pn-relation-stance" value={stance} onChange={e => setStance(e.target.value as Stance)}>
              {Object.entries(labels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </label>
          <label className="block">내 해석
            <textarea className={input} data-testid="pn-relation-note" required maxLength={RELATION_NOTE_MAX} value={note} onChange={e => setNote(e.target.value)} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label>기준 쪽 (선택)<input type="number" step="1" min="1" max={source?.pageCount ?? undefined} disabled={!source?.state.readable || !source.pageCount}
              className={input} data-testid="pn-relation-from-page" value={sourcePage} onChange={e => setSourcePage(e.target.value)} /></label>
            <label>대상 쪽 (선택)<input type="number" step="1" min="1" max={target?.pageCount ?? undefined} disabled={!target?.state.readable || !target.pageCount}
              className={input} data-testid="pn-relation-to-page" value={targetPage} onChange={e => setTargetPage(e.target.value)} /></label>
          </div>
          <button type="submit" className={action} data-testid="pn-relation-save" disabled={!target || !note.trim()}>메모 저장</button>
          {editing && <button type="button" className={action} onClick={() => load(null)}>수정 취소</button>}
        </fieldset>
      </form>)}
    <p role="status">{notice}</p>
    {list.isError && <p role="alert">메모를 불러오지 못했습니다. <button className={action} onClick={() => void list.refetch()}>다시 시도</button></p>}
    {list.isPending && <p role="status">메모를 불러오는 중…</p>}
    {list.data?.relations.length === 0 && <p>이 논문에 연결한 메모가 없습니다.</p>}
    <ul>{list.data?.relations.map(row => <li key={row.id} className="space-y-1 border-t border-sl-line py-2 [overflow-wrap:anywhere]" data-testid="pn-relation-row">
      <p className="text-sl-label text-sl-muted">내 해석 · 직접 작성</p>
      <p className="font-semibold text-sl-ink">{row.source.title} → {row.target.title} · {labels[row.stance]}</p>
      <p className="whitespace-pre-wrap">{row.note}</p>
      <div className="flex flex-wrap gap-2">
        <Evidence paper={row.source} page={row.sourcePage} side="from" /><Evidence paper={row.target} page={row.targetPage} side="to" />
      </div>
      <button type="button" className={action} disabled={busy} data-testid="pn-relation-edit" onClick={() => { load(row); setNotice(''); }}>수정</button>
      <button type="button" className={action} disabled={busy} data-testid="pn-relation-delete" onClick={() => remove.mutate(row)}>삭제</button>
    </li>)}</ul>
  </div>;
}
