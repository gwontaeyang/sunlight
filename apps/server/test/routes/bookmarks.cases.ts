import { expect } from 'vitest';
import { SEED_PAPER_ID } from '../../src/dev/seedFixture';
import type { RouteCase } from '../helpers/routeCases';

const id = SEED_PAPER_ID;
const missing = '00000000-0000-4000-8000-00000000dead';
export const cases: RouteCase[] = [
  { route: 'bookmarks.list', name: 'empty for a newly imported paper', expect: 'ok', params: { id },
    check: r => expect(r.json).toEqual({ bookmarks: [] }) },
  { route: 'bookmarks.list', name: 'unknown paper', expect: 'not_found', params: { id: missing } },
  { route: 'bookmarks.put', name: 'named page bookmark', expect: 'ok', params: { id, page: '1' }, body: { name: 'Overview' },
    check: r => expect(r.json).toEqual({ page: 1, name: 'Overview' }) },
  { route: 'bookmarks.put', name: 'page outside paper', expect: 'validation', params: { id, page: '3' }, body: { name: 'Appendix' } },
  { route: 'bookmarks.put', name: 'blank name', expect: 'validation', params: { id, page: '1' }, body: { name: '   ' } },
  { route: 'bookmarks.delete', name: 'remove a bookmark', expect: 'ok', params: { id, page: '1' },
    setup: ctx => { ctx.server.deps.sqlite.prepare('INSERT OR REPLACE INTO page_bookmarks(paperId, page, name) VALUES (?, 1, ?)').run(id, 'To remove'); },
    check: (_, ctx) => expect(ctx.server.deps.sqlite.prepare('SELECT count(*) AS n FROM page_bookmarks WHERE paperId = ? AND page = 1').get(id)).toEqual({ n: 0 }) },
  { route: 'bookmarks.delete', name: 'invalid page', expect: 'validation', params: { id, page: '0' } },
];
