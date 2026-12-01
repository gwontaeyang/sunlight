import { expect, test } from '@playwright/test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { buildSyntheticM2Pdf } from '../scripts/lib/syntheticPdf';
import { openPanelTab, openPaper, pdfPage } from './actions';
import { apiToken, hostPort, rawRequest, realJson, SEED_M2_PAPER_ID, SEED_M2_TITLE, SEED_LINKS_PAPER_ID, SEED_LINKS_TITLE } from './helpers';

// Keep the M2 seed's exact definition/caption coordinates and real server structure. Add PDF
// GoTo annotations on two source pages; the last one isn't rendered when the equation list opens.
async function pdfWithMentions() {
  const doc = await PDFDocument.load(await buildSyntheticM2Pdf());
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.getPages()[0]!;
  while (doc.getPageCount() < 12) doc.addPage([612, 792]);
  const last = doc.getPages()[11]!;
  const ctx = doc.context;
  const link = (page: typeof first, y: number, label: string, dest: string) => {
    page.drawText(label, { x: 72, y, size: 12, font });
    page.node.addAnnot(ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [72, y - 2, 72 + font.widthOfTextAtSize(label, 12), y + 10],
      Border: [0, 0, 0], Dest: PDFName.of(dest),
    })));
  };
  link(first, 400, '(1)', 'equation.1.1');
  link(first, 360, '1', 'figure.1');
  link(first, 320, '1', 'Hfootnote.1');
  link(last, 170, '(1)', 'equation.1.1');
  doc.catalog.set(PDFName.of('Dests'), ctx.obj({
    'equation.1.1': [first.ref, 'XYZ', 72, 584, null],
    'figure.1': [first.ref, 'XYZ', 72, 548, null],
    'Hfootnote.1': [first.ref, 'XYZ', 72, 328, null],
  }));
  return Buffer.from(await doc.save());
}

test('a confirmed equation reveals its original text and jumps back to the far source link', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: info.project.name === 'dev' ? 'dark' : 'light' });
  const pdf = await pdfWithMentions();
  await page.route('**/api/papers/' + SEED_M2_PAPER_ID + '/pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdf }));
  await openPaper(page, { paperId: SEED_M2_PAPER_ID, title: SEED_M2_TITLE, timeoutMs: 15_000 });
  const source = pdfPage(page, 1).locator('.annotationLayer');
  const eq = source.locator('a[href$="equation.1.1"]');
  const fig = source.locator('a[href$="figure.1"]');
  const footnote = source.locator('a[href$="Hfootnote.1"]');
  const preview = page.getByRole('tooltip');
  await eq.focus();
  await expect(preview).toHaveAttribute('data-kind', 'equation');
  await expect(preview).toContainText('9.81');
  await expect(preview.getByTestId('pn-latex')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(eq).toBeFocused();
  await fig.hover();
  await expect(preview).toHaveAttribute('data-kind', 'figure');
  await expect(preview).toContainText('synthetic registration pipeline');
  await expect(preview.getByTestId('rd-link-preview-page')).toHaveAttribute('data-state', 'ready');
  await footnote.focus();
  await footnote.hover();
  await expect(preview).toHaveCount(0);

  await openPanelTab(page, 'equations', { timeoutMs: 10_000 });
  const row = page.getByTestId('pn-eq-item').first();
  await row.getByTestId('pn-eq-mentions').click();
  const hits = row.getByTestId('pn-eq-mention');
  await expect(hits).toHaveCount(2);
  await expect(hits.first()).toContainText('1쪽');
  await expect(hits.last()).toContainText('12쪽');
  await hits.last().click();
  const sourceAtEnd = pdfPage(page, 12).locator('.annotationLayer a[href$="equation.1.1"]');
  await expect(sourceAtEnd).toBeInViewport();
  const sourceBox = await sourceAtEnd.boundingBox();
  const flashed = await pdfPage(page, 12).locator('.sp-flash-part').first().boundingBox();
  expect(flashed).not.toBeNull();
  const center = flashed!.y + flashed!.height / 2;
  expect(center).toBeGreaterThanOrEqual(sourceBox!.y - 2);
  expect(center).toBeLessThanOrEqual(sourceBox!.y + sourceBox!.height + 2);
});

test('a bibliography link shows its entry in place and still opens the references panel', async ({ page }) => {
  await openPaper(page, { paperId: SEED_LINKS_PAPER_ID, title: SEED_LINKS_TITLE, timeoutMs: 15_000 });
  const cite = pdfPage(page, 1).locator('a[href$="cite.ref1"]');
  await cite.focus();
  await expect(page.getByRole('tooltip')).toHaveAttribute('data-kind', 'reference');
  await expect(page.getByRole('tooltip')).toContainText('Synthetic Reference');
  await cite.press('Enter');
  await expect(page.getByTestId('pn-tab-references')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('an uploaded PDF with a named figure destination previews its PDF page without an HTML index', async ({ page, baseURL }) => {
  await page.goto('/');
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/papers/upload');
  await page.getByTestId('rd-upload-file').setInputFiles({ name: 'mentions.pdf', mimeType: 'application/pdf', buffer: await pdfWithMentions() });
  const response = await saved;
  expect(response.ok()).toBe(true);
  const { paperId, existing } = await response.json() as { paperId: string; existing: boolean };
  expect(existing).toBe(false);
  try {
    const paper = await realJson<{ title: string }>(baseURL!, 'papers.get', { params: { id: paperId } });
    await openPaper(page, { paperId, title: paper.title, timeoutMs: 15_000 });
    await pdfPage(page, 1).locator('a[href$="figure.1"]').focus();
    const preview = page.getByRole('tooltip');
    await expect(preview).toHaveAttribute('data-kind', 'pdf');
    await expect(preview.getByTestId('rd-link-preview-page')).toHaveAttribute('data-state', 'ready');
    await expect(preview).toContainText('1쪽');
  } finally {
    const { port } = hostPort(baseURL!);
    expect((await rawRequest(port, '/api/papers/' + paperId, {
      method: 'DELETE', headers: { 'X-SP-Token': await apiToken(baseURL!) },
    })).status).toBe(204);
  }
});
