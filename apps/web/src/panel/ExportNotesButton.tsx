import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { PaperDetailDto } from '@study-paper/shared/contracts/api';
import { qk } from '../api/queryKeys';
import { usePanelApi } from './panelApi';

function filenamePart(value: string): string {
  // Keep titles portable, including Korean; leave room for the prefix and extension even with 4-byte characters.
  const words = value.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu, ' ').trim().replace(/ +/g, ' ');
  return Array.from(words).slice(0, 54).join('').trimEnd();
}

export function ExportNotesButton({ paperId }: { paperId: string }) {
  const client = usePanelApi();
  const qc = useQueryClient();
  const download = useMutation({
    mutationFn: async () => {
      const res = await client.request('papers.exportMd', { params: { id: paperId } }, 'text/markdown');
      if (res.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'text/markdown') {
        throw new Error('Expected a Markdown document');
      }
      const title = qc.getQueryData<PaperDetailDto>(qk.paper(paperId))?.title;
      const anchor = document.createElement('a');
      anchor.download = `Sunlight-${filenamePart(title ?? '') || filenamePart(paperId)}-노트.md`;
      const url = URL.createObjectURL(await res.blob());
      try {
        anchor.href = url;
        document.body.append(anchor);
        anchor.click();
      } finally {
        anchor.remove();
        // Give the browser time to resolve the download before releasing its bytes.
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    },
  });
  return (
    <>
      <button type="button" data-testid="pn-notes-export" disabled={download.isPending} aria-busy={download.isPending}
        aria-label="저장한 노트와 하이라이트를 Markdown으로 내보내기" title="저장한 노트와 하이라이트를 Markdown(.md) 파일로 내려받습니다"
        className="rounded-sl-control border border-sl-edge px-2 text-sl-ink hover:bg-sl-subtle disabled:text-sl-muted"
        onClick={() => download.mutate()}>
        {download.isPending ? '내보내는 중…' : '내보내기'}
      </button>
      {download.isError && <span role="alert" className="basis-full text-sl-muted">Markdown 파일을 내려받지 못했습니다. 다시 시도해 주세요.</span>}
    </>
  );
}
