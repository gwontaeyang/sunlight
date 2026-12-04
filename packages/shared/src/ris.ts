import { z } from 'zod';
import { canonicalArxivId, canonicalDoi, parseArxivInput } from './bibliographicIds';

export const RIS_MAX_BYTES = 2 * 1024 * 1024;
export const RIS_MAX_RECORDS = 2_000;

const textField = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const RisRecordSchema = z.object({
  title: textField(4_000),
  authors: z.array(textField(512)).max(300),
  year: z.number().int().min(1).max(9999).nullable(),
  doi: z.string().max(2048).transform((s, ctx) => {
    const doi = canonicalDoi(s);
    if (doi) return doi;
    ctx.addIssue({ code: 'custom', message: '올바른 DOI를 입력해 주세요.' });
    return z.NEVER;
  }).nullable(),
  arxivId: z.string().max(300).refine(s => canonicalArxivId(s) === s).nullable(),
  arxivVersion: z.number().int().min(1).max(9999).nullable(),
}).strict().refine(r => r.arxivId !== null || r.arxivVersion === null);
export type RisRecord = z.infer<typeof RisRecordSchema>;
export type RisItem = { line: number; title: string } & ({ record: RisRecord; error?: never } | { record?: never; error: string });

interface Field { tag: string; parts: string[] }
const accepted = new Set(['TI', 'T1', 'CT', 'AU', 'A1', 'PY', 'Y1', 'DA', 'DO', 'AN', 'UR', 'ID']);
const firstYear = /^(\d{4})(?:$|[^\d])/;

function risArxivRef(tag: string, value: string, doi: string | null) {
  const arxivDoiPrefix = '10.48550/arxiv.';
  if (tag !== 'UR' && doi?.startsWith(arxivDoiPrefix)) return parseArxivInput(doi.slice(arxivDoiPrefix.length));
  // parseArxivInput validates the arxiv.org host and path. A URL field alone never identifies a bare number.
  if (/^https?:\/\//i.test(value)) return parseArxivInput(value);
  if ((tag === 'ID' || tag === 'AN') && /^arxiv:/i.test(value)) return parseArxivInput(value.slice(6).trim());
  return null;
}

function metadata(fields: Field[]): RisRecord {
  const values = new Map<string, string[]>();
  for (const { tag, parts } of fields) {
    const value = parts.join(' ').replace(/\s+/gu, ' ').trim();
    if (!value) continue;
    const list = values.get(tag) ?? [];
    list.push(value);
    values.set(tag, list);
  }
  const title = (values.get('TI') ?? values.get('T1') ?? values.get('CT'))?.[0];
  if (!title) throw new Error('논문 제목(TI 또는 T1)이 없습니다.');
  const authors = values.get('AU') ?? values.get('A1') ?? [];
  const date = (values.get('PY') ?? values.get('Y1') ?? values.get('DA'))?.[0];
  const year = date?.match(firstYear)?.[1];
  const dois = new Set<string>();
  const ids = new Set<string>();
  const versions = new Set<number>();
  for (const tag of ['DO', 'AN', 'UR', 'ID']) {
    for (const value of values.get(tag) ?? []) {
      const doi = canonicalDoi(value);
      if (doi) dois.add(doi);
      else if (tag === 'DO') throw new Error('DO 필드의 DOI 형식을 확인해 주세요.');
      const ref = risArxivRef(tag, value, doi);
      if (ref) {
        ids.add(ref.id);
        if (ref.version !== undefined) versions.add(ref.version);
      }
    }
  }
  if (dois.size > 1 || ids.size > 1 || versions.size > 1) throw new Error('한 항목 안의 논문 식별자 또는 판본이 서로 다릅니다.');
  const parsed = RisRecordSchema.safeParse({
    title, authors, year: year ? Number(year) : null, doi: [...dois][0] ?? null,
    arxivId: [...ids][0] ?? null, arxivVersion: [...versions][0] ?? null,
  });
  if (!parsed.success) throw new Error('제목, 저자 또는 식별자의 형식과 길이를 확인해 주세요.');
  return parsed.data;
}

/** Parse TY/ER records independently. Attachment and unknown tags never supply metadata or file paths. */
export function parseRis(text: string): RisItem[] {
  if (text.length > RIS_MAX_BYTES || new TextEncoder().encode(text).length > RIS_MAX_BYTES)
    throw new Error('RIS 파일은 2 MiB까지 열 수 있습니다.');
  const items: RisItem[] = [];
  let fields: Field[] = [];
  let current: Field | undefined;
  let start = 0;
  let hasType = false;
  function finish(error?: string) {
    if (items.length >= RIS_MAX_RECORDS) throw new Error('RIS 파일은 한 번에 2,000개 항목까지 열 수 있습니다.');
    const title = fields.find(f => f.tag === 'TI' || f.tag === 'T1' || f.tag === 'CT')?.parts.join(' ').trim().slice(0, 4_000) ?? '';
    try {
      if (error) throw new Error(error);
      const record = metadata(fields);
      items.push({ line: start, title: record.title, record });
    } catch (e) {
      items.push({ line: start, title, error: (e as Error).message });
    }
    start = 0; fields = []; current = undefined; hasType = false;
  }
  const lines = text.replace(/^\uFEFF/u, '').split(/\r\n?|\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const field = /^([A-Z][A-Z0-9]) {1,2}-[ \t]?(.*)$/u.exec(line);
    const tag = field?.[1];
    if (tag === 'TY' && start) finish(hasType ? '이전 항목에 끝 표시(ER)가 없습니다.' : '항목에 시작 표시(TY)가 없습니다.');
    if (!start) start = i + 1;
    if (tag === 'TY') { hasType = true; continue; }
    if (tag === 'ER') { finish(hasType ? undefined : '항목에 시작 표시(TY)가 없습니다.'); continue; }
    if (tag) {
      current = accepted.has(tag) ? { tag, parts: [field![2]!] } : undefined;
      if (current) fields.push(current);
    } else if (current) {
      current.parts.push(line.trim());
    }
  }
  if (start) finish(hasType ? '항목에 끝 표시(ER)가 없습니다.' : '항목에 시작 표시(TY)가 없습니다.');
  return items;
}
