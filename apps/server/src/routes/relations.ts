import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { ManualRelationDto } from '@study-paper/shared/contracts/api';
import { paperRelations as relations, papers } from '../db/schema';
import { HttpError, notFound, routeBody, routeJson, routeParams, type AppDeps, type RouteModule } from '../deps';

const source = alias(papers, 'relation_source');
const target = alias(papers, 'relation_target');

function visible(deps: AppDeps) {
  return deps.db.select({
    id: relations.id, source: { id: source.id, title: source.title }, target: { id: target.id, title: target.title },
    stance: relations.stance, note: relations.note, sourcePage: relations.sourcePage, targetPage: relations.targetPage,
    createdAt: relations.createdAt, updatedAt: relations.updatedAt,
  }).from(relations)
    .innerJoin(source, and(eq(relations.sourcePaperId, source.id), isNull(source.deletingAt)))
    .innerJoin(target, and(eq(relations.targetPaperId, target.id), isNull(target.deletingAt)));
}

function asManual(row: Omit<ManualRelationDto, 'origin'>): ManualRelationDto {
  return { ...row, origin: 'manual' };
}

function get(deps: AppDeps, id: string) {
  const row = visible(deps).where(eq(relations.id, id)).get();
  if (!row) throw notFound('relation');
  return asManual(row);
}

function requirePaper(deps: AppDeps, id: string, page?: number | null) {
  const row = deps.db.select({ count: papers.pageCount, readable: papers.readableAt }).from(papers)
    .where(and(eq(papers.id, id), isNull(papers.deletingAt))).get();
  if (!row) throw notFound('paper');
  if (page != null && (row.readable === null || row.count === null || page > row.count)) {
    throw new HttpError(400, 'validation', 'the evidence page is unavailable in this paper');
  }
}

export const relationsRoutes: RouteModule = (deps) => ({
  'relations.list': c => {
    const { id } = routeParams(c, 'relations.list');
    requirePaper(deps, id);
    const rows = visible(deps).where(or(eq(relations.sourcePaperId, id), eq(relations.targetPaperId, id)))
      .orderBy(desc(relations.updatedAt), relations.id).all();
    return routeJson(c, 'relations.list', { relations: rows.map(asManual) });
  },
  'relations.create': async c => {
    const { id } = routeParams(c, 'relations.create');
    const { targetPaperId, ...fields } = await routeBody(c, 'relations.create');
    if (targetPaperId === id) throw new HttpError(400, 'validation', 'choose two different papers');
    const row = deps.sqlite.transaction(() => {
      requirePaper(deps, id, fields.sourcePage);
      requirePaper(deps, targetPaperId, fields.targetPage);
      const relationId = randomUUID();
      const now = Date.now();
      deps.db.insert(relations).values({ id: relationId, sourcePaperId: id, targetPaperId,
        ...fields, createdAt: now, updatedAt: now }).run();
      return get(deps, relationId);
    })();
    return routeJson(c, 'relations.create', row, 201);
  },
  'relations.update': async c => {
    const { id } = routeParams(c, 'relations.update');
    const fields = await routeBody(c, 'relations.update');
    const updated = deps.sqlite.transaction(() => {
      const row = get(deps, id);
      requirePaper(deps, row.source.id, fields.sourcePage);
      requirePaper(deps, row.target.id, fields.targetPage);
      deps.db.update(relations).set({ ...fields, updatedAt: Date.now() }).where(eq(relations.id, id)).run();
      return get(deps, id);
    })();
    return routeJson(c, 'relations.update', updated);
  },
  'relations.delete': c => {
    const { id } = routeParams(c, 'relations.delete');
    deps.sqlite.transaction(() => {
      get(deps, id);
      deps.db.delete(relations).where(eq(relations.id, id)).run();
    })();
    return c.body(null, 204);
  },
});
