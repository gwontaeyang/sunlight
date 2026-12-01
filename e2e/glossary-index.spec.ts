import { expect, test, type APIRequestContext } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import type { GlossaryTermDto } from '@study-paper/shared/contracts/api';
import { openPanelTab, openPaper, pdfPage } from './actions';
import { apiToken, dbCounts, routePath, SEED_M2_PAPER_ID, SEED_M2_TITLE } from './helpers';

async function upload(request: APIRequestContext, token: string, title: string) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(title);
  pdf.addPage([400, 200]).drawText(title, { x: 20, y: 90, size: 12 });
  const response = await request.post(routePath('papers.upload'), {
    headers: { 'X-SP-Token': token, 'Content-Type': 'application/pdf', 'X-SP-Filename': 'glossary-sample.pdf' },
    data: Buffer.from(await pdf.save()),
  });
  expect(response.ok()).toBe(true);
  const result = await response.json() as { paperId: string; existing: boolean };
  expect(result.existing).toBe(false);
  return result.paperId;
}

test('compares distinct saved meanings and opens the exact glossary entry in the other paper', async ({ page, request, baseURL }, info) => {
  const token = await apiToken(baseURL!);
  const headers = { 'X-SP-Token': token };
  const addedPapers: string[] = [];
  let seedTerm: GlossaryTermDto | undefined;
  const saveTerm = async (paperId: string, term: string, definitionKo: string): Promise<GlossaryTermDto> => {
    const response = await request.post(routePath('glossary.create', { id: paperId }), { headers, data: { term, definitionKo } });
    expect(response.ok()).toBe(true);
    return await response.json() as GlossaryTermDto;
  };
  const project = info.project.name === 'prod' ? 'prod' : 'dev';
  await page.emulateMedia({ colorScheme: project === 'prod' ? 'light' : 'dark' });
  try {
    const sourceTitle = 'Glossary index source';
    const targetTitle = 'Glossary index destination';
    const source = await upload(request, token, sourceTitle);
    addedPapers.push(source);
    const target = await upload(request, token, targetTitle);
    addedPapers.push(target);
    const first = await saveTerm(source, 'ZX ESKF', '현재 논문에서 적은 첫 번째 뜻.');
    await saveTerm(target, 'ZX ESKF2', '번호가 다른 별개의 용어.');
    const second = await saveTerm(target, 'zx   eskf', '센서 상태를 추정하는 필터.');
    const quote = 'The method runs at 10 Hz on a single CPU core.';
    seedTerm = await saveTerm(SEED_M2_PAPER_ID, 'ＺＸ ＥＳＫＦ', '이 논문에서는 한 주기의 처리 속도를 뜻한다. <q>' + quote + '</q>');
    expect(seedTerm.citations).toMatchObject([{ status: 'verbatim', position: { page: 2 } }]);

    const callsBefore = dbCounts(project).llm_calls;
    await openPaper(page, { paperId: source, title: sourceTitle, timeoutMs: 15_000 });
    await openPanelTab(page, 'glossary', { timeoutMs: 10_000 });
    const entry = (id: string) => page.locator('[data-testid="pn-glossary-item"][data-term-id="' + id + '"]');
    const lookup = page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === routePath('glossary.otherPapers', { id: first.id }));
    await entry(first.id).getByTestId('pn-glossary-other-toggle').press('Enter');
    expect((await lookup).status()).toBe(200);
    const matches = entry(first.id).getByTestId('pn-glossary-other-match');
    await expect(matches).toHaveCount(2);
    const uploaded = matches.filter({ hasText: targetTitle });
    const indexed = matches.filter({ hasText: SEED_M2_TITLE });
    await expect(uploaded).toContainText('센서 상태를 추정하는 필터.');
    await expect(uploaded).not.toContainText('번호가 다른 별개의 용어.');
    await expect(indexed).toContainText('한 주기의 처리 속도');
    await expect(indexed.getByTestId('pn-glossary-other-source')).toContainText(quote);
    const link = uploaded.getByTestId('pn-glossary-other-link');
    await expect(link).toHaveAttribute('href', '/paper/' + target + '?glossary=' + second.id);
    await link.press('Enter');
    await expect(page.getByTestId('paper-title')).toHaveText(targetTitle);
    await expect(page.getByTestId('pn-tab-glossary')).toHaveAttribute('aria-selected', 'true');
    await expect(entry(second.id)).toBeFocused();
    await expect(entry(second.id)).toBeInViewport();

    // Keep this shared seed's saved reading position intact. The glossary and PDF jumps run normally.
    await page.route('**' + routePath('papers.position', { id: SEED_M2_PAPER_ID }), route => route.fulfill({ status: 204 }));
    await entry(second.id).getByTestId('pn-glossary-other-toggle').click();
    const seedMatch = entry(second.id).getByTestId('pn-glossary-other-match').filter({ hasText: SEED_M2_TITLE });
    // The glossary is usable while its paper's PDF is loading, but the quote needs the destination viewer.
    let releasePdf!: () => void;
    const pdfGate = new Promise<void>(resolve => { releasePdf = resolve; });
    await page.route('**' + routePath('papers.pdf', { id: SEED_M2_PAPER_ID }), async route => {
      await pdfGate;
      await route.continue();
    });
    const chip = entry(seedTerm.id).getByTestId('sp-chip');
    try {
      await seedMatch.getByTestId('pn-glossary-other-link').press('Enter');
      await expect(page.getByTestId('paper-title')).toHaveText(SEED_M2_TITLE);
      await expect(entry(seedTerm.id)).toBeFocused();
      await expect(chip).toBeDisabled();
    } finally { releasePdf(); }
    await expect(chip).toHaveAttribute('data-status', 'verbatim');
    await chip.click();
    await expect(pdfPage(page, 2).getByTestId('citation-flash')).toHaveAttribute('data-flash-text', quote);
    expect(dbCounts(project).llm_calls).toBe(callsBefore);
  } finally {
    if (seedTerm) expect((await request.delete(routePath('glossary.delete', { id: seedTerm.id }), { headers })).status()).toBe(204);
    for (const id of addedPapers) expect((await request.delete(routePath('papers.delete', { id }), { headers })).status()).toBe(204);
  }
});
