import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { apiToken, hostPort, rawRequest, SEED_TITLE } from './helpers';
import { pdfPage } from './actions';

async function repeatedTextPdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Local search sample');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 12; i++) {
    const sheet = pdf.addPage([600, 800]);
    sheet.drawText('Page ' + i, { x: 40, y: 760, font, size: 12 });
    if (i === 1) sheet.drawText('Point-to-Point Registration', { x: 60, y: 710, font, size: 14 });
    if (i === 12) {
      sheet.drawText('First vector needle.', { x: 60, y: 665, font, size: 14 });
      sheet.drawText('Second vector needle.', { x: 60, y: 170, font, size: 14 });
    }
  }
  return Buffer.from(await pdf.save());
}

async function search(page: Page, scope: 'lib' | 'rd') {
  const input = page.getByTestId(scope + '-text-search-input');
  await input.fill('VECTOR NEEDLE');
  await input.press('Enter');
  const hits = page.getByTestId(scope + '-text-search-hit');
  await expect(hits).toHaveCount(2);
  await expect(hits.locator('mark')).toHaveText(['vector needle', 'vector needle']);
  return hits;
}

// The same words occur twice on a page far outside the initial viewport. Check the visible
// PDF location itself, so a jump that always lands on the first occurrence cannot pass.
async function expectOccurrence(page: Page, line: 'First' | 'Second') {
  const sheet = pdfPage(page, 12);
  const hit = sheet.getByTestId('rd-search-hit');
  await expect(hit).toBeAttached();
  const text = sheet.locator('.textLayer').getByText(line + ' vector needle.', { exact: true });
  await expect(text).toBeInViewport();
  const glyph = await text.boundingBox();
  const marker = await hit.locator('.sp-flash-part').first().boundingBox();
  expect(glyph).not.toBeNull();
  expect(marker).not.toBeNull();
  expect(marker!.y + marker!.height / 2).toBeGreaterThanOrEqual(glyph!.y - 2);
  expect(marker!.y + marker!.height / 2).toBeLessThanOrEqual(glyph!.y + glyph!.height + 2);
}

test('local full-text search opens the chosen duplicate from Library and from the reader', async ({ page, baseURL }, info) => {
  const theme = info.project.name === 'dev' ? 'dark' : 'light';
  await page.emulateMedia({ colorScheme: theme });
  await page.goto('/');
  const upload = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/papers/upload');
  await page.getByTestId('rd-upload-file').setInputFiles({ name: 'search.pdf', mimeType: 'application/pdf', buffer: await repeatedTextPdf() });
  const result = await upload;
  expect(result.ok()).toBe(true);
  const { paperId } = await result.json() as { paperId: string };
  const { port } = hostPort(baseURL!);
  const headers = { 'X-SP-Token': await apiToken(baseURL!) };
  try {
    // The saved position must not override the explicit search selection on first render.
    expect((await rawRequest(port, '/api/papers/' + paperId + '/position', {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 2, mode: 'page-width', zoom: 1, top: 0 }),
    })).status).toBe(204);
    const libraryHits = await search(page, 'lib');
    await expect(libraryHits.last()).toContainText('Local search sample');
    await libraryHits.last().click();
    await expect(page).toHaveURL(new RegExp('/paper/' + paperId + '$'));
    await expect(page.getByTestId('rd-reader')).toHaveAttribute('data-theme-choice', theme);
    await expectOccurrence(page, 'Second');

    await page.getByTestId('rd-text-search-toggle').click();
    await (await search(page, 'rd')).first().click();
    await expectOccurrence(page, 'First');

    await page.getByTestId('rd-text-search-toggle').click();
    const input = page.getByTestId('rd-text-search-input');
    await input.fill('point-to-point registration');
    await input.press('Enter');
    await expect(page.getByTestId('rd-text-search-hit')).toHaveCount(1);
    const otherPaper = page.getByTestId('rd-library-text-search-hit')
      .filter({ has: page.locator('strong', { hasText: SEED_TITLE }) });
    await otherPaper.first().click();
    await expect(page.getByTestId('paper-title')).toHaveText(SEED_TITLE);
    await expect(pdfPage(page, 1).getByTestId('rd-search-hit')).toBeAttached();
  } finally {
    expect((await rawRequest(port, '/api/papers/' + paperId, { method: 'DELETE', headers })).status).toBe(204);
  }
});
