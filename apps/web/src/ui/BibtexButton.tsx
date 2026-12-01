import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { assignBibtexKeys, serializeBibtex } from '@study-paper/shared/bibtex';
import type { PaperSummaryDto } from '@study-paper/shared/contracts/api';
import { api } from '../api/client';
import { qk } from '../api/queryKeys';
import { downloadBlob } from './download';

const button = 'rounded-sl-control border border-sl-edge px-3 py-1.5 text-sl-body hover:bg-sl-subtle focus-visible:outline-sl-accent disabled:opacity-50';

function BibtexEditor({ paper, citeKey }: { paper: PaperSummaryDto; citeKey: string }) {
  // Snapshot on open. A background refresh must not replace an edit or change the draft's filename.
  const [draft, setDraft] = useState(() => ({
    filename: `Sunlight-${citeKey}.bib`,
    text: serializeBibtex({ ...paper, doi: paper.doi ?? null }, citeKey),
  }));
  const textarea = useRef<HTMLTextAreaElement>(null);
  const revision = useRef(0);
  const [status, setStatus] = useState('');

  async function copy() {
    const attempt = ++revision.current;
    try {
      await navigator.clipboard.writeText(draft.text);
      if (textarea.current && attempt === revision.current) setStatus('BibTeX를 복사했습니다.');
    } catch {
      if (!textarea.current || attempt !== revision.current) return;
      textarea.current.focus();
      textarea.current.select();
      setStatus('내용을 선택했습니다. 직접 복사하거나 .bib 파일로 저장하세요.');
    }
  }
  function save() {
    revision.current++;
    try {
      downloadBlob(new Blob([draft.text], { type: 'application/x-bibtex;charset=utf-8' }), draft.filename);
      setStatus('.bib 파일 다운로드를 시작했습니다.');
    } catch {
      setStatus('파일을 저장하지 못했습니다. 내용을 복사해 주세요.');
    }
  }
  return (
    <>
      <p className="mb-3 text-sl-label text-sl-muted">필요한 서지정보를 고친 뒤 복사하거나 저장하세요. 수정은 내보낼 내용에만 적용됩니다.</p>
      <label className="block text-sl-ui font-semibold">BibTeX 내용
        <textarea ref={textarea} data-testid="bibtex-preview" rows={9} spellCheck={false} value={draft.text}
          className="mt-1 block w-full resize-y rounded-sl-control border border-sl-edge bg-sl-surface p-2 font-mono text-sm font-normal text-sl-ink focus-visible:outline-sl-accent"
          onChange={event => {
            revision.current++;
            setDraft({ ...draft, text: event.target.value });
            setStatus('');
          }} />
      </label>
      <div className="mt-3 flex gap-2">
        <button type="button" className={button} disabled={!draft.text.trim()} data-testid="bibtex-copy" onClick={() => void copy()}>복사</button>
        <button type="button" className={button} disabled={!draft.text.trim()} data-testid="bibtex-save" onClick={save}>.bib 저장</button>
      </div>
      <p role="status" aria-live="polite" className="mt-1 text-sl-label text-sl-muted">{status}</p>
    </>
  );
}

// On a direct reader visit the Library may never have been opened. Ask the same local list
// for collision resolution; inventing a key from just the open paper could select the wrong suffix.
function ReaderBibtexEditor({ paper }: { paper: PaperSummaryDto }) {
  const [citeKey, setCiteKey] = useState<string>();
  const list = useQuery({
    queryKey: qk.papers, queryFn: ({ signal }) => api.call('papers.list', { signal }), enabled: !citeKey,
  });
  useEffect(() => {
    if (!citeKey && list.isSuccess && !list.isFetching) setCiteKey(assignBibtexKeys(list.data.papers).get(paper.id));
  }, [citeKey, list.data, list.isSuccess, list.isFetching, paper.id]);
  if (citeKey) return <BibtexEditor paper={paper} citeKey={citeKey} />;
  if (list.isFetching) return <p role="status" className="text-sl-body">서재의 인용 키를 확인하고 있습니다.</p>;
  return (
    <div role="alert" className="text-sl-body">
      <p>서재에서 이 논문의 인용 키를 확인할 수 없습니다.</p>
      <button type="button" className={button} onClick={() => void list.refetch()}>다시 시도</button>
    </div>
  );
}

function BibtexDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  function dismiss() {
    dialog.current?.close();
    close();
  }
  return (
    <dialog ref={dialog} aria-labelledby={titleId} data-reader-chrome data-testid="bibtex-dialog"
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => { event.preventDefault(); dismiss(); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(36rem,92vw)] overflow-y-auto rounded-sl-card border border-sl-line bg-sl-raised p-4 text-left text-sl-ink shadow-sl-card backdrop:bg-black/30">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-base font-semibold">BibTeX 내보내기</h2>
        <button type="button" className={button} onClick={dismiss}>닫기</button>
      </div>
      {title && <p className="mb-2 break-words text-sl-ui text-sl-body">{title}</p>}
      {children}
    </dialog>
  );
}

export function BibtexButton({ paper, citeKey }: { paper: PaperSummaryDto; citeKey?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" data-testid="bibtex-open" aria-haspopup="dialog" aria-expanded={open}
      className="shrink-0 rounded-sl-control border border-sl-edge px-2 py-0.5 text-sl-label text-sl-body hover:bg-sl-subtle focus-visible:outline-sl-accent"
      onClick={() => setOpen(true)}>BibTeX</button>
    {open && <BibtexDialog title={paper.title} close={() => setOpen(false)}>
      {citeKey ? <BibtexEditor paper={paper} citeKey={citeKey} /> : <ReaderBibtexEditor paper={paper} />}
    </BibtexDialog>}
  </>;
}
