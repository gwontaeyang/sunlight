// npm needs a literal semver in each manifest, including the root entry of lockfileVersion 3.
import { readFileSync, writeFileSync } from 'node:fs';

const pin = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').replace(/[\r\n]+$/, '');
if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(pin)) {
  throw new Error('Expected an exact Node.js version (major.minor.patch) in .nvmrc.');
}

for (const name of ['package.json', 'package-lock.json']) {
  const file = new URL('../' + name, import.meta.url);
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const root = name === 'package.json' ? manifest : manifest.packages[''];
  if (root.engines.node === pin) continue;
  root.engines.node = pin;
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}
