import { describe, expect, it } from 'vitest';
import { parseRis, RIS_MAX_BYTES, RIS_MAX_RECORDS, RisRecordSchema } from '../src/ris';

describe('RIS bibliographic records', () => {
  it('reads aliases, repeated authors, continued titles, dates and identifiers without importing attachments', () => {
    const input = ['\uFEFFTY  - JOUR', 'T1  - Two', '       columns', 'A1  - Lee, A.', 'A1  - Kim, B.',
      'Y1  - 2024/03/02', 'DO  - https://doi.org/10.1234/Some%28X%29', 'UR  - https://arxiv.org/abs/2209.15397v2',
      'L1  - file:///unrelated.pdf', 'L2  - https://arxiv.org/abs/2107.06829', 'ER  -'].join('\r\n');
    expect(parseRis(input)).toEqual([{ line: 1, title: 'Two columns', record: { title: 'Two columns', authors: ['Lee, A.', 'Kim, B.'],
      year: 2024, doi: '10.1234/some(x)', arxivId: '2209.15397', arxivVersion: 2 } }]);
  });
  it('keeps valid neighbors of malformed records with the original line numbers', () => {
    const input = 'TY  - GEN\nTI  - Missing end\nTY  - JOUR\nER  -\nTY  - JOUR\nTI  - Valid\nAN  - arXiv:cs/0112017v1\nER  -\n';
    const [a, b, c] = parseRis(input);
    expect(a).toMatchObject({ line: 1, error: expect.stringMatching(/ER/) });
    expect(b).toMatchObject({ line: 3, error: expect.stringMatching(/제목/) });
    expect(c).toMatchObject({ line: 5, record: { title: 'Valid', arxivId: 'cs/0112017', arxivVersion: 1, doi: null, authors: [], year: null } });
  });
  it('rejects conflicting editions and invalid DOI; ignores unrelated URLs and IDs', () => {
    const input = (fields: string) => parseRis('TY  - JOUR\nTI  - Methods\n' + fields + '\nER  -')[0];
    expect(input('UR  - https://arxiv.org/abs/2209.15397v2\nAN  - arXiv:2209.15397v3')).toHaveProperty('error');
    expect(input('DO  - not a DOI')).toHaveProperty('error');
    expect(input('UR  - https://example.org/pdf/2209.15397\nID  - local-id')).toMatchObject({ record: { arxivId: null, doi: null } });
    expect(input('DO  - 10.48550/arXiv.2209.15397')).toMatchObject({ record: { arxivId: '2209.15397' } });
  });
  it.each([
    ['ID', '2209.15397', null, null],
    ['AN', 'cs/0112017v1', null, null],
    ['UR', '2209.15397', null, null],
    ['UR', 'arXiv:2209.15397', null, null],
    ['UR', 'https://doi.org/10.48550/arXiv.2209.15397', null, '10.48550/arxiv.2209.15397'],
    ['UR', 'https://arxiv.org.example/abs/2209.15397', null, null],
    ['AN', 'arXiv: 2209.15397', '2209.15397', null],
    ['ID', 'https://arxiv.org/pdf/2209.15397.pdf', '2209.15397', null],
    ['ID', 'doi:10.48550/arXiv.2209.15397', '2209.15397', '10.48550/arxiv.2209.15397'],
    ['AN', '10.1234/local', null, '10.1234/local'],
  ])('keeps the identifier namespace of %s %s', (tag, value, arxivId, doi) => {
    const [item] = parseRis(['TY  - JOUR', 'TI  - Mapping', tag + '  - ' + value, 'ER  -'].join('\n'));
    expect(item).toMatchObject({ record: { arxivId, doi } });
  });
  it('bounds UTF-8 byte and record counts; validates a direct route payload', () => {
    expect(() => parseRis('한'.repeat(Math.floor(RIS_MAX_BYTES / 3) + 1))).toThrow(/MiB/);
    expect(() => parseRis('TY  - JOUR\nTI  - X\nER  -\n'.repeat(RIS_MAX_RECORDS + 1))).toThrow(/2,000/);
    expect(RisRecordSchema.safeParse({ title: 'Title', doi: null, authors: [], year: null, arxivId: null, arxivVersion: 2 }).success).toBe(false);
    expect(parseRis('')).toEqual([]);
    expect(parseRis('unrecognized text')[0]).toHaveProperty('error');
  });
});
