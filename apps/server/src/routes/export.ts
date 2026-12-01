// Owner A. Portable Markdown for the notes and highlights of one live paper.
import { asc, eq } from 'drizzle-orm';
import { findExactHits, MAX_ANSWER_WORK, quoteEqualsN1, WorkBudget } from '@study-paper/shared/anchor/matchQuote';
import { eqNumberKey } from '@study-paper/shared/contracts/domain';
import { citations, highlights, notes, papers, sections } from '../db/schema';
import { notFound, routeParams, type AppDeps, type RouteModule } from '../deps';
import { toPaperSummary } from './papers';

type Highlight = typeof highlights.$inferSelect;
type LinkedCitation = Pick<typeof citations.$inferSelect, 'kind' | 'quote' | 'eqNumber' | 'status' | 'page' | 'startOffset' | 'endOffset' | 'ownerType'> & {
  highlightId: string; indexedNumber: string | null; indexedPage: number | null;
};

// Treat imported metadata and quoted paper text as literal text, even when they contain Markdown or HTML.
function literal(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_\[\]#~|])/g, '\\$1')
    .replace(/^(\s*)([-+=])(?=\s|$)/, '$1\\$2').replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2')
    // GFM autolinks even bare URLs inside quotations. Keep the displayed text without an active link.
    .replace(/:\/\//g, '&#58;//').replace(/\b(www)\./gi, '$1&#46;');
}
const inline = (text: string) => literal(text.replace(/\s+/g, ' ').trim());
const quoted = (text: string) => text.split(/\r\n|[\r\n]/).map(line => '> ' + literal(line)).join('\n');

function personalNote(text: string): string {
  // Preserve ordinary lists, emphasis and paragraphs. Show authored links, images or HTML as Markdown
  // source so that an exported file cannot activate a machine-local link or load resources on open.
  if (/\]\s*[(:\[]|\[\[|<[a-z/!?]|(?:file:|https?:\/\/|www\.)/i.test(text)) {
    let fenceLength = 3;
    for (const match of text.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, match[0].length + 1);
    const fence = '`'.repeat(fenceLength);
    return [fence + 'markdown', text, fence].join('\n');
  }
  return text.split(/\r\n|[\r\n]/).map(line => '> ' + line).join('\n');
}

function groupBy<T>(rows: T[], key: (row: T) => string | null): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

// An ordinal is local to its owner. Only traverse explicit highlight links; same-section or matching
// text is not an ownership relation. Exclude failed, partial and pending-replacement messages.
function linkedCitations(deps: AppDeps, paperId: string): LinkedCitation[] {
  return deps.sqlite.prepare<[string, string, string], LinkedCitation>(`
    WITH owners AS (
      SELECT 'message' AS type, m.id, t.highlightId, m.createdAt FROM threads t
        JOIN messages m ON m.threadId = t.id
        WHERE t.paperId = ? AND t.highlightId IS NOT NULL AND m.role = 'assistant'
          AND m.status = 'complete' AND m.pendingReplace = 0
      UNION ALL
      SELECT 'review_card', id, highlightId, createdAt FROM review_cards
        WHERE paperId = ? AND highlightId IS NOT NULL
    )
    SELECT o.highlightId, c.ownerType, c.kind, c.quote, c.eqNumber, c.status, c.page,
      c.startOffset, c.endOffset, e.number AS indexedNumber, e.pdfPage AS indexedPage
    FROM owners o JOIN citations c ON c.ownerType = o.type AND c.ownerId = o.id
      LEFT JOIN equations e ON e.id = c.equationId AND e.paperId = ?
    ORDER BY o.createdAt, o.type, o.id, c.ordinal`).all(paperId, paperId, paperId);
}

const VERIFIED = '검증된 인용';
const AMBIGUOUS = '모호 · 동일 원문 후보가 여러 곳';
const UNCHECKED = '미확인';

function highlightStatus(h: Highlight, text: string | undefined, budget: WorkBudget): string {
  if (!text || !h.quoteExact || budget.exhausted) return UNCHECKED;
  const selector = { exact: h.quoteExact, prefix: h.quotePrefix ?? '', suffix: h.quoteSuffix ?? '' };
  const hits = findExactHits([{ page: h.page, text }], selector, { budget });
  if (h.startOffset !== null || h.endOffset !== null) {
    // Legacy rows can have saved offsets even when the match was fuzzy. Require an exact hit at this span.
    return hits.some(hit => hit.start === h.startOffset && hit.end === h.endOffset) ? VERIFIED : UNCHECKED;
  }
  if (hits.length === 1) return VERIFIED;
  if (hits.length > 1) return hits.filter(hit => hit.contextOk).length === 1 ? VERIFIED : AMBIGUOUS;
  return UNCHECKED;
}

function citationLines(c: LinkedCitation, upload: boolean, pageText: (page: number) => string | undefined): string[] {
  const owner = c.ownerType === 'message' ? '대화' : '복습 카드';
  if (c.kind === 'equation') {
    let status = UNCHECKED;
    let page = '';
    if (!upload && c.status === 'ambiguous') status = '모호';
    if (!upload && (c.status === 'resolved' || c.status === 'no_anchor') && c.indexedNumber && c.eqNumber &&
        eqNumberKey(c.indexedNumber) === eqNumberKey(c.eqNumber)) {
      status = '식 번호 확인';
      page = c.indexedPage === null ? ' · 쪽 위치 없음' : ' · ' + c.indexedPage + '쪽';
    }
    return [owner + ' · 식 ' + inline(c.eqNumber ?? '번호 없음') + ' · ' + status + page];
  }

  let status = UNCHECKED;
  if (!upload && c.status === 'ambiguous') status = AMBIGUOUS;
  if (!upload && c.status === 'verbatim' && c.quote && c.page !== null && c.startOffset !== null && c.endOffset !== null) {
    const text = pageText(c.page);
    if (text !== undefined && c.startOffset >= 0 && c.endOffset > c.startOffset && c.endOffset <= text.length &&
        quoteEqualsN1(c.quote, text.slice(c.startOffset, c.endOffset))) status = VERIFIED;
  }
  const page = c.page === null ? '' : ' · ' + c.page + '쪽';
  return [owner + ' · ' + status + page, quoted(c.quote ?? '')];
}

function exportPaper(deps: AppDeps, id: string): string {
  const paper = deps.db.select().from(papers).where(eq(papers.id, id)).get();
  if (!paper || paper.deletingAt !== null) throw notFound('paper');
  const unverifiedSource = paper.source !== 'arxiv';
  const { authors } = toPaperSummary(paper);
  const blocks = ['# ' + inline(paper.title)];
  const metadata = ['- 저자: ' + (authors.length ? authors.map(inline).join(', ') : '정보 없음')];
  if (paper.year !== null) metadata.push('- 발행 연도: ' + paper.year);
  const sources = { arxiv: 'arXiv', upload: '업로드 PDF · 원문 인용 미확인', ris: 'RIS 서지 정보 · 본문 없음' };
  metadata.push('- 출처: ' + sources[paper.source]);
  if (paper.arxivId) metadata.push('- arXiv: ' + inline(paper.arxivId) + (paper.arxivVersion === null ? '' : 'v' + paper.arxivVersion));
  if (paper.doi) metadata.push('- DOI: ' + inline(paper.doi));
  if (paper.pageCount !== null) metadata.push('- 분량: ' + paper.pageCount + '쪽');
  blocks.push(metadata.join('\n'));

  const marks = deps.db.select().from(highlights).where(eq(highlights.paperId, id))
    .orderBy(asc(highlights.page), asc(highlights.startOffset), asc(highlights.createdAt), asc(highlights.id)).all();
  const noteRows = deps.db.select().from(notes).where(eq(notes.paperId, id)).orderBy(asc(notes.createdAt), asc(notes.id)).all();
  if (!marks.length && !noteRows.length) return [...blocks, '저장된 노트와 하이라이트가 없습니다.'].join('\n\n') + '\n';

  const sectionRows = deps.db.select({ id: sections.id, title: sections.title, number: sections.number, page: sections.pdfPage })
    .from(sections).where(eq(sections.paperId, id)).all();
  const bySection = new Map(sectionRows.map(section => [section.id, section]));
  const location = (page: number | null, sectionId: string | null) => {
    const section = sectionId ? bySection.get(sectionId) : undefined;
    const parts: string[] = [];
    if (page !== null) parts.push(page + '쪽');
    else if (section?.page != null) parts.push('절 시작 ' + section.page + '쪽');
    if (section) parts.push(inline([section.number, section.title].filter(Boolean).join(' ')));
    return parts.length ? ' · ' + parts.join(' · ') : '';
  };
  const markIds = new Set(marks.map(h => h.id));
  const notesByMark = groupBy(noteRows, n => n.highlightId && markIds.has(n.highlightId) ? n.highlightId : null);
  const citesByMark = groupBy(linkedCitations(deps, id), c => c.highlightId);
  const readPage = deps.sqlite.prepare<[string, number], {text: string}>('SELECT text FROM page_texts WHERE paperId = ? AND page = ?');
  const pages = new Map<number, string | undefined>();
  const pageText = (page: number) => {
    if (!pages.has(page)) pages.set(page, readPage.get(id, page)?.text);
    return pages.get(page);
  };
  const budget = new WorkBudget(MAX_ANSWER_WORK);
  for (const [index, h] of marks.entries()) {
    const kind = h.kind === 'area' ? '영역 하이라이트' : '하이라이트';
    blocks.push('## ' + kind + ' ' + (index + 1) + location(h.page, h.sectionId));
    if (h.kind === 'text' && h.quoteExact) {
      const status = unverifiedSource ? UNCHECKED : highlightStatus(h, pageText(h.page), budget);
      blocks.push('선택한 원문 · ' + status, quoted(h.quoteExact));
    }
    if (h.comment) blocks.push('**개인 메모**', personalNote(h.comment));
    for (const n of notesByMark.get(h.id) ?? []) {
      blocks.push('**개인 노트**' + location(h.page, n.sectionId ?? h.sectionId), personalNote(n.bodyMd));
    }
    const cites = citesByMark.get(h.id);
    if (cites) {
      blocks.push('### 연결된 인용');
      for (const c of cites) blocks.push(...citationLines(c, unverifiedSource, pageText));
    }
  }
  for (const n of notesByMark.get(null) ?? []) {
    blocks.push('## 개인 노트' + location(null, n.sectionId), personalNote(n.bodyMd));
  }
  return blocks.join('\n\n') + '\n';
}

export const exportRoutes: RouteModule = (deps) => ({
  'papers.exportMd': (c) => {
    const { id } = routeParams(c, 'papers.exportMd');
    const markdown = deps.sqlite.transaction(() => exportPaper(deps, id))();
    return c.body(markdown, 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': 'attachment; filename="paper-notes.md"',
    });
  },
});
