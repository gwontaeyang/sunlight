// Owner A. Offline arXiv (SP_ARXIV_OFFLINE_DIR, never prod): an import with HTML and an upgrade make no request at all
// — the injected fetch is never called.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportPaperResponse } from '@study-paper/shared/contracts/api';
import { SEED_PAPER_ID, SEED_UPGRADE_PAPER_ID } from '../../src/dev/seedFixture';
import { configureIngest, ingestService } from '../../src/ingest/pipeline';
import { startTestServer, type TestServer } from '../helpers/server';
import { freshId, importAndWait, makePdf, SYNTHETIC_PDF, waitJob } from './helpers';
import { count, offlineDir, paper, SYN_M2_HTML, SYN_M2_PDF, upgradeAndWait } from './m2helpers';

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe('offline ingest makes no network request', () => {
  it('rejects an arXiv PDF over the decoded text budget and keeps serving the existing library', async () => {
    const id = freshId();
    // Each page contributes one small text item. The document exceeds the test budget on page two.
    const dir = offlineDir([{ id, version: 1, pdf: makePdf(2) }]);
    const fetchSpy = vi.fn(async () => new Response('', { status: 599 }));
    const s = await startTestServer({ env: 'test', seed: true, offlineDir: dir, fetchImpl: fetchSpy });
    servers.push(s);
    configureIngest(s.deps, { text: { textLimits: { documentItems: 1 } } });

    const headers = { 'X-SP-Token': s.token, 'Content-Type': 'application/json' };
    const response = await s.req('/api/papers/import', { method: 'POST', headers,
      body: JSON.stringify({ input: id, clientRequestId: crypto.randomUUID() }) });
    expect(response.status).toBe(200);
    const { jobId, paperId } = ImportPaperResponse.parse(JSON.parse(response.text));
    const job = await waitJob(s.deps, jobId!);
    expect(job).toMatchObject({ status: 'failed', error: 'too_large: PDF text item limit exceeded' });
    expect(paper(s.deps, paperId)).toMatchObject({ readableAt: null, pageCount: null });
    expect(count(s.deps, 'page_texts', paperId)).toBe(0);

    const existing = await s.req(`/api/papers/${SEED_PAPER_ID}/pdf`, { headers });
    expect(existing.status).toBe(200);
    expect(existing.body).toEqual(SYNTHETIC_PDF);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('import with HTML + upgrade of the M1 seed: fetch spy 0 calls', async () => {
    const id = freshId();
    const dir = offlineDir([{ id, version: 1, pdf: SYN_M2_PDF, html: SYN_M2_HTML }]);
    writeFileSync(join(dir, '2301.00002v1.html'), SYN_M2_HTML);
    const fetchSpy = vi.fn(async () => new Response('', { status: 599 }));
    const s = await startTestServer({ env: 'test', papers: ['upgrade'], offlineDir: dir, fetchImpl: fetchSpy });
    servers.push(s);
    expect(ingestService(s.deps).sourceKind).toBe('offline');
    const { paper: p } = await importAndWait(s.deps, id);
    expect(p).toMatchObject({ supplementVersion: 2, structureSource: 'latexml' });
    expect((await upgradeAndWait(s.deps, SEED_UPGRADE_PAPER_ID)).job.status).toBe('done');
    expect(paper(s.deps, SEED_UPGRADE_PAPER_ID)).toMatchObject({ supplementVersion: 2 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
