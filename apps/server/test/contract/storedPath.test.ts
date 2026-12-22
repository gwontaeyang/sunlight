// files.relPath has one form on every OS: papers/<paperId>/<name> with '/'. path.relative and path.join gave '\' on
// Windows, and a restore refused such a backup. So every writer takes the path from storedPaperPath (paths.ts).
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { storedPaperPath } from '../../src/paths';
import { REPO_ROOT } from '../helpers/proc';
import { sourceFiles, stripComments } from '../helpers/sourceScan';

const SRC = join(REPO_ROOT, 'apps/server/src');
const files = sourceFiles(SRC).map((f) => ({ rel: relative(SRC, f).split(sep).join('/'), code: stripComments(readFileSync(f, 'utf8')) }));

describe('stored paper paths', () => {
  it("joins with '/' on every OS", () => {
    expect(storedPaperPath('p-1', 'paper.pdf')).toBe('papers/p-1/paper.pdf');
    expect(storedPaperPath('p-1', 'captures', 'c-1.png')).toBe('papers/p-1/captures/c-1.png');
  });

  it('no writer builds the path by hand', () => {
    // ingest/files.ts only declares recordFile and stores what it is given
    const writes = (code: string) => code.match(/\brecordFile\(|\binsert\(files\)/g)?.length ?? 0;
    const writers = files.filter((f) => writes(f.code) > 0 && f.rel !== 'ingest/files.ts');
    expect(writers.map((f) => f.rel).sort()).toEqual(['captures.ts', 'dev/seedFixture.ts', 'ingest/pipeline.ts', 'ingest/structureStore.ts', 'ingest/upload.ts']);
    for (const { rel, code } of writers) {
      const values = [...code.matchAll(/\b(?:relPath:|(?:const|let) relPath =)\s*([^\n;]*)/g)].map((m) => m[1]!);
      expect(values, rel).toHaveLength(writes(code));
      for (const v of values) expect(v, rel).toMatch(/^storedPaperPath\(/);
    }
  });
});
