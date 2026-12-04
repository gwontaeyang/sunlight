import { describe, expect, it } from 'vitest';
import { assignBibtexKeys, BIBTEX_MAX_BYTES, BIBTEX_MAX_RECORDS, parseBibtex, serializeBibtex, type BibtexKeyPaper, type BibtexMetadata } from '../src/bibtex';

const sample = {
  id: 'paper-1', createdAt: 1, title: 'RGB-D Alignment', authors: ['Ana Díaz', 'M. Müller'], year: 2024,
  arxivId: '2401.00001', arxivVersion: 2, doi: '10.1234/test_grid',
};
const keyFor = (p: BibtexKeyPaper) => assignBibtexKeys([p]).get(p.id)!;
const empty: BibtexMetadata = { title: '', authors: [], year: null, doi: null, arxivId: null, arxivVersion: null };

describe('serializeBibtex', () => {
  it('writes one title-case-protected entry from stored metadata including an exact revision and a verbatim DOI', () => {
    expect(serializeBibtex(sample, keyFor(sample))).toBe([
      '@misc{diaz2024rgb,',
      '  title = {{RGB-D Alignment}},',
      String.raw`  author = {Ana D{\'i}az and M. M{\"u}ller},`,
      '  year = {2024},',
      '  eprint = {2401.00001v2},',
      '  archivePrefix = {arXiv},',
      '  doi = {10.1234/test_grid}',
      '}', '',
    ].join('\n'));
  });

  it('keeps literal TeX specials and unmatched braces safe in both titles and names', () => {
    const s = serializeBibtex({
      ...empty, title: 'X{%$&_#~^\\\r\nY', authors: ['Mu\u0308ller}, A. & B.'],
    }, 'k');
    expect(s).toBe([
      '@misc{k,',
      '  title = {{X\\textbraceleft{}\\%\\$\\&\\_\\#\\textasciitilde{}\\textasciicircum{}\\textbackslash{} Y}},',
      '  author = {M{\\"u}ller\\textbraceright{}, A. \\& B.}',
      '}', '',
    ].join('\n'));
  });

  it('uses classic BibTeX accents with case and canonically equivalent input; preserves other scripts and complex marks', () => {
    const original = { ...empty, title: 'ÉTUDE, façade, Čeněk, Ágnes, ắ, 한글', authors: ['García', 'Müller'] };
    const output = serializeBibtex(original, 'k');
    expect(output).toContain("title = {{{\\'E}TUDE, fa{\\c c}ade, {\\v C}en{\\v e}k, {\\'A}gnes, ắ, 한글}}");
    expect(output).toContain("author = {Garc{\\'i}a and M{\\\"u}ller}");
    expect(serializeBibtex({ ...original, title: original.title.normalize('NFD'), authors: original.authors.map(a => a.normalize('NFD')) }, 'k')).toBe(output);
  });

  it('keeps corporate names, the literal author "others", comma-form names and name order intact', () => {
    const s = serializeBibtex({ ...empty, authors: ['Research AND Development', '   ', 'Doe, Jr., J.', 'others'] }, 'k');
    expect(s).toContain('  author = {{Research AND Development} and Doe, Jr., J. and {others}}\n');
  });

  it('exports a title-only upload and an entirely empty record without invented metadata', () => {
    expect(serializeBibtex({ ...empty, title: '  데이터 분석 ' }, 'paper')).toBe('@misc{paper,\n  title = {{데이터 분석}}\n}\n');
    expect(serializeBibtex({ ...empty, doi: ' ', authors: [' '], arxivVersion: 3 }, 'paper')).toBe('@misc{paper,\n}\n');
  });

  it('exports independently available identifiers without inventing or duplicating a version', () => {
    expect(serializeBibtex({ ...empty, arxivId: 'hep-th/9901001' }, 'k')).toBe(
      '@misc{k,\n  eprint = {hep-th/9901001},\n  archivePrefix = {arXiv}\n}\n');
    expect(serializeBibtex({ ...empty, arxivId: '2401.00001v2', arxivVersion: 2 }, 'k')).toContain('eprint = {2401.00001v2},');
    expect(serializeBibtex({ ...empty, doi: '10.1234/b}ad' }, 'k')).toBe('@misc{k,\n  doi = {10.1234/b%7Dad}\n}\n');
  });

  it('rejects a caller-supplied key that could start a second entry', () => {
    expect(() => serializeBibtex(sample, 'a,}\n@misc{b')).toThrow();
  });
});

