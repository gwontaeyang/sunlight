import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { canonicalDoi } from '@study-paper/shared/bibliographic-ids';
import type { ApiResponse } from '@study-paper/shared/contracts/api';
import type { RisRecord } from '@study-paper/shared/ris';
import { papers } from '../db/schema';
import { HttpError, type AppDeps } from '../deps';

function key(s: string) { return s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase(); }
function storedAuthors(json: string): string[] {
  try {
    const authors: unknown = JSON.parse(json);
    return Array.isArray(authors) ? authors.filter((a): a is string => typeof a === 'string') : [];
  } catch { return []; }
}
function firstAuthor(authors: string[]) {
  // Name inversion (Family, Given vs Given Family) is common between RIS and arXiv.
  return authors[0] ? key(authors[0]).split(/[,\s]+/u).filter(Boolean).sort().join(' ') : null;
}
function conflict(reason: string, message: string): never {
  throw new HttpError(409, 'conflict', message, { reason });
}

/** A single transaction per record: replay, concurrent requests and a cancelled batch leave whole library entries. */
export function importRisRecord(deps: AppDeps, r: RisRecord): ApiResponse<'papers.importRis'> {
  if (deps.lifecycle.stopping) throw new HttpError(409, 'conflict', '서버를 종료하는 중입니다.');
  return deps.sqlite.transaction(() => {
    const title = key(r.title);
    const author = firstAuthor(r.authors);
    // Existing DOI spellings and Unicode titles are not all normalized in the DB.
    // Scan only metadata; never load text, PDFs, supplements, or any external resources.
    const rows = deps.db.select({ id: papers.id, source: papers.source, deletingAt: papers.deletingAt, title: papers.title,
      authorsJson: papers.authorsJson, year: papers.year, doi: papers.doi, arxivId: papers.arxivId, arxivVersion: papers.arxivVersion,
    }).from(papers).all();
    const strong = [];
    const byTitle = [];
    for (const row of rows) {
      const doi = canonicalDoi(row.doi);
      const sameDoi = r.doi !== null && doi === r.doi;
      const sameArxiv = r.arxivId !== null && row.arxivId === r.arxivId;
      const contradictory = (doi && r.doi && doi !== r.doi) || (r.arxivId && row.arxivId && !sameArxiv)
        || (sameArxiv && row.arxivVersion !== null && r.arxivVersion !== null && row.arxivVersion !== r.arxivVersion);
      if (sameDoi || sameArxiv) {
        if (contradictory) conflict('ris_identity_conflict', '서재 항목과 DOI, arXiv ID 또는 판본이 서로 다릅니다.');
        strong.push(row);
      } else if (!contradictory && key(row.title) === title && (!r.year || !row.year || r.year === row.year)) {
        const rowAuthor = firstAuthor(storedAuthors(row.authorsJson));
        if (!author || !rowAuthor || author === rowAuthor) byTitle.push(row);
      }
    }
    if (strong.length > 1) conflict('ris_identity_conflict', '식별자가 서로 다른 서재 항목을 가리킵니다.');
    if (!strong.length && byTitle.length > 1) conflict('ris_ambiguous_title', '같은 제목의 서재 항목이 여럿입니다. DOI 또는 arXiv ID를 확인해 주세요.');
    const found = strong[0] ?? byTitle[0];
    if (found) {
      if (found.deletingAt !== null) conflict('ris_deleting', '이 서지 항목을 삭제하는 중입니다. 잠시 뒤 다시 시도해 주세요.');
      if (!strong.length && (r.doi || r.arxivId)) {
        // A matching author corroborates enrichment of an RIS entry. A title alone cannot establish identity.
        const corroborated = found.source === 'ris' && author && author === firstAuthor(storedAuthors(found.authorsJson));
        if (!corroborated) {
          throw new HttpError(409, 'conflict', '같은 제목의 서지정보가 있지만 식별자가 일치하는지 확인할 수 없어 저장을 보류했습니다.', {
            reason: 'ris_duplicate_candidate', paperId: found.id, doi: r.doi, arxivId: r.arxivId, arxivVersion: r.arxivVersion,
          });
        }
      }
      // Fill missing metadata only on an RIS entry. Never overwrite imported PDF/arXiv metadata.
      if (found.source === 'ris') {
        const patch: Partial<typeof papers.$inferInsert> = {};
        if (!found.doi && r.doi) patch.doi = r.doi;
        if (!found.arxivId && r.arxivId) patch.arxivId = r.arxivId;
        if (r.arxivId && found.arxivVersion === null && r.arxivVersion !== null) patch.arxivVersion = r.arxivVersion;
        if (found.year === null && r.year !== null) patch.year = r.year;
        if (r.authors.length && storedAuthors(found.authorsJson).length === 0) patch.authorsJson = JSON.stringify(r.authors);
        if (Object.keys(patch).length) deps.db.update(papers).set({ ...patch, updatedAt: Date.now() }).where(eq(papers.id, found.id)).run();
      }
      return { paperId: found.id, existing: true };
    }
    const paperId = randomUUID();
    const now = Date.now();
    deps.db.insert(papers).values({ id: paperId, source: 'ris', title: r.title, authorsJson: JSON.stringify(r.authors),
      year: r.year, arxivId: r.arxivId, arxivVersion: r.arxivVersion, doi: r.doi, ingestStatus: 'done', createdAt: now, updatedAt: now }).run();
    return { paperId, existing: false };
  }).immediate();
}
