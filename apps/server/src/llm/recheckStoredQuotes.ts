// Before serving an existing library, recheck claims confirmed under the old NFKC policy.
// Read the recorded page and span only. Preserve the user's text and every unrelated citation.
import { quoteEqualsN1 } from '@study-paper/shared/anchor/matchQuote';
import { OverviewResult, StudyPathResult } from '@study-paper/shared/contracts/api';
import type { Citation, CitationOwnerType } from '@study-paper/shared/contracts/domain';
import { parseAnswer } from '@study-paper/shared/markup/parseAnswer';
import { toDrizzle, type Sqlite } from '../db/client';
import { ownerPaperId, readCitations } from './citationStore';
import { computeStats } from './citations';

const POLICY_KEY = 'maintenance.nfcQuoteEvidence.v1';

export function recheckStoredQuotes(sqlite: Sqlite): void {
  if (sqlite.prepare('SELECT 1 FROM settings WHERE key = ?').get(POLICY_KEY)) return;
  const db = toDrizzle(sqlite);
  const getPage = sqlite.prepare<[string, number], { text: string }>('SELECT text FROM page_texts WHERE paperId = ? AND page = ?');
  function needsRecheck(c: Citation, paperId: string | null): boolean {
    if (c.kind !== 'quote' || c.status !== 'verbatim') return false;
    const pos = c.position;
    if (!paperId || !pos || !c.quote) return true;
    const text = getPage.get(paperId, pos.page)?.text;
    return text === undefined || pos.start < 0 || pos.end > text.length || !quoteEqualsN1(c.quote, text.slice(pos.start, pos.end));
  }

  sqlite.transaction(() => {
    const owners = sqlite.prepare<[], { ownerType: CitationOwnerType; ownerId: string }>(
      "SELECT DISTINCT ownerType, ownerId FROM citations WHERE kind = 'quote' AND status = 'verbatim'",
    ).all();
    const unconfirm = sqlite.prepare(`UPDATE citations SET status='unchecked', detail='legacy_anchor', score=0,
      page=NULL, startOffset=NULL, endOffset=NULL, candidates=NULL WHERE ownerType=? AND ownerId=? AND ordinal=?`);
    const getMessage = sqlite.prepare<[string], { contentMd: string }>('SELECT contentMd FROM messages WHERE id = ? AND statsJson IS NOT NULL');
    const setStats = sqlite.prepare('UPDATE messages SET statsJson = ? WHERE id = ?');
    for (const { ownerType, ownerId } of owners) {
      const paperId = ownerPaperId(db, ownerType, ownerId);
      const stored = readCitations(db, ownerType, ownerId);
      const invalid = stored.filter((c) => needsRecheck(c, paperId));
      if (!invalid.length) continue;
      for (const c of invalid) unconfirm.run(ownerType, ownerId, c.ordinal);
      const message = ownerType === 'message' && getMessage.get(ownerId);
      if (message) {
        const stats = computeStats(parseAnswer(message.contentMd, { final: true }), readCitations(db, ownerType, ownerId));
        setStats.run(JSON.stringify(stats), ownerId);
      }
    }

    // These two artifacts embed citation DTOs in JSON instead of the citations table.
    for (const table of ['study_paths', 'paper_overviews'] as const) {
      const schema = table === 'study_paths' ? StudyPathResult : OverviewResult;
      const ids = sqlite.prepare<[], { paperId: string }>(`SELECT paperId FROM ${table} WHERE json_valid(resultJson)`).all();
      const get = sqlite.prepare<[string], { resultJson: string }>(`SELECT resultJson FROM ${table} WHERE paperId = ?`);
      const save = sqlite.prepare(`UPDATE ${table} SET resultJson = ? WHERE paperId = ?`);
      for (const { paperId } of ids) {
        const result = JSON.parse(get.get(paperId)!.resultJson);
        // The read endpoint already rejects a corrupt artifact. Keep it untouched for recovery, and
        // continue checking the rest of the library. Never serialize the schema's stripped copy.
        const parsed = schema.safeParse(result);
        if (!parsed.success) continue;
        let changed = false;
        result.citations = (result.citations as Citation[]).map((c) => {
          if (!needsRecheck(c, paperId)) return c;
          changed = true;
          return { ordinal: c.ordinal, kind: c.kind, quote: c.quote, status: 'unchecked', score: 0, uncheckedReason: 'legacy_anchor' };
        });
        if (changed) save.run(JSON.stringify(result), paperId);
      }
    }
    sqlite.prepare("INSERT INTO settings (key, valueJson) VALUES (?, 'true')").run(POLICY_KEY);
  })();
}
