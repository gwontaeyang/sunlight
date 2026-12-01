import { expect } from 'vitest';
import { SEED_PAPER_ID, SEED_TITLE } from '../../src/dev/seedFixture';
import type { RouteCase } from '../helpers/routeCases';

export const cases: RouteCase[] = [
  {
    route: 'papers.exportMd', name: 'downloads Markdown for the requested paper', expect: 'ok',
    params: { id: SEED_PAPER_ID },
    check: (res) => {
      expect(res.text).toContain(SEED_TITLE);
      expect(res.headers['content-disposition']).toMatch(/^attachment\b/i);
    },
  },
  {
    route: 'papers.exportMd', name: 'unknown paper has no export', expect: 'not_found',
    params: { id: '00000000-0000-4000-8000-00000000dead' },
  },
];
