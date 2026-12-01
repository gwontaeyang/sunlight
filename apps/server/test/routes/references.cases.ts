import { expect } from 'vitest';
import { ReferenceComparisonResponse, ReferenceSearchResponse } from '@study-paper/shared/contracts/api';
import { seedFixture, SEED_M2_PAPER_ID, SEED_LINKS_PAPER_ID } from '../../src/dev/seedFixture';
import { configureIngest } from '../../src/ingest/pipeline';
import { atomFeed } from '../ingest/helpers';
import type { RouteCase } from '../helpers/routeCases';

const title = 'Synthetic finite lattice reconstruction';
export const cases: RouteCase[] = [
  {
    route: 'references.compare', name: 'compares two local bibliographies and returns their source entries', expect: 'ok',
    params: { id: SEED_M2_PAPER_ID, otherId: SEED_LINKS_PAPER_ID },
    setup: async ({ server: { deps } }) => { await seedFixture(deps.db, deps.sqlite, deps.paths, Date.now(), { papers: ['m2', 'links'] }); },
    check: ({ json }) => {
      const comparison = ReferenceComparisonResponse.parse(json);
      expect(comparison.current).toMatchObject({ id: SEED_M2_PAPER_ID, referenceCount: 3 });
      expect(comparison.other).toMatchObject({ id: SEED_LINKS_PAPER_ID, referenceCount: 1 });
      expect(comparison.direct.map(row => [row.ordinal, row.matchedBy])).toEqual([[2, 'arxiv-work']]);
      expect(comparison.unresolved).toContainEqual(expect.objectContaining({
        side: 'current', reason: 'missing_id', reference: expect.objectContaining({ ordinal: 1 }),
      }));
    },
  },
  {
    route: 'references.compare', name: 'rejects comparing a paper to itself', expect: 'validation',
    params: { id: SEED_M2_PAPER_ID, otherId: SEED_M2_PAPER_ID },
  },
  {
    route: 'references.find', name: 'returns ranked metadata and keeps DOI-only works link-only', expect: 'ok',
    body: { title, year: 2022 },
    setup: ({ server }) => {
      configureIngest(server.deps, {
        fetchImpl: async (input) => {
          const url = new URL(input);
          if (url.origin === 'https://export.arxiv.org' && url.pathname === '/api/query') {
            return new Response(atomFeed([{ id: '2301.88888', version: 1, title }]), {
              headers: { 'Content-Type': 'application/atom+xml' },
            });
          }
          if (url.origin === 'https://api.crossref.org' && url.pathname === '/works') {
            const work = { title: [title + ' methods'], DOI: '10.1234/synthetic-lattice', published: { 'date-parts': [[2022]] } };
            return Response.json({ status: 'ok', 'message-type': 'work-list', message: { items: [work] } });
          }
          throw new Error('Unexpected reference search endpoint in contract fixture');
        },
      });
    },
    check: (r) => {
      const { candidates, unavailable } = ReferenceSearchResponse.parse(r.json);
      expect(unavailable).toEqual([]);
      expect(candidates).toHaveLength(2);
      expect(candidates[0]).toMatchObject({ source: 'arxiv', title });
      expect(candidates[0]!.pdfUrl).toMatch(/^https:\/\/arxiv\.org\/pdf\//);
      expect(candidates[1]).toMatchObject({ source: 'crossref', doi: '10.1234/synthetic-lattice', pdfUrl: null });
    },
  },
  {
    route: 'references.find', name: 'rejects a whitespace-only title', expect: 'validation',
    body: { title: '   ' },
  },
];
