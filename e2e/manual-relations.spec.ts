import { expect, test, type Page } from '@playwright/test';
import { openPanelTab, openPaper, pdfPage } from './actions';
import { apiToken, hostPort, rawRequest, SEED_LINKS_PAPER_ID, SEED_LINKS_TITLE, SEED_M2_PAPER_ID, SEED_M2_TITLE } from './helpers';

async function openRelations(page: Page) {
  await openPanelTab(page, 'references', { timeoutMs: 10_000 });
  const toggle = page.getByTestId('pn-relations-toggle');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}

test('a directed manual note reopens from either paper and both evidence links show the saved PDF page', async ({ page, baseURL }) => {
  await openPaper(page, { paperId: SEED_M2_PAPER_ID, title: SEED_M2_TITLE, timeoutMs: 15_000 });
  await openRelations(page);
  await page.getByTestId('pn-relation-target').selectOption(SEED_LINKS_PAPER_ID);
  await page.getByTestId('pn-relation-stance').selectOption('disputes');
  const note = '제 해석으로는 두 실험의 가정이 다릅니다.';
  await page.getByTestId('pn-relation-note').fill(note);
  await page.getByTestId('pn-relation-from-page').fill('1');
  await page.getByTestId('pn-relation-to-page').fill('2');
  const created = page.waitForResponse(r => r.request().method() === 'POST' &&
    new URL(r.url()).pathname === '/api/papers/' + SEED_M2_PAPER_ID + '/relations');
  await page.getByTestId('pn-relation-save').click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { id } = await response.json() as { id: string };
  try {
    const row = page.getByTestId('pn-relation-row').filter({ hasText: note });
    await expect(row).toContainText('내 해석');
    const direction = SEED_M2_TITLE + ' → ' + SEED_LINKS_TITLE + ' · 반박';
    await expect(row).toContainText(direction);
    await row.getByTestId('pn-relation-to-evidence').press('Enter');
    await expect(page.getByTestId('paper-title')).toHaveText(SEED_LINKS_TITLE);
    await expect(page.getByTestId('rd-page-input')).toHaveValue('2');
    await expect(pdfPage(page, 2)).toBeInViewport();
    await page.reload();
    await openRelations(page);
    await expect(row).toContainText(direction);
    await row.getByTestId('pn-relation-from-evidence').click();
    await expect(page.getByTestId('paper-title')).toHaveText(SEED_M2_TITLE);
    await expect(page.getByTestId('rd-page-input')).toHaveValue('1');
    await expect(pdfPage(page, 1)).toBeInViewport();
  } finally {
    const result = await rawRequest(hostPort(baseURL!).port, '/api/relations/' + id, {
      method: 'DELETE', headers: { 'X-SP-Token': await apiToken(baseURL!) },
    });
    expect(result.status).toBe(204);
  }
});

test('a metadata-only RIS entry accepts a personal relation without inventing an evidence page', async ({ page, baseURL }) => {
  const { port } = hostPort(baseURL!);
  const headers = { 'X-SP-Token': await apiToken(baseURL!), 'Content-Type': 'application/json' };
  const title = 'Bibliography-only relation fixture';
  const add = await rawRequest(port, '/api/papers/import-ris', { method: 'POST', headers,
    body: JSON.stringify({ title, authors: [], year: 2023, doi: null, arxivId: null, arxivVersion: null }) });
  expect(add.status).toBe(200);
  const { paperId, existing } = JSON.parse(add.text);
  expect(existing).toBe(false);
  try {
    await page.goto('/paper/' + paperId);
    await expect(page.getByTestId('rd-ris-metadata')).toBeVisible();
    await openRelations(page);
    await page.getByTestId('pn-relation-target').selectOption(SEED_M2_PAPER_ID);
    await expect(page.getByTestId('pn-relation-from-page')).toBeDisabled();
    await page.getByTestId('pn-relation-note').fill('나중에 비교할 방법');
    await page.getByTestId('pn-relation-save').click();
    const row = page.getByTestId('pn-relation-row').filter({ hasText: title });
    await expect(row).toContainText('나중에 비교할 방법');
    await expect(row.getByRole('link')).toHaveCount(0);
    await openPaper(page, { paperId: SEED_M2_PAPER_ID, title: SEED_M2_TITLE, timeoutMs: 15_000 });
    await openRelations(page);
    await expect(row).toContainText(title + ' → ' + SEED_M2_TITLE);
  } finally {
    expect((await rawRequest(port, '/api/papers/' + paperId, { method: 'DELETE', headers })).status).toBe(204);
  }
});
