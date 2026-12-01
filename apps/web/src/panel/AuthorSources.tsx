import { useState } from 'react';
import type { FigureDto } from '@study-paper/shared/contracts/api';

const disclosure = 'mb-2 rounded-sl-control border border-sl-line bg-sl-surface px-2.5 py-1.5 text-sl-ui text-sl-body';
const summary = 'cursor-pointer font-semibold text-sl-ink';
const sourceText = 'mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words border-l-2 border-sl-edge pl-2 leading-relaxed';

export function AuthorAbstract({ text }: { text?: string | null }) {
  if (!text?.trim()) return null;
  return (
    <details data-testid="pn-author-abstract" className={disclosure}>
      <summary className={summary}>저자 초록</summary>
      <blockquote className={sourceText}>{text}</blockquote>
    </details>
  );
}

/** A capture stores a rectangle, not a figure ID. Only the reader chooses a caption to compare with it. */
export function FigureCaptionComparison({ figures }: { figures: FigureDto[] }) {
  const [id, setId] = useState('');
  const choices = figures.filter(figure => figure.kind === 'figure' && figure.caption.trim());
  if (choices.length === 0) return null;
  const selected = choices.find(figure => figure.id === id);
  return (
    <details data-testid="pn-author-figure" className={disclosure}>
      <summary className={summary}>저자 그림 캡션과 비교</summary>
      <label className="mt-2 block">
        캡처와 비교할 그림
        <select className="mt-1 block w-full min-w-0 rounded-sl-control border border-sl-edge bg-sl-surface p-1 text-sl-ink"
          value={selected?.id ?? ''} onChange={event => setId(event.target.value)}>
          <option value="">논문에서 그림 선택</option>
          {choices.map(figure => (
            <option key={figure.id} value={figure.id}>
              {figure.number ? `그림 ${figure.number}` : '번호 없는 그림'}{figure.pdfPage !== null ? ` · ${figure.pdfPage}쪽` : ''} · {figure.caption.length > 60 ? figure.caption.slice(0, 60) + '…' : figure.caption}
            </option>
          ))}
        </select>
      </label>
      {selected && <blockquote data-testid="pn-author-caption" className={sourceText}>{selected.caption}</blockquote>}
    </details>
  );
}