describe('assignBibtexKeys', () => {
  it('uses the first surname and title word, independently of accents or name order conventions', () => {
    expect(keyFor(sample)).toBe('diaz2024rgb');
    expect(keyFor({ ...sample, authors: ['Di\u0301az, Ana', 'Unrelated Name'] })).toBe('diaz2024rgb');
    expect(keyFor({ ...sample, authors: ['Anne de la Cruz'], year: null, title: 'Über SLAM' })).toBe('cruzuber');
    expect(keyFor({ ...sample, authors: ['Østergård, I.'], title: 'Étude' })).toBe('ostergard2024etude');
  });

  it('uses deterministic ASCII when no name or title has an ASCII spelling', () => {
    expect(keyFor({ ...sample, authors: ['연구자'], title: '측위', year: null })).toBe('paper');
    expect(keyFor({ ...sample, authors: [' '], title: '측위 (SLAM)' })).toBe('paper2024slam');
  });

  it('resolves 28 collisions by import order (id breaks ties) and ignores Library display order', () => {
    const papers = Array.from({ length: 28 }, (_, i) => ({ ...sample, id: String(i).padStart(2, '0') }));
    const keys = assignBibtexKeys(papers);
    expect(assignBibtexKeys([...papers].reverse())).toEqual(keys);
    expect([keys.get('00'), keys.get('01'), keys.get('26'), keys.get('27')]).toEqual([
      'diaz2024rgb', 'diaz2024rgba', 'diaz2024rgbz', 'diaz2024rgbaa',
    ]);
    expect(new Set(keys.values()).size).toBe(28);
    expect(assignBibtexKeys([{ ...papers[1]!, createdAt: 0 }, papers[0]!]).get('01')).toBe('diaz2024rgb');
  });

  it('avoids collisions between natural keys and generated suffixes in either import order', () => {
    const rows = [sample, { ...sample, id: 'paper-2' }, { ...sample, id: 'paper-3', title: 'RGBA' }];
    expect([...assignBibtexKeys(rows).values()]).toEqual(['diaz2024rgb', 'diaz2024rgba', 'diaz2024rgbaa']);
    const titles = [sample, { ...rows[2]!, createdAt: 2 }, { ...rows[1]!, createdAt: 3 }];
    expect([...assignBibtexKeys(titles).values()]).toEqual(['diaz2024rgb', 'diaz2024rgba', 'diaz2024rgbb']);
  });
});

describe('parseBibtex', () => {
  it('reads one entry: braced title, "Last, First and …" authors, year, and a URL-form DOI', () => {
    const bib = `@article{key2024,
  title = {{Two {Columns} Approach}},
  author = {Lee, Ann and Kim, Bo},
  year = {2024},
  doi = {https://doi.org/10.1234/Some%28X%29},
}`;
    expect(parseBibtex(bib)).toEqual([{ line: 1, title: 'Two Columns Approach', record: {
      title: 'Two Columns Approach', authors: ['Ann Lee', 'Bo Kim'], year: 2024,
      doi: '10.1234/some(x)', arxivId: null, arxivVersion: null } }]);
  });

  it('adopts an arXiv id only with explicit provenance', () => {
    const one = (body: string) => parseBibtex(`@misc{k,\n${body}\n}`)[0];
    // eprint + archivePrefix = arXiv, version carried through
    expect(one('title={T}, eprint={2209.15397v2}, archivePrefix={arXiv}')).toMatchObject({ record: { arxivId: '2209.15397', arxivVersion: 2 } });
    // an arXiv DOI promotes and keeps the DOI
    expect(one('title={T}, doi={10.48550/arXiv.2209.15397}')).toMatchObject({ record: { arxivId: '2209.15397', doi: '10.48550/arxiv.2209.15397' } });
    // an arxiv.org URL is validated by host
    expect(one('title={T}, url={https://arxiv.org/abs/2209.15397}')).toMatchObject({ record: { arxivId: '2209.15397' } });
    // a bare eprint without archivePrefix never promotes
    expect(one('title={T}, eprint={2209.15397}')).toMatchObject({ record: { arxivId: null, arxivVersion: null } });
    // a non-arXiv URL never promotes
    expect(one('title={T}, url={https://example.org/abs/2209.15397}')).toMatchObject({ record: { arxivId: null, doi: null } });
  });

  it('skips @comment/@string/@preamble and records a per-entry error without dropping the rest', () => {
    const bib = [
      '@comment{ a free note }',
      '@string{ acl = "ACL" }',
      '@preamble{ "\\newcommand{\\x}{y}" }',
      '@article{a, author = {No Title Person}}',
      '@article{b, title = {Has Title}, doi = {not a doi}}',
      '@inproceedings{c, title = {Good}, year = {2020}}',
    ].join('\n\n');
    const items = parseBibtex(bib);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ error: expect.stringMatching(/title/) });
    expect(items[1]).toMatchObject({ error: expect.stringMatching(/DOI/) });
    expect(items[2]).toMatchObject({ record: { title: 'Good', year: 2020, authors: [], doi: null, arxivId: null, arxivVersion: null } });
  });

  it('accepts a quote-delimited value and keeps a braced group author with "and"', () => {
    const item = parseBibtex('@misc{k, title = "A Survey", author = {{Barnes and Noble Labs}}}')[0];
    expect(item).toMatchObject({ record: { title: 'A Survey', authors: ['Barnes and Noble Labs'] } });
  });

  it('round-trips the local BibTeX export, escapes included', () => {
    const paper = { title: 'Mapping & Localization', authors: ['Ann Lee', 'Bo Kim'], year: 2023, arxivId: '2301.00003', arxivVersion: 2, doi: '10.1234/xyz' };
    const [item] = parseBibtex(serializeBibtex(paper, 'lee2023mapping'));
    expect(item).toMatchObject({ record: {
      title: 'Mapping & Localization', authors: ['Ann Lee', 'Bo Kim'], year: 2023,
      arxivId: '2301.00003', arxivVersion: 2, doi: '10.1234/xyz' } });
  });

  it('enforces the size and record limits and tolerates empty or junk input', () => {
    expect(parseBibtex('')).toEqual([]);
    expect(parseBibtex('just prose, no entries here')).toEqual([]);
    expect(() => parseBibtex('a'.repeat(BIBTEX_MAX_BYTES + 1))).toThrow(/MiB/);
    expect(() => parseBibtex('@misc{k, title = {X}}\n'.repeat(BIBTEX_MAX_RECORDS + 1))).toThrow(/2,000/);
  });
});
