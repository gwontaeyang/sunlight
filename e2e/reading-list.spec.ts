import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { apiToken, hostPort, rawRequest, routePath } from './helpers';

async function uploadPaper(page: Page, title: string) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(title);
  pdf.addPage([200, 200]);
  const uploaded = page.waitForResponse(r => new URL(r.url()).pathname === routePath('papers.upload') && r.request().method() === 'POST');
  await page.getByTestId('rd-upload-file').setInputFiles({
    name: title + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  const response = await uploaded;
  expect(response.ok()).toBe(true);
  const { paperId, existing } = await response.json() as { paperId: string; existing: boolean };
  expect(existing).toBe(false);
  return paperId;
}

test('Library combines a topic and a reading status and restores saved tags and status after reload', async ({ page, baseURL }, info) => {
  await page.emulateMedia({ colorScheme: info.project.name === 'dev' ? 'dark' : 'light' });
  await page.goto('/');
  const ids: string[] = [];
  const tag = '센서 융합';
  const rows = page.getByTestId('paper-row');
  const openTopics = page.getByTestId('lib-filter-tags-toggle');
  const topic = page.getByRole('checkbox', { name: tag, exact: true });
  const status = page.getByTestId('lib-filter-status');
  const reset = page.getByTestId('lib-filter-reset');
  const row = (id: string) => page.locator('[data-testid="paper-row"][data-paper-id="' + id + '"]');
  async function save(id: string, edit: () => Promise<unknown>) {
    const response = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === routePath('papers.patch', { id }));
    await edit();
    expect((await response).status()).toBe(200);
  }
  try {
    for (const title of ['Reading list sample A', 'Reading list sample B']) {
      const id = await uploadPaper(page, title);
      ids.push(id);
      await expect(row(id).getByTestId('paper-reading-status')).toContainText('읽을 예정');
      await row(id).getByTestId('paper-tag-input').fill(tag);
      await save(id, () => row(id).getByTestId('paper-tag-input').press('Enter'));
      await expect(row(id).getByTestId('paper-tag')).toContainText(tag);
    }
    const [first, second] = ids as [string, string];
    await save(first, () => row(first).getByTestId('paper-reading-select').selectOption('reading'));
    await page.reload();
    await openTopics.click();
    await topic.check();
    await expect(rows).toHaveCount(2);
    await status.selectOption('reading');
    await expect(rows).toHaveCount(1);
    await expect(row(first).getByTestId('paper-reading-status')).toContainText('읽는 중');

    // The write can finish after its row leaves the active filter.
    await save(first, () => row(first).getByTestId('paper-reading-select').selectOption('done'));
    await expect(rows).toHaveCount(0);
    await status.selectOption('done');
    await expect(row(first)).toBeVisible();
    await save(first, () => row(first).getByRole('button', { name: tag + ' 태그 삭제', exact: true }).click());
    await expect(rows).toHaveCount(0);
    await reset.click();
    await page.reload();
    await expect(row(first).getByTestId('paper-reading-status')).toContainText('읽음');
    await expect(row(first).getByTestId('paper-tag')).toHaveCount(0);
    const secondTag = '동역학';
    await row(first).getByTestId('paper-tag-input').fill(secondTag);
    await save(first, () => row(first).getByTestId('paper-tag-input').press('Enter'));
    await openTopics.click();
    await topic.check();
    await expect(rows).toHaveCount(1);
    await expect(row(second).getByTestId('paper-reading-status')).toContainText('읽을 예정');
    await page.getByRole('checkbox', { name: secondTag, exact: true }).check();
    await expect(rows).toHaveCount(2);
    await status.selectOption('done');
    await expect(rows).toHaveCount(1);
    await expect(row(first)).toBeVisible();
  } finally {
    const { port } = hostPort(baseURL!);
    const headers = { 'X-SP-Token': await apiToken(baseURL!) };
    for (const id of ids) {
      const response = await rawRequest(port, routePath('papers.delete', { id }), { method: 'DELETE', headers });
      expect(response.status).toBe(204);
    }
  }
});
