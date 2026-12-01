import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@study-paper/shared/contracts/api';
import { ApiError, api } from '../api/client';
import { qk } from '../api/queryKeys';

const maxMiB = LIMITS.uploadBytes / (1024 * 1024);
type FileStatus = 'queued' | 'uploading' | 'saved' | 'duplicate' | 'failed' | 'cancelled' | 'unconfirmed';
type Outcome = { status: FileStatus; text: string };
type UploadRow = Outcome & { name: string };
type Batch = { rows: UploadRow[]; active?: AbortController };

const checkStorage = '저장 여부를 확인하지 못했습니다. 같은 파일을 다시 올리면 중복으로 저장되지 않습니다.';

function initialRow(file: File): UploadRow {
  const name = file.name;
  if (!/\.pdf$/i.test(name)) return { name, status: 'failed', text: '확장자가 .pdf인 파일을 선택하세요.' };
  if (!file.size) return { name, status: 'failed', text: '파일이 비어 있습니다. 다른 PDF를 선택하세요.' };
  if (file.size > LIMITS.uploadBytes) return { name, status: 'failed', text: `${maxMiB} MiB 이하의 PDF를 선택하세요.` };
  return { name, status: 'queued', text: '대기 중' };
}

function uploadError(error: unknown, cancelled: boolean): Outcome {
  if (error instanceof ApiError) {
    if (error.status === 413) return { status: 'failed', text: `이 파일은 PDF 처리 한도를 넘었습니다. 최대 ${maxMiB} MiB, ${LIMITS.maxPdfPages}쪽까지 올릴 수 있습니다.` };
    if (error.status === 400 && error.details === 'invalid_pdf_signature') return { status: 'failed', text: 'PDF 파일 헤더(%PDF-)를 찾을 수 없습니다.' };
    if (error.status === 400 || error.status === 415) return { status: 'failed', text: '이 PDF를 열 수 없습니다. 파일 형식과 암호 설정을 확인하세요.' };
    if (error.status === 409) return { status: 'failed', text: '지금은 이 PDF를 처리할 수 없습니다. 잠시 뒤 다시 올려 주세요.' };
    if (error.status === 401) return { status: 'failed', text: '페이지를 새로고침한 뒤 파일을 다시 선택하세요.' };
  }
  return { status: 'unconfirmed', text: (cancelled ? '전송을 취소했습니다. ' : '') + checkStorage };
}

export function PdfUpload() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<Batch | null>(null);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const busy = rows.some(r => r.status === 'uploading' || r.status === 'queued');

  // Leaving the Library drops unsent files and stops the active transfer. A request whose reply
  // was lost can already be committed; the server deduplicates a later retry by content hash.
  useEffect(() => () => {
    const batch = current.current;
    current.current = null;
    batch?.active?.abort();
  }, []);

  function update(batch: Batch, index: number, outcome: Outcome) {
    batch.rows[index] = { name: batch.rows[index]!.name, ...outcome };
    if (current.current === batch) setRows([...batch.rows]);
  }

  function cancel(index: number) {
    const batch = current.current;
    if (!batch) return;
    const status = batch.rows[index]!.status;
    if (status === 'uploading') batch.active?.abort();
    if (status === 'queued') update(batch, index, { status: 'cancelled', text: '취소했습니다. 파일을 전송하지 않았습니다.' });
  }

  async function select(selection: FileList | null) {
    if (current.current || !selection?.length) return;
    // Copy the FileList before the picker is reset or the drop event returns.
    const files = Array.from(selection);
    const batch: Batch = { rows: files.map(initialRow) };
    current.current = batch;
    setRows([...batch.rows]);
    for (const [index, file] of files.entries()) {
      if (current.current !== batch) return;
      if (batch.rows[index]!.status !== 'queued') continue;
      const controller = new AbortController();
      batch.active = controller;
      update(batch, index, { status: 'uploading', text: 'PDF를 읽고 목차를 확인하고 있습니다…' });
      let outcome: Outcome;
      try {
        const result = await api.call('papers.upload', { rawBody: file, filename: file.name, signal: controller.signal });
        outcome = result.existing
          ? { status: 'duplicate', text: '이미 Library에 있는 PDF입니다.' }
          : { status: 'saved', text: 'PDF를 저장했습니다. 아래 목록에서 제목을 눌러 열어 보세요.' };
      } catch (error) {
        outcome = uploadError(error, controller.signal.aborted);
      }
      if (outcome.status !== 'failed') void qc.invalidateQueries({ queryKey: qk.papers });
      update(batch, index, outcome);
    }
    if (current.current === batch) current.current = null;
  }

  return (
    <div className="min-w-0 md:max-w-96">
      <input ref={input} type="file" accept=".pdf,application/pdf" multiple hidden data-testid="rd-upload-file"
        onChange={(e) => { void select(e.currentTarget.files); e.currentTarget.value = ''; }} />
      <div data-testid="rd-upload-drop" aria-busy={busy}
        className={`flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-sl-control border border-dashed px-2.5 py-1 ${dragOver ? 'border-sl-accent bg-sl-accent-soft' : 'border-sl-edge bg-sl-surface'}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = current.current ? 'none' : 'copy';
          setDragOver(!current.current);
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragOver(false);
        }}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); void select(e.dataTransfer.files); }}>
        <button type="button" data-testid="rd-upload-button" className="rounded-sl-chip px-1 py-1 text-sl-ui font-semibold text-sl-accent hover:bg-sl-accent-soft disabled:text-sl-meta"
          disabled={busy} onClick={() => input.current?.click()}>PDF 올리기</button>
        <span className="text-sl-label text-sl-muted">여러 파일 선택 또는 놓기 · 파일당 {maxMiB} MiB 이하</span>
      </div>
      {busy && <p className="mt-1 text-sl-label text-sl-muted">서재를 벗어나면 남은 전송이 취소됩니다.</p>}
      {rows.length > 0 && <ul data-testid="rd-upload-status" aria-label="PDF 반입 결과" className="mt-1.5 max-h-56 space-y-1 overflow-y-auto text-sl-label text-sl-body">
        {rows.map((row, index) => <li key={index} data-testid="rd-upload-result" data-state={row.status} className="break-words">
          <strong>{row.name}</strong>{' '}
          <span role={row.status === 'failed' || row.status === 'unconfirmed' ? 'alert' : 'status'}>{row.text}</span>{' '}
          {(row.status === 'queued' || row.status === 'uploading') && <button type="button" className="rounded-sl-chip px-1 text-sl-accent hover:underline"
            aria-label={`${row.name} 취소`} onClick={() => cancel(index)}>취소</button>}
        </li>)}
      </ul>}
    </div>
  );
}
