// Keep npm's engine floor in sync with the major of the development recommendation.
import { readFileSync, writeFileSync } from 'node:fs';
import { versionMajor } from './lib/nodeVersion.mjs';

const major = versionMajor(readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8'));
if (major === undefined) throw new Error('Expected a numeric Node.js release or major in .nvmrc.');
const engine = `>=${major}`;

for (const name of ['package.json', 'package-lock.json']) {
  const file = new URL('../' + name, import.meta.url);
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const root = name === 'package.json' ? manifest : manifest.packages[''];
  if (root.engines.node === engine) continue;
  root.engines.node = engine;
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}
