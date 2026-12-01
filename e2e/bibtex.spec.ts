import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { apiToken, hostPort, rawRequest, SEED_LINKS_TITLE, SEED_M2_TITLE } from './helpers';

test('Library and paper info share a cite key and export the edited BibTeX verbatim', async ({ page, context, baseURL }, info) => {
  await page.emulateMedia({ colorScheme: info.project.name === 'dev' ? 'dark' : 'light' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL!).origin });
  await page.goto('/');
  const row = (title: string) => page.getByTestId('paper-row').filter({ has: page.getByRole('link', { name: title, exact: true }) });
  const dialog = page.getByRole('dialog', { name: 'BibTeX 내보내기' });
  const preview = dialog.getByRole('textbox', { name: 'BibTeX 내용' });
  const trigger = row(SEED_M2_TITLE).getByRole('button', { name: 'BibTeX', exact: true });
  await trigger.press('Enter');
  await expect(preview).toHaveValue(/2301\.00004v1/);
  const original = await preview.inputValue();
  expect(original).toContain(SEED_M2_TITLE);
  const keyOf = (text: string) => /^@\w+\{([A-Za-z0-9_-]+),/m.exec(text)?.[1];
  const key = keyOf(original);
  expect(key).toBeTruthy();
  await preview.press('Escape');
  await expect(trigger).toBeFocused();

  // These two seed papers have the same author, year and first title word.
  await row(SEED_LINKS_TITLE).getByRole('button', { name: 'BibTeX', exact: true }).click();
  await expect(preview).toHaveValue(/2301\.00003v1/);
  const otherKey = keyOf(await preview.inputValue());
  expect(otherKey).toBeTruthy();
  expect(otherKey).not.toBe(key);
  await preview.press('Escape');

  await row(SEED_M2_TITLE).getByRole('link', { name: SEED_M2_TITLE, exact: true }).click();
  await page.getByTestId('rd-paper-info').click();
  await page.getByTestId('rd-paper-info-pop').getByRole('button', { name: 'BibTeX', exact: true }).click();
  await expect(preview).toHaveValue(original);
  const edited = original.replace(SEED_M2_TITLE, '수정한 제목: ICP');
  await preview.fill(edited);
  await dialog.getByRole('button', { name: '복사', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(edited);
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '.bib 저장', exact: true }).press('Enter');
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.bib$/i);
  expect(await download.failure()).toBeNull();
  expect(await readFile((await download.path())!, 'utf8')).toBe(edited);
  // Focus is on a button here. Escape belongs to the export dialog before the reader's shortcuts.
  await dialog.getByRole('button', { name: '.bib 저장', exact: true }).press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('rd-paper-info-pop').getByRole('button', { name: 'BibTeX', exact: true })).toBeFocused();
});

test('an upload with only a title can save an edited .bib when the clipboard is unavailable', async ({ page, baseURL }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined }); });
  await page.goto('/');
  const title = 'BibTeX upload sample';
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(title);
  pdf.addPage([200, 200]);
  const uploaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/papers/upload' && r.request().method() === 'POST');
  await page.getByTestId('rd-upload-file').setInputFiles({ name: 'bibtex-sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  const response = await uploaded;
  expect(response.ok()).toBe(true);
  const { paperId, existing } = await response.json() as { paperId: string; existing: boolean };
  expect(existing).toBe(false);
  try {
    const trigger = page.getByTestId('paper-row').filter({ has: page.getByRole('link', { name: title, exact: true }) }).getByRole('button', { name: 'BibTeX' });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'BibTeX 내보내기' });
    const preview = dialog.getByRole('textbox', { name: 'BibTeX 내용' });
    await expect(preview).toHaveValue(/BibTeX upload sample/);
    const original = await preview.inputValue();
    expect(original).not.toMatch(/^\s*(?:author|year|doi|eprint|archivePrefix)\s*=/im);
    const edited = original.replace(title, '수동 입력한 제목');
    await preview.fill(edited);
    await dialog.getByRole('button', { name: '복사', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('직접 복사');
    await expect(preview).toBeFocused();
    expect(await preview.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(edited);
    const pending = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '.bib 저장' }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(/\.bib$/i);
    expect(await download.failure()).toBeNull();
    expect(await readFile((await download.path())!, 'utf8')).toBe(edited);
    await preview.press('Escape');
    await trigger.click();
    await expect(preview).toHaveValue(original);
  } finally {
    const { port } = hostPort(baseURL!);
    const removed = await rawRequest(port, '/api/papers/' + paperId, { method: 'DELETE', headers: { 'X-SP-Token': await apiToken(baseURL!) } });
    expect(removed.status).toBe(204);
  }
});
