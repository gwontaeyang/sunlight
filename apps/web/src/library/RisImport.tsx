import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { parseRis, RIS_MAX_BYTES, type RisRecord } from '@study-paper/shared/ris';
import { parseBibtex } from '@study-paper/shared/bibtex';
import { ApiError, api } from '../api/client';
import { qk } from '../api/queryKeys';

type Status = 'queued' | 'saving' | 'saved' | 'duplicate' | 'failed' | 'unconfirmed' | 'cancelled';
type Row = { line: number; title: string; status: Status; detail?: string };
const labels: Record<Status, string> = {
  queued: '대기 중', saving: '저장 중', saved: '서지정보 저장', duplicate: '이미 서재에 있음',
  failed: '실패', unconfirmed: '저장 여부 미확인', cancelled: '전송 전 취소',
};
const pageSize = 25;
const button = 'rounded-sl-control border border-sl-edge px-2.5 py-1 text-sl-ui text-sl-accent hover:bg-sl-subtle disabled:text-sl-meta';

function resultError(error: unknown, record: RisRecord): Pick<Row, 'status' | 'detail'> {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    if (error.status === 409 && typeof error.details === 'object' && error.details && 'reason' in error.details
        && error.details.reason === 'ris_duplicate_candidate') {
      const ids = [record.doi && 'DOI ' + record.doi, record.arxivId && 'arXiv ' + record.arxivId +
        (record.arxivVersion ? 'v' + record.arxivVersion : '')].filter(Boolean).join(' · ');
      return { status: 'failed', detail: `같은 제목의 항목이 있어 저장을 보류했습니다. 원본 파일과 서재의 식별자를 확인하세요 (${ids}).` };
    }
    if (error.details === 'ris_deleting') return { status: 'failed', detail: '서재에서 삭제 중인 항목입니다. 잠시 뒤 다시 시도하세요.' };
    if (error.status === 409) return { status: 'failed', detail: '기존 서지정보와 제목 또는 식별자가 충돌합니다. 서지 항목을 확인하세요.' };
    return { status: 'failed', detail: '서버가 이 항목을 받지 않았습니다. 항목과 연결 상태를 확인하세요.' };
  }
  return { status: 'unconfirmed', detail: '저장 응답을 받지 못했습니다. 같은 파일을 다시 선택해 확인하세요.' };
}

export function RisImport() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [page, setPage] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);

  async function importFile(file: File | undefined) {
    if (!file || current.current) return;
    setRows([]);
    setPage(0);
    setNotice(null);
    if (!/\.(ris|bib|bibtex)$/i.test(file.name) || !file.size || file.size > RIS_MAX_BYTES) {
      setNotice({ error: true, text: `내용이 있는 .ris 또는 .bib 파일을 선택하세요. 최대 ${RIS_MAX_BYTES / (1024 * 1024)} MiB입니다.` });
      return;
    }

    const batch = new AbortController();
    current.current = batch;
    setBusy(true);
    let contactedServer = false;
    try {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error('서지 파일을 읽지 못했습니다. UTF-8로 저장한 파일을 선택하세요.');
      }
      if (batch.signal.aborted) {
        if (current.current === batch) setNotice({ text: '파일 읽기를 취소했습니다. 서지정보를 보내지 않았습니다.' });
        return;
      }
      const entries = (/\.(bib|bibtex)$/i.test(file.name) ? parseBibtex : parseRis)(text);
      if (!entries.length) throw new Error('가져올 서지 항목이 없습니다.');
      const results: Row[] = entries.map(entry => ({
        line: entry.line, title: entry.title || '제목 없음',
        status: entry.record ? 'queued' : 'failed', detail: entry.error,
      }));
      const publish = () => { if (current.current === batch) setRows(results.slice()); };
      publish();
      for (const [index, entry] of entries.entries()) {
        if (batch.signal.aborted) break;
        if (!entry.record) continue;
        const row = results[index]!;
        results[index] = { ...row, status: 'saving' };
        publish();
        try {
          contactedServer = true;
          const result = await api.call('papers.importRis', { body: entry.record, signal: batch.signal });
          results[index] = { ...row, status: result.existing ? 'duplicate' : 'saved' };
        } catch (error) {
          results[index] = { ...row, ...resultError(error, entry.record) };
        }
        publish();
      }
      if (batch.signal.aborted) {
        for (const [index, row] of results.entries()) {
          if (row.status === 'queued') results[index] = { ...row, status: 'cancelled' };
        }
        publish();
      }
    } catch (error) {
      if (current.current === batch) setNotice({ error: true, text: error instanceof Error ? error.message : '서지 파일을 읽지 못했습니다.' });
    } finally {
      if (contactedServer) void qc.invalidateQueries({ queryKey: qk.papers });
      if (current.current === batch) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  const counts = new Map<Status, number>();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  const done = rows.length - (counts.get('queued') ?? 0) - (counts.get('saving') ?? 0);
  return <section aria-label="서지정보 반입" className="mb-2 min-w-0 text-sl-ui text-sl-body">
    <input ref={input} type="file" accept=".ris,.bib,.bibtex" hidden data-testid="lib-ris-file"
      onChange={event => { void importFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" data-testid="lib-ris-import" className={button} disabled={busy}
        onClick={() => input.current?.click()}>서지 가져오기</button>
      <span className="text-sl-label text-sl-muted">서지정보만 저장합니다. 첨부파일과 링크는 열지 않습니다.</span>
      {busy && <button type="button" data-testid="lib-ris-cancel" className={button} onClick={() => current.current?.abort()}>반입 취소</button>}
    </div>
    {notice && <p role={notice.error ? 'alert' : 'status'} className="mt-1 text-sl-body">{notice.text}</p>}
    {busy && !rows.length && <p role="status">서지 파일을 읽고 있습니다…</p>}
    {rows.length > 0 && <>
      <p role="status" className="mt-2 text-sl-label text-sl-muted">
        {busy ? `서지 반입 중 · ${done}/${rows.length}건 처리` : `서지 반입 결과 · ${Array.from(counts, ([status, count]) => `${labels[status]} ${count}건`).join(' · ')}`}
      </p>
      <ol aria-label="항목별 서지 반입 결과" start={page * pageSize + 1} className="max-h-48 list-decimal overflow-auto pl-6 text-sl-label">
        {rows.slice(page * pageSize, (page + 1) * pageSize).map(row => <li key={row.line} data-testid="lib-ris-row" data-state={row.status} className="break-words">
          <strong>{row.title}</strong> · {labels[row.status]} <span className="text-sl-muted">({row.line}행)</span> {row.detail}
        </li>)}
      </ol>
      {rows.length > pageSize && <div className="mt-1 flex items-center gap-2 text-sl-label">
        <button type="button" className={button} disabled={page === 0} onClick={() => setPage(page - 1)}>이전 항목</button>
        <span>{page + 1} / {Math.ceil(rows.length / pageSize)}</span>
        <button type="button" className={button} disabled={(page + 1) * pageSize >= rows.length} onClick={() => setPage(page + 1)}>다음 항목</button>
      </div>}
    </>}
  </section>;
}
