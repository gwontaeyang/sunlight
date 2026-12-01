import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ManualRelationDto, PaperSummaryDto } from '@study-paper/shared/contracts/api';
import { ManualRelations } from '../../src/panel/ManualRelations';
import { renderWithApi } from './panelHarness';

const source = { id: 'a', title: '기준 논문' }, target = { id: 'b', title: '대상 논문' };
const papers = [source, target].map((p): PaperSummaryDto => ({
  ...p, source: 'upload', arxivId: null, arxivVersion: null, authors: [], year: null, status: 'inbox', tags: [],
  ingestStatus: 'done', pageCount: 3, collectionId: null, lastOpenedAt: null, createdAt: 1, updatedAt: 1,
  state: { readable: true, contextReady: true, structureReady: false }, ai: { available: true, reason: null },
  structureSource: 'none', structureUpgradeAvailable: false, supplementVersion: null,
}));
const example: ManualRelationDto = { id: 'rel', source, target, stance: 'disputes', note: '내 첫 해석',
  sourcePage: 2, targetPage: 3, origin: 'manual', createdAt: 1, updatedAt: 1 };
afterEach(cleanup);

it('opens on demand, submits the exact evidence pages and renders separate links, direction and authorship', async () => {
  const rows: ManualRelationDto[] = [];
  const { server } = renderWithApi(<ManualRelations paperId={source.id} />, c => {
    if (c.url === '/api/papers') return { status: 200, json: { papers } };
    if (c.method === 'GET') return { status: 200, json: { relations: [...rows] } };
    if (c.method === 'POST') { rows.push(example); return { status: 201, json: example }; }
    return undefined;
  });
  expect(server.calls).toHaveLength(0);
  fireEvent.click(screen.getByTestId('pn-relations-toggle'));
  const select = await screen.findByTestId('pn-relation-target');
  expect(within(select).queryByRole('option', { name: source.title })).toBeNull();
  fireEvent.change(select, { target: { value: target.id } });
  fireEvent.change(screen.getByTestId('pn-relation-stance'), { target: { value: 'disputes' } });
  fireEvent.change(screen.getByTestId('pn-relation-note'), { target: { value: example.note } });
  fireEvent.change(screen.getByTestId('pn-relation-from-page'), { target: { value: '2' } });
  fireEvent.change(screen.getByTestId('pn-relation-to-page'), { target: { value: '3' } });
  fireEvent.click(screen.getByTestId('pn-relation-save'));
  const row = within(await screen.findByTestId('pn-relation-row'));
  expect(row.getByText('내 해석 · 직접 작성')).toBeTruthy();
  expect(row.getByText('기준 논문 → 대상 논문 · 반박')).toBeTruthy();
  expect(row.getByTestId('pn-relation-from-evidence').getAttribute('href')).toBe('/paper/a?evidencePage=2');
  expect(row.getByTestId('pn-relation-to-evidence').getAttribute('href')).toBe('/paper/b?evidencePage=3');
  expect(server.calls.filter(c => c.method === 'POST')).toEqual([{ url: '/api/papers/a/relations', method: 'POST',
    body: { stance: 'disputes', note: example.note, sourcePage: 2, targetPage: 3, targetPaperId: 'b' } }]);
});

it('editing from the target preserves source and target, then removes the note from the list', async () => {
  let rows = [example];
  const { server } = renderWithApi(<ManualRelations paperId={target.id} />, c => {
    if (c.url === '/api/papers') return { status: 200, json: { papers } };
    if (c.method === 'GET') return { status: 200, json: { relations: rows } };
    if (c.method === 'PUT') { rows = [{ ...example, note: '다시 쓴 해석' }]; return { status: 200, json: rows[0] }; }
    if (c.method === 'DELETE') { rows = []; return { status: 204 }; }
    return undefined;
  });
  fireEvent.click(screen.getByTestId('pn-relations-toggle'));
  fireEvent.click(await screen.findByTestId('pn-relation-edit'));
  expect((screen.getByTestId('pn-relation-target') as HTMLSelectElement).value).toBe('b');
  fireEvent.change(screen.getByTestId('pn-relation-note'), { target: { value: '다시 쓴 해석' } });
  fireEvent.click(screen.getByTestId('pn-relation-save'));
  await screen.findByText('다시 쓴 해석');
  expect(server.calls.find(c => c.method === 'PUT')).toEqual({ method: 'PUT', url: '/api/relations/rel',
    body: { stance: 'disputes', note: '다시 쓴 해석', sourcePage: 2, targetPage: 3 } });
  fireEvent.click(screen.getByTestId('pn-relation-delete'));
  await waitFor(() => expect(screen.queryByTestId('pn-relation-row')).toBeNull());
});
