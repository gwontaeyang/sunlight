import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { citations, equations, files, highlights, messages, notes, pageTexts, papers, sections, threads } from '../../src/db/schema';
import { createReviewCard } from '../../src/routes/review';
import { startTestServer, type TestServer } from '../helpers/server';

describe('papers.exportMd', () => {
  let s: TestServer;
  beforeEach(async () => { s = await startTestServer({ env: 'test' }); });
  afterEach(async () => { await s.close(); });

  const stamp = { createdAt: 1, updatedAt: 1 };
  function paper(id = 'study', source: typeof papers.$inferSelect.source = 'arxiv') {
    s.deps.db.insert(papers).values({
      id, source, title: 'Example paper', authorsJson: '["Author A","Author B"]', year: 2024,
      ...(id === 'study' && source === 'arxiv' ? { arxivId: '2401.12345', arxivVersion: 2, doi: '10.1234/sample' } : {}),
      ...(source === 'upload' ? { readableAt: 1, pageCount: 2 } : {}),
      ingestStatus: 'done', ...stamp,
    }).run();
  }
  function highlight(input: Pick<typeof highlights.$inferInsert, 'id' | 'kind'> & Partial<typeof highlights.$inferInsert>) {
    s.deps.db.insert(highlights).values({ paperId: 'study', color: 1, page: 2, rectsJson: '[]', ...stamp, ...input }).run();
  }
  function note(input: Pick<typeof notes.$inferInsert, 'id' | 'bodyMd'> & Partial<typeof notes.$inferInsert>) {
    s.deps.db.insert(notes).values({ paperId: 'study', ...stamp, ...input }).run();
  }
  function section(id: string, title: string, paperId = 'study') {
    s.deps.db.insert(sections).values({ id, title, paperId, level: 1, ordinal: 0, number: '1', pdfPage: 2 }).run();
  }
  function page(text: string) {
    s.deps.db.insert(pageTexts).values({ paperId: 'study', page: 2, text, itemsJson: '[]', pdfjsVersion: 'fixture' }).run();
  }
  function thread(id: string, paperId: string, highlightId: string | null) {
    s.deps.db.insert(threads).values({ id, paperId, highlightId, kind: 'explain', title: 'Explanation', ...stamp }).run();
  }
  function message(id: string, threadId: string, pendingReplace = 0) {
    s.deps.db.insert(messages).values({
      id, threadId, role: 'assistant', status: 'complete', pendingReplace,
      contentMd: 'Private conversation text', createdAt: 1,
    }).run();
  }
  function quote(ownerId: string, text: string, status: string, ordinal: number, start?: number, ownerType: 'message' | 'review_card' = 'message') {
    s.deps.db.insert(citations).values({
      id: `${ownerType}-${ownerId}-${ordinal}`, ownerId, ownerType, ordinal, kind: 'quote', status, quote: text, page: 2,
      score: 1, startOffset: start, endOffset: start === undefined ? undefined : start + text.length,
    }).run();
  }
  const request = (id = 'study') => s.req(`/api/papers/${id}/export.md`, { headers: { 'X-SP-Token': s.token } });
  async function markdown() {
    const r = await request();
    expect(r.status).toBe(200);
    return r.text;
  }

  it('downloads a UTF-8 Markdown document with portable bibliographic information even with no annotations', async () => {
    paper();
    const r = await request();
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/markdown\s*;\s*charset=utf-8/i);
    expect(r.headers['content-disposition']).toMatch(/^attachment;.*\.md/i);
    for (const expected of ['Example paper', 'Author A', 'Author B', '2024', '2401.12345v2', '10.1234/sample', '저장된 노트와 하이라이트가 없습니다']) {
      expect(r.text).toContain(expected);
    }
    expect(r.text).not.toContain(s.dataDir);
  });

  it('exports a lone text highlight with page, section, source text and its personal comment', async () => {
    paper();
    page('An observed improvement was consistent across trials.');
    section('methods', 'Measurements');
    highlight({ id: 'h', kind: 'text', sectionId: 'methods', quoteExact: 'observed improvement', startOffset: 3, endOffset: 23, comment: 'Repeat this experiment.' });
    const md = await markdown();
    for (const expected of ['2쪽', 'Measurements', '검증된 인용', 'observed improvement', '개인 메모', 'Repeat this experiment.']) expect(md).toContain(expected);
    expect(md).not.toContain('저장된 노트와 하이라이트가 없습니다');
  });

  it('preserves a standalone note and an area annotation without inventing a quotation or linking a local capture', async () => {
    paper();
    section('method', 'Methodology');
    s.deps.db.insert(files).values({
      id: 'image', paperId: 'study', kind: 'capture', relPath: 'papers/study/captures/local-figure.png',
      sha256: 'a'.repeat(64), bytes: 12, mime: 'image/png', createdAt: 1,
    }).run();
    highlight({ id: 'area', kind: 'area', page: 5, imageFileId: 'image', comment: 'Inspect the plotted variance.' });
    note({ id: 'linked', highlightId: 'area', bodyMd: 'My reading of this figure.' });
    note({ id: 'solo', sectionId: 'method', bodyMd: 'Read the supplementary notes.' });
    const md = await markdown();
    for (const expected of ['5쪽', '영역 하이라이트', 'Inspect the plotted variance.', '개인 노트', 'My reading of this figure.', 'Read the supplementary notes.', 'Methodology']) expect(md).toContain(expected);
    expect(md).not.toContain('검증된 인용');
    expect(md).not.toMatch(/file:\/\/|https?:\/\/localhost|\/api\/files\/|local-figure\.png/i);
  });

  it('includes explicitly linked message and review-card citations, distinguishes their evidence, and rechecks stale spans', async () => {
    const verified = 'Measurements remained stable';
    const repeated = 'Repeated window';
    const stale = 'An older page version';
    const text = `${verified}. ${repeated}. ${repeated}. A current page version.`;
    paper();
    page(text);
    highlight({ id: 'area', kind: 'area' });
    thread('t', 'study', 'area');
    message('m', 't');
    quote('m', verified, 'verbatim', 1, 0);
    quote('m', repeated, 'ambiguous', 2);
    const card = createReviewCard(s.deps, { paperId: 'study', type: 'why', frontMd: 'Private question', backMd: 'Private answer', highlightId: 'area' });
    quote(card.id, stale, 'verbatim', 1, text.indexOf('A current page'), 'review_card');
    const md = await markdown();
    for (const expected of [verified, repeated, stale, '검증된 인용', '모호', '미확인']) expect(md).toContain(expected);
    expect(md.match(/검증된 인용/g)).toHaveLength(1);
    expect(md).not.toMatch(/Private question|Private answer|Private conversation text/);
  });

  it.each(['unchecked', 'fuzzy'])('keeps an unchecked or legacy fuzzy (score 1) citation unverified even with a matching PDF span (%s)', async status => {
    paper();
    page('A value of 10³ was recorded.');
    highlight({ id: 'area', kind: 'area' });
    thread('t', 'study', 'area');
    message('m', 't');
    quote('m', '10³', status, 1, 11);
    const md = await markdown();
    expect(md).toContain('10³');
    expect(md).toContain('미확인');
    expect(md).not.toContain('검증된 인용');
  });

  it.each(['arxiv', 'upload'] as const)('does not verify an ambiguous freehand selection or an old citation that changed scientific notation (%s)', async source => {
    const repeated = 'Repeated phrase';
    const text = `${repeated}. ${repeated}. Value 10³.`;
    paper('study', source);
    page(text);
    highlight({ id: 'h', kind: 'text', quoteExact: repeated });
    thread('t', 'study', 'h');
    message('m', 't');
    quote('m', '103', 'verbatim', 1, text.indexOf('10³'));
    const md = await markdown();
    for (const expected of [repeated, '모호', '103', '미확인']) expect(md).toContain(expected);
    expect(md).not.toContain('검증된 인용');
  });

  it('rechecks selections and linked quotes on the indexed page of an uploaded PDF', async () => {
    const exact = 'Exact words on the page';
    const repeated = 'Repeated phrase';
    paper('study', 'upload');
    page(`${exact}. ${repeated}. ${repeated}.`);
    const select = async (text: string) => {
      const res = await s.req('/api/papers/study/highlights', {
        method: 'POST', headers: { 'X-SP-Token': s.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'text', quote: { exact: text }, page: 2, rects: [{ page: 2, x: 0.1, y: 0.1, w: 0.5, h: 0.1 }], color: 1 }),
      });
      expect(res.status).toBe(200);
      return JSON.parse(res.text);
    };
    const unique = await select(exact);
    expect(unique.position).toEqual({ page: 2, start: 0, end: exact.length });
    expect((await select(repeated)).position).toBeNull();
    thread('t', 'study', unique.id);
    message('m', 't');
    quote('m', exact, 'verbatim', 1, 0);
    quote('m', repeated, 'ambiguous', 2);
    const md = await markdown();
    expect(md).toContain('- 출처: 업로드 PDF\n');
    expect(md).toContain(`선택한 원문 · 검증된 인용\n\n> ${exact}`);
    expect(md).toContain(`선택한 원문 · 모호 · 동일 원문 후보가 여러 곳\n\n> ${repeated}`);
    expect(md).toContain(`대화 · 검증된 인용 · 2쪽\n\n> ${exact}`);
    expect(md).toContain(`대화 · 모호 · 동일 원문 후보가 여러 곳 · 2쪽\n\n> ${repeated}`);
  });

  it('keeps quotes unverified for an uploaded page without text or an RIS metadata-only record', async () => {
    paper('study', 'upload');
    const exact = 'No indexed page text here';
    highlight({ id: 'h', kind: 'text', quoteExact: exact, startOffset: 0, endOffset: exact.length });
    thread('t', 'study', 'h');
    message('m', 't');
    quote('m', exact, 'verbatim', 1, 0);
    const md = await markdown();
    expect(md).toContain('선택한 원문 · 미확인');
    expect(md).toContain('대화 · 미확인 · 2쪽');
    expect(md).not.toContain('검증된 인용');

    paper('bibliography', 'ris');
    expect((await request('bibliography')).text).toContain('RIS 서지 정보 · 본문 없음');
  });

  it('keeps notes whose link was removed, scopes foreign relations, and omits unlinked and uncommitted citations', async () => {
    paper();
    paper('other');
    highlight({ id: 'local', kind: 'area' });
    highlight({ id: 'removed', kind: 'area' });
    section('foreign', 'Other section', 'other');
    highlight({ id: 'foreign', kind: 'text', paperId: 'other', quoteExact: 'Other highlight' });
    note({ id: 'orphan', highlightId: 'removed', bodyMd: 'Surviving note' });
    s.deps.sqlite.prepare('DELETE FROM highlights WHERE id = ?').run('removed');
    note({ id: 'bad-link', sectionId: 'foreign', highlightId: 'foreign', bodyMd: 'Own note on a lost link' });
    note({ id: 'other-note', paperId: 'other', bodyMd: 'Other private note' });
    thread('foreign-thread', 'other', 'local');
    thread('unlinked', 'study', null);
    thread('linked', 'study', 'local');
    for (const [id, owner, pending] of [['foreign', 'foreign-thread', 0], ['unlinked', 'unlinked', 0], ['pending', 'linked', 1]] as const) {
      message(id, owner, pending);
      quote(id, 'Excluded citation ' + id, 'unchecked', 1);
    }
    const md = await markdown();
    expect(md).toContain('Surviving note');
    expect(md).toContain('Own note on a lost link');
    expect(md).not.toMatch(/Other section|Other highlight|Other private note|Excluded citation/);
  });

  it('keeps ordinary Markdown readable and preserves local links as inert note source', async () => {
    paper();
    highlight({ id: 'url', kind: 'text', quoteExact: 'Example at http://localhost/demo' });
    note({ id: 'math', bodyMd: '**변수**\n- [x] $x < y$ & $z$' });
    const link = '[실험 그림](./figures/plot.png)';
    const body = ['참고 자료', '```text', link, '```', link].join('\n');
    note({ id: 'link', bodyMd: body });
    const md = await markdown();
    expect(md).toContain('> Example at http&#58;//localhost/demo');
    expect(md).toContain('> **변수**\n> - [x] $x < y$ & $z$');
    expect(md).toContain('````markdown\n' + body + '\n````');
  });

  it.each(['arxiv', 'upload'] as const)('carries a linked equation number without confirming a PDF-only equation or calling it a verified quote (%s)', async source => {
    paper('study', source);
    highlight({ id: 'area', kind: 'area' });
    thread('t', 'study', 'area');
    message('m', 't');
    s.deps.db.insert(equations).values({
      id: 'eq', paperId: 'study', number: '3', ordinal: 0, latexRaw: 'x=y', latex: 'x=y', katexOk: true, pdfPage: 8,
    }).run();
    s.deps.db.insert(citations).values({
      id: 'ref', ownerType: 'message', ownerId: 'm', ordinal: 1, kind: 'equation',
      eqNumber: '3', equationId: 'eq', status: 'resolved', score: 1,
    }).run();
    const md = await markdown();
    expect(md).toContain(source === 'arxiv' ? '식 3 · 식 번호 확인 · 8쪽' : '식 3 · 미확인');
    expect(md).not.toContain('검증된 인용');
  });

  it('returns 404 for a missing or tombstoned paper', async () => {
    expect((await request()).status).toBe(404);
    paper();
    s.deps.sqlite.prepare('UPDATE papers SET deletingAt = 2 WHERE id = ?').run('study');
    expect((await request()).status).toBe(404);
  });
});
