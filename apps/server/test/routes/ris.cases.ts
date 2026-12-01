import { expect } from 'vitest';
import type { RouteCase } from '../helpers/routeCases';

const record = { title: 'Local bibliography route case', authors: ['A. Researcher'], year: 2024,
  doi: '10.1234/route-case', arxivId: null, arxivVersion: null };
export const cases: RouteCase[] = [
  { route: 'papers.importRis', name: 'stores only bibliographic metadata', expect: 'ok', body: record,
    check: r => expect(r.json).toMatchObject({ paperId: expect.any(String), existing: false }) },
  { route: 'papers.importRis', name: 'requires a title', expect: 'validation', body: { ...record, title: ' ' } },
  { route: 'papers.importRis', name: 'rejects a version without an arXiv ID', expect: 'validation', body: { ...record, arxivVersion: 2 } },
];
