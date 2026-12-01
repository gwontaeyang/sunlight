import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { restore, snapshot, verify } from '../../../../scripts/lib/dataSnapshot';
import { startTestServer } from '../helpers/server';
import { tempDir } from '../helpers/tmp';

it('restores a RIS-only library without inventing paper files or losing bibliographic fields', async () => {
  const root = tempDir('sp-ris-backup-');
  const data = join(root, 'data');
  const out = join(root, 'snapshot');
  const target = join(root, 'restored');
  mkdirSync(target);
  const record = { title: 'Indoor Mapping', authors: ['R. Example'], year: 2024, doi: '10.1234/mapping', arxivId: null, arxivVersion: null };
  const server = await startTestServer({ env: 'test', dataDir: data });
  let paperId: string;
  try {
    const added = await server.req('/api/papers/import-ris', {
      method: 'POST', headers: { 'X-SP-Token': server.token, 'Content-Type': 'application/json' }, body: JSON.stringify(record),
    });
    expect(added.status).toBe(200);
    paperId = JSON.parse(added.text).paperId;
  } finally {
    await server.close();
  }
  await snapshot({ data, out });
  expect(await verify({ snapshot: out, seal: true })).toMatchObject({ ok: true, filesRows: 0, paperRows: 1, papersWithoutDir: 1 });
  expect(await restore({ snapshot: out, data: target })).toMatchObject({ ok: true });
  const reopened = await startTestServer({ env: 'test', dataDir: target });
  try {
    const response = await reopened.req('/api/papers/' + paperId, { headers: { 'X-SP-Token': reopened.token } });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toMatchObject({ ...record, id: paperId, source: 'ris', state: { readable: false } });
  } finally {
    await reopened.close();
  }
});
