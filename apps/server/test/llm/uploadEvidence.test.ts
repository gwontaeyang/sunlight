import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEED_PAPER_ID } from '../../src/dev/seedFixture';
import { aiAvailability } from '../../src/ingest/readiness';
import { buildUploadTextContext } from '../../src/ingest/uploadTextContext';
import { readCitations } from '../../src/llm/citationStore';
import { MockLlmAdapter } from '../../src/llm/mockAdapter';
import { loadPaperContext, sha256 } from '../../src/llm/paperContext';
import { matchDefinition } from '../../src/study/glossary';
import { makeUploadPdf } from '../fixtures/uploadPdf';
import { startTestServer } from '../helpers/server';
import { sseEvents } from '../routes/threads.cases';
import { events, makeRunEnv, request, terminalOf, threadRows } from './runEnv';

describe('PDF-only study evidence', () => {
  it('grounds a live answer against text extracted from the uploaded bytes and returns the same citations after restart', async () => {
    const unique = 'Check the estimated shift against the two known correspondences.';
    const header = 'Registration Notes';
    const answer = `[P] A single passage <q>${unique}</q> and a repeated header <q>${header}</q>.`;
    let server = await startTestServer({ env: 'test', llm: new MockLlmAdapter({ outputs: { chat: answer }, chunkDelayMs: 0 }) });
    try {
      const auth = { 'X-SP-Token': server.token };
      const upload = await server.req('/api/papers/upload', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/pdf', 'X-SP-Filename': 'study.pdf' },
        body: Buffer.from(await makeUploadPdf()),
      });
      expect(upload.status).toBe(200);
      const { paperId } = JSON.parse(upload.text);
      const stream = await server.req(`/api/papers/${paperId}/threads`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'chat', question: 'What does the paper say?', clientRequestId: crypto.randomUUID() }),
      });
      expect(stream.status).toBe(200);
      const frames = sseEvents(stream.text);
      const accepted = frames[0];
      const done = frames.at(-1);
      if (accepted?.event !== 'run.accepted' || done?.event !== 'run.done') throw new Error('Expected a completed chat');
      expect(done.data.citations).toMatchObject([
        { quote: unique, status: 'verbatim', score: 1, position: { page: 2 } },
        { quote: header, status: 'ambiguous', score: 0, candidates: 2 },
      ]);
      server = await server.restart();
      const stored = await server.req(`/api/threads/${accepted.data.threadId}`, { headers: { 'X-SP-Token': server.token } });
      expect(stored.status).toBe(200);
      expect(JSON.parse(stored.text).messages).toContainEqual(expect.objectContaining({
        id: accepted.data.messageId, citations: done.data.citations,
      }));
    } finally { await server.close(); }
  });

  it('streams and persists the same quote matches for an uploaded PDF while keeping its equation references unindexed', async () => {
    const adapter = new MockLlmAdapter({ chunkDelayMs: 0 });
    const env = await makeRunEnv({ adapter });
    try {
      const quote = '<q>We estimate the robot pose by minimizing the point-to-point residual between consecutive scans.</q>';
      expect(matchDefinition(env.db, SEED_PAPER_ID, quote)[0]?.status).toBe('verbatim');
      env.sqlite.prepare("UPDATE papers SET structureSource='pdf-inferred' WHERE id=?").run(SEED_PAPER_ID);
      const expectedQuote = matchDefinition(env.db, SEED_PAPER_ID, quote)[0]!;
      expect(expectedQuote).toMatchObject({ status: 'verbatim', score: 1, position: { page: 1 } });
      const repeated = 'The data association uses a fixed threshold of 0.5 m and a robust kernel.';
      env.sqlite.prepare("UPDATE page_texts SET text=text || char(10) || ? WHERE paperId=? AND page=1").run(repeated, SEED_PAPER_ID);
      const rows = threadRows();
      const req = request({ startRows: rows });
      const terminal = terminalOf(await events(env.manager.runTask(req)));
      const saved = readCitations(env.db, 'message', rows.ids.messageId!);
      expect(saved).toEqual([
        expectedQuote,
        { ordinal: 2, kind: 'equation', eqNumber: '1', status: 'unindexed', score: 0 },
        { ordinal: 3, kind: 'quote', quote: repeated, status: 'ambiguous', candidates: 2, score: 0 },
      ]);
      expect(terminal).toMatchObject([{ event: 'run.done', data: { citations: saved, stats: { quotes: { verbatim: 1, ambiguous: 1 } } } }]);
      expect(terminalOf(await events(env.restart().runTask(req)))).toEqual(terminal);
      expect(() => env.manager.runTask(request({}, 'equation_deep'))).toThrow(/LaTeX/);
      expect(adapter.requests.map(r => r.task)).toEqual(['explain_selection']);
      env.sqlite.prepare('UPDATE page_texts SET text=? WHERE paperId=?').run(' \n ', SEED_PAPER_ID);
      expect(matchDefinition(env.db, SEED_PAPER_ID, quote)[0]).toMatchObject({ status: 'unchecked', uncheckedReason: 'uploaded_pdf' });
    } finally { env.close(); }
  });

  it('uses only the hashed local excerpts on a large upload; a missing text layer has no AI context', async () => {
    const env = await makeRunEnv({ adapter: new MockLlmAdapter() });
    try {
      const pages = Array.from({ length: 90 }, (_, i) => ({ page: i + 1, text: '<page>' + 'a'.repeat(5000) }));
      const text = buildUploadTextContext(pages);
      expect(buildUploadTextContext(pages)).toEqual(text);
      expect(text.match(/<page n=/g)).toHaveLength(64);
      expect(text).toContain('<page n="1">&lt;page&gt;');
      expect(text).toContain('<page n="90">');
      expect(text.length).toBeLessThan(85_000);
      expect(buildUploadTextContext([{ page: 1, text: '  ' }])).toBe('');
      const p = { source: 'upload', structureSource: 'pdf-inferred', contextMode: 'text' as const, contextReadyAt: 1, pageCount: 90 };
      expect(aiAvailability(p)).toEqual({ available: true, reason: null });
      expect(aiAvailability({ ...p, ingestWarningsJson: '["upload_no_text"]' })).toEqual({ available: false, reason: 'upload_no_text' });
      const file = env.paths.supplementFile(SEED_PAPER_ID, 1);
      writeFileSync(file, text);
      env.sqlite.prepare("UPDATE papers SET structureSource='pdf-inferred', contextMode='text', supplementSha256=? WHERE id=?").run(sha256(text), SEED_PAPER_ID);
      expect(loadPaperContext(env.db, env.paths, SEED_PAPER_ID).prefix).toEqual([
        { type: 'text', text, cache_control: { type: 'ephemeral', ttl: '1h' } },
      ]);
      writeFileSync(file, 'changed');
      expect(() => loadPaperContext(env.db, env.paths, SEED_PAPER_ID)).toThrow(/sha256/);
    } finally { env.close(); }
  });
});
