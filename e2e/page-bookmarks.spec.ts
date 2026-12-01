import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { openPaper, pdfPage } from './actions';
import { apiToken, hostPort, rawRequest } from './helpers';

test('a named bookmark survives reopening a PDF without an outline and jumps to the saved page', async ({ page, baseURL }) => {
  const title = 'Manual bookmark fixture';
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  for (const word of ['First', 'Second', 'Third']) {
    pdf.addPage([600, 820]).drawText(word, { x: 40, y: 700 });
  }
  await page.goto('/');
  const uploaded = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/papers/upload');
  await page.getByTestId('rd-upload-file').setInputFiles({ name: 'bookmarks.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  const response = await uploaded;
  expect(response.ok()).toBe(true);
  const { paperId } = await response.json() as { paperId: string };
  const pageNumber = page.getByTestId('rd-page-input');
  const goToPage = async (n: number) => {
    await pageNumber.fill(String(n));
    await pageNumber.press('Enter');
    await expect(pageNumber).toHaveValue(String(n));
  };
  const toggle = page.getByTestId('rd-bookmarks-toggle');
  const bookmark = page.getByTestId('rd-bookmark-jump').filter({ hasText: '다시 읽을 실험' });
  try {
    await openPaper(page, { paperId, title, timeoutMs: 15_000 });
    await goToPage(3);
    await toggle.click();
    await page.getByTestId('rd-bookmark-name').fill('다시 읽을 실험');
    await page.getByTestId('rd-bookmark-save').click();
    await expect(bookmark).toHaveAttribute('data-page', '3');
    await goToPage(1);
    await page.reload();
    await toggle.click();
    await goToPage(1);
    await expect(bookmark).toBeEnabled();
    await bookmark.press('Enter');
    await expect(pageNumber).toHaveValue('3');
    await expect(pdfPage(page, 3).getByText('Third', { exact: true })).toBeInViewport();
    await page.getByTestId('rd-bookmark-delete').click();
    await expect(bookmark).toHaveCount(0);
    await page.reload();
    await toggle.click();
    await expect(page.getByText('저장한 북마크가 없습니다.', { exact: true })).toBeVisible();
  } finally {
    const { port } = hostPort(baseURL!);
    const result = await rawRequest(port, '/api/papers/' + paperId, { method: 'DELETE', headers: { 'X-SP-Token': await apiToken(baseURL!) } });
    expect(result.status).toBe(204);
  }
});
