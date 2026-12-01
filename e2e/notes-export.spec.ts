import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openPanelTab, openPaper } from './actions';
import { apiToken, hostPort, rawRequest, SEED_PAPER_ID, SEED_TITLE } from './helpers';

test('exports a saved Korean note as a readable Markdown download', async ({ page, baseURL }) => {
  const note = '다른 환경에서 다시 확인할 개인 메모';
  await openPaper(page, { paperId: SEED_PAPER_ID, title: SEED_TITLE, timeoutMs: 15_000 });
  await openPanelTab(page, 'highlights', { timeoutMs: 10_000 });
  await page.getByTestId('pn-note-new').click();
  await page.getByTestId('pn-note-input').fill(note);
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/papers/' + SEED_PAPER_ID + '/notes');
  await page.getByTestId('pn-note-save').click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const { id } = await response.json() as { id: string };
  try {
    await expect(page.getByTestId('pn-note-item').filter({ hasText: note })).toBeVisible();
    const button = page.getByTestId('pn-notes-export');
    const downloadEvent = page.waitForEvent('download');
    await button.focus();
    await button.press('Enter');
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/\.md$/i);
    expect(await download.failure()).toBeNull();
    const markdown = await readFile((await download.path())!, 'utf8');
    expect(markdown).toContain(SEED_TITLE);
    expect(markdown).toContain(note);
  } finally {
    const { port } = hostPort(baseURL!);
    const removed = await rawRequest(port, '/api/notes/' + id, {
      method: 'DELETE', headers: { 'X-SP-Token': await apiToken(baseURL!) },
    });
    expect(removed.status).toBe(204);
  }
});
