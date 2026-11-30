import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Citation } from '@study-paper/shared/contracts/domain';
import { parseAnswer } from '@study-paper/shared/markup/parseAnswer';
import { SEED_PAPER_ID } from '../../src/dev/seedFixture';
import { readCitations, writeCitations } from '../../src/llm/citationStore';
import { computeStats } from '../../src/llm/citations';
import { recheckStoredQuotes } from '../../src/llm/recheckStoredQuotes';
import { readOverview } from '../../src/overview/store';
import { readStudyPath } from '../../src/studyPath/store';
import { makeRunEnv, threadRows } from './runEnv';

it('once per library, rechecks stored UTF-16 spans in citations and embedded study results without altering their prose or checkbox state', async () => {
  const env = await makeRunEnv();
  try {
    const { sqlite, db } = env;
    const source = '📖 ﬁne result at 10³ Hz.';
    const raw = 'A <q>103 Hz</q> [[P]]\n\nB <q>fine result</q> [[P]]';
    const cites: Citation[] = [
      { ordinal: 1, kind: 'quote', quote: '103 Hz', status: 'verbatim', score: 1, position: { page: 1, start: source.indexOf('10'), end: source.indexOf('Hz') + 2 } },
      { ordinal: 2, kind: 'quote', quote: 'fine result', status: 'verbatim', score: 1, position: { page: 1, start: source.indexOf('ﬁ'), end: source.indexOf(' at') } },
    ];
    sqlite.prepare('UPDATE page_texts SET text=? WHERE paperId=? AND page=1').run(source, SEED_PAPER_ID);
    const rows = threadRows();
    db.transaction((tx) => rows.insert(tx, randomUUID()));
    const msg = rows.ids.messageId!;
    db.transaction((tx) => writeCitations(tx, 'message', msg, cites));
    sqlite.prepare('UPDATE messages SET contentMd=?, statsJson=? WHERE id=?').run(raw, JSON.stringify(computeStats(parseAnswer(raw), cites)), msg);
    const termId = randomUUID();
    sqlite.prepare("INSERT INTO glossary_terms (id,paperId,term,termNorm,origin,createdAt) VALUES (?,?,'hz','hz','manual',0)").run(termId, SEED_PAPER_ID);
    db.transaction((tx) => writeCitations(tx, 'glossary_term', termId, cites));
    const stored = { runId: randomUUID(), text: raw, citations: cites };
    const study = { ...stored, checked: [false, true], codeLanguage: 'cpp17' };
    sqlite.prepare('INSERT INTO paper_overviews (paperId,resultJson) VALUES (?,?)').run(SEED_PAPER_ID, JSON.stringify(stored));
    sqlite.prepare('INSERT INTO study_paths (paperId,resultJson) VALUES (?,?)').run(SEED_PAPER_ID, JSON.stringify(study));
    recheckStoredQuotes(sqlite);
    const expected = [{ ordinal: 1, kind: 'quote', quote: '103 Hz', status: 'unchecked', score: 0, uncheckedReason: 'legacy_anchor' }, cites[1]];
    expect(readCitations(db, 'message', msg)).toEqual(expected);
    expect(readCitations(db, 'glossary_term', termId)).toEqual(expected);
    expect(readOverview(db, SEED_PAPER_ID).result).toEqual({ ...stored, citations: expected });
    expect(readStudyPath(db, SEED_PAPER_ID).result).toEqual({ ...study, citations: expected });
    const message = sqlite.prepare<[string], { contentMd: string; statsJson: string }>('SELECT contentMd,statsJson FROM messages WHERE id=?').get(msg)!;
    expect(message.contentMd).toBe(raw);
    expect(JSON.parse(message.statsJson)).toMatchObject({ blocks: { p: 1, pUnverified: 1 }, quotes: { verbatim: 1, unchecked: 1 } });
    const changes = sqlite.prepare('SELECT total_changes()').pluck().get();
    recheckStoredQuotes(sqlite);
    expect(sqlite.prepare('SELECT total_changes()').pluck().get()).toBe(changes);
  } finally {
    env.close();
  }
});

it('keeps a damaged study result untouched and continues verifying other results', async () => {
  const env = await makeRunEnv();
  try {
    const { sqlite, db } = env;
    sqlite.prepare('INSERT INTO study_paths (paperId,resultJson) VALUES (?,?)').run(SEED_PAPER_ID, '{');
    const stored = { runId: randomUUID(), text: 'A', citations: [{ ordinal: 1, kind: 'quote', quote: '103 Hz', status: 'verbatim', score: 1 }] };
    sqlite.prepare('INSERT INTO paper_overviews (paperId,resultJson) VALUES (?,?)').run(SEED_PAPER_ID, JSON.stringify(stored));
    recheckStoredQuotes(sqlite);
    expect(sqlite.prepare('SELECT resultJson FROM study_paths WHERE paperId=?').pluck().get(SEED_PAPER_ID)).toBe('{');
    expect(readOverview(db, SEED_PAPER_ID).result?.citations[0]).toMatchObject({ status: 'unchecked', uncheckedReason: 'legacy_anchor' });
  } finally {
    env.close();
  }
});
