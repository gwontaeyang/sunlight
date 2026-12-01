import { expect } from 'vitest';
import { SEED_PAPER_ID as id } from '../../src/dev/seedFixture';
import type { CaseContext, RouteCase } from '../helpers/routeCases';

const target = '00000000-0000-4000-8000-000000000021';
const rid = '00000000-0000-4000-8000-000000000022';
const missing = '00000000-0000-4000-8000-00000000dead';
const fields = { stance: 'supports', note: 'My interpretation', sourcePage: 1, targetPage: null };

function addTarget({ server }: CaseContext) {
  server.deps.sqlite.prepare("INSERT OR IGNORE INTO papers(id,source,title,ingestStatus,createdAt,updatedAt) VALUES (?,'upload','Comparison','done',1,1)").run(target);
}
function addRelation(ctx: CaseContext) {
  addTarget(ctx);
  ctx.server.deps.sqlite.prepare("INSERT OR REPLACE INTO paper_relations(id,sourcePaperId,targetPaperId,stance,note,createdAt,updatedAt) VALUES (?,?,?,'related','Previous note',1,1)").run(rid, id, target);
}
export const cases: RouteCase[] = [
  { route: 'relations.list', name: 'incoming manual note', expect: 'ok', setup: addRelation, params: { id: target },
    check: r => expect(r.json).toMatchObject({ relations: expect.arrayContaining([expect.objectContaining({ id: rid, origin: 'manual' })]) }) },
  { route: 'relations.list', name: 'missing paper', expect: 'not_found', params: { id: missing } },
  { route: 'relations.create', name: 'save manual interpretation', expect: 'ok', setup: addTarget, params: { id }, body: { targetPaperId: target, ...fields },
    check: r => expect(r.json).toMatchObject({ source: { id }, target: { id: target }, ...fields, origin: 'manual' }) },
  { route: 'relations.create', name: 'same paper', expect: 'validation', params: { id }, body: { targetPaperId: id, ...fields } },
  { route: 'relations.update', name: 'edit existing note', expect: 'ok', setup: addRelation, params: { id: rid }, body: fields,
    check: r => expect(r.json).toMatchObject({ id: rid, ...fields }) },
  { route: 'relations.update', name: 'missing note', expect: 'not_found', params: { id: missing }, body: fields },
  { route: 'relations.delete', name: 'remove only this note', expect: 'ok', setup: addRelation, params: { id: rid },
    check: (_, ctx) => expect(ctx.server.deps.sqlite.prepare('SELECT id FROM paper_relations WHERE id=?').get(rid)).toBeUndefined() },
  { route: 'relations.delete', name: 'missing note', expect: 'not_found', params: { id: missing } },
];
