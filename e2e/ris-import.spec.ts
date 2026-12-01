import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { apiToken, hostPort, rawRequest } from './helpers';

test('imports RIS metadata once and reopens it with the original DOI and BibTeX, without fetching attachments', async ({ page, baseURL }) => {
  const suffix = randomUUID();
  const title = `Synthetic navigation bibliography ${suffix}`;
  const doi = `10.5555/${suffix}`;
  const record = `TY  - JOUR\nTI  - ${title}\nAU  - Example, A.\nPY  - 2024\nDO  - ${doi}\nL1  - https://attachment.invalid/paper.pdf\nER  -\n`;
  const file = { name: 'collection.ris', mimeType: 'application/x-research-info-systems',
    buffer: Buffer.from(record + '\nTY  - JOUR\nAU  - Missing title\nER  -\n\n' + record) };
  const attachmentRequests: string[] = [];
  await page.route('https://attachment.invalid/**', route => { attachmentRequests.push(route.request().url()); return route.abort(); });
  await page.goto('/');
  const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/papers/import-ris');
  await page.getByTestId('lib-ris-file').setInputFiles(file);
  const response = await created;
  expect(response.ok()).toBe(true);
  const { paperId, existing } = await response.json();
  expect(existing).toBe(false);
  try {
    const entries = page.getByTestId('lib-ris-row');
    for (const [index, state] of ['saved', 'failed', 'duplicate'].entries()) {
      await expect(entries.nth(index)).toHaveAttribute('data-state', state);
    }
    const row = page.locator(`[data-paper-id="${paperId}"]`);
    await expect(row.getByTestId('paper-status')).toHaveText('RIS 서지정보 · PDF 없음');
    const readerWritesOrPdf: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/') && (request.method() === 'POST' || path.endsWith('/pdf'))) readerWritesOrPdf.push(path);
    });
    await row.getByRole('link', { name: title, exact: true }).click();
    await page.reload();
    const metadata = page.getByTestId('rd-ris-metadata');
    await expect(metadata).toContainText(title);
    await expect(metadata).toContainText('2024');
    await expect(metadata).toContainText(doi);
    await expect(page.getByTestId('context-pending')).toHaveText('PDF 없음');
    await page.getByTestId('pn-overview-toggle').click();
    await expect(page.getByTestId('pn-overview-generate')).toBeDisabled();
    await page.getByTestId('pn-tab-cards').click();
    await expect(page.getByTestId('pn-card-generate').first()).toBeDisabled();
    await page.getByTestId('pn-tab-glossary').click();
    await page.getByTestId('pn-glossary-define-term').fill('registration');
    await expect(page.getByTestId('pn-glossary-define-start')).toBeDisabled();
    await page.getByTestId('pn-tab-references').click();
    await expect(page.getByTestId('pn-references-tab')).toBeVisible();
    await page.getByTestId('rd-paper-info').click();
    await expect(page.getByTestId('rd-paper-info-version')).toHaveText('RIS 서지정보');
    await page.getByTestId('rd-paper-info-pop').getByRole('button', { name: 'BibTeX' }).click();
    const preview = page.getByRole('textbox', { name: 'BibTeX 내용' });
    await expect(preview).toHaveValue(new RegExp(suffix));
    expect(await preview.inputValue()).toContain(`doi = {${doi}}`);
    expect(readerWritesOrPdf).toEqual([]);
    expect(attachmentRequests).toEqual([]);
  } finally {
    const { port } = hostPort(baseURL!);
    const result = await rawRequest(port, '/api/papers/' + encodeURIComponent(paperId), {
      method: 'DELETE', headers: { 'X-SP-Token': await apiToken(baseURL!) },
    });
    expect(result.status).toBe(204);
  }
});
