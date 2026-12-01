import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { openPanelTab, openPaper } from './actions';
import {
  routePath, SEED_LINKS_PAPER_ID, SEED_LINKS_TITLE, SEED_M2_PAPER_ID, SEED_M2_TITLE,
  SEED_UPGRADE_PAPER_ID, SEED_UPGRADE_TITLE,
} from './helpers';

// The app has no bibliography-editing API. Add three synthetic rows to the Playwright
// project's own seed DB. Different ordinal numbers catch jumps made into the wrong paper.
function addComparisonFixture(project: string) {
  const root = process.env.SP_E2E_ROOT;
  if (!root || (project !== 'prod' && project !== 'dev')) throw new Error('A Playwright seed database is required');
  const path = join(realpathSync(root), project, 'db', 'study_paper.sqlite');
  if (realpathSync(path) !== path) throw new Error('Expected a database inside the Playwright project directory');
  const db = new Database(path, { fileMustExist: true });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  try {
    const insert = db.prepare('INSERT INTO paper_references (id, paperId, ordinal, label, rawText, title, arxivId) VALUES (?, ?, ?, ?, ?, ?, ?)');
    db.transaction(() => {
      insert.run(ids[0], SEED_M2_PAPER_ID, 7, '[7]', 'A cites the second seed paper.', SEED_LINKS_TITLE, '2301.00003v1');
      insert.run(ids[1], SEED_M2_PAPER_ID, 8, '[8]', 'Shared study as cited in A.', SEED_UPGRADE_TITLE, '2301.00002v1');
      insert.run(ids[2], SEED_LINKS_PAPER_ID, 4, '[4]', 'Shared study as cited in B.', SEED_UPGRADE_TITLE, '2301.00002v1');
    })();
  } catch (error) {
    db.close();
    throw error;
  }
  return () => {
    try { db.prepare('DELETE FROM paper_references WHERE id IN (?, ?, ?)').run(...ids); }
    finally { db.close(); }
  };
}

async function compare(page: Page, current: string, other: string) {
  await openPanelTab(page, 'references', { timeoutMs: 10_000 });
  await page.getByTestId('pn-ref-compare-toggle').click();
  const selector = page.getByTestId('pn-ref-compare-paper');
  await expect(selector).toBeVisible();
  await expect(selector.locator('option[value="' + current + '"]')).toHaveCount(0);
  const path = routePath('references.compare', { id: current, otherId: other });
  const response = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'GET');
  await selector.selectOption(other);
  expect((await response).status()).toBe(200);
  return page.getByTestId('pn-ref-compare-common');
}

test('a local bibliography comparison opens both indexed entries and the shared library paper', async ({ page }, info) => {
  const cleanup = addComparisonFixture(info.project.name);
  try {
    const theme = info.project.name === 'dev' ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: theme });
    await openPaper(page, { paperId: SEED_M2_PAPER_ID, title: SEED_M2_TITLE, timeoutMs: 15_000 });
    const common = await compare(page, SEED_M2_PAPER_ID, SEED_LINKS_PAPER_ID);
    const direct = page.getByTestId('pn-ref-compare-direct');
    await expect(direct.getByRole('button', { name: 'A의 참고문헌 [7]' })).toBeVisible();
    const unversioned = direct.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'A의 참고문헌 [2]' }) });
    await expect(unversioned).toContainText('인용 판본 미확인');
    await expect(page.getByTestId('pn-ref-compare-unknown')).toContainText(/synthetic reference/i);
    await expect(common).toContainText(SEED_UPGRADE_TITLE);

    await common.getByTestId('pn-ref-compare-current').click();
    const focused = page.locator('[data-testid="pn-ref-item"][data-focused="1"]');
    await expect(focused).toHaveAttribute('data-ordinal', '8');
    await expect(focused).toContainText('Shared study as cited in A.');
    await expect(focused).toBeInViewport();
    await common.getByTestId('pn-ref-compare-other').press('Enter');
    await expect(page.getByTestId('paper-title')).toHaveText(SEED_LINKS_TITLE);
    await expect(focused).toHaveAttribute('data-ordinal', '4');
    await expect(focused).toContainText('Shared study as cited in B.');
    await expect(focused).toBeInViewport();

    const reverse = await compare(page, SEED_LINKS_PAPER_ID, SEED_M2_PAPER_ID);
    await expect(page.getByTestId('pn-ref-compare-direct').getByTestId('pn-ref-compare-current')).toHaveCount(0);
    await reverse.getByTestId('pn-ref-compare-library').click();
    await expect(page.getByTestId('paper-title')).toHaveText(SEED_UPGRADE_TITLE);
    await expect(page).toHaveURL(new RegExp('/paper/' + SEED_UPGRADE_PAPER_ID + '$'));
  } finally {
    cleanup();
  }
});
