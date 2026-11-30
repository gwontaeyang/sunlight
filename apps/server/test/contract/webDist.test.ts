import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { defaultWebDist } from '../../src/config';
import { webStatic } from '../../src/web';
import { tempDir } from '../helpers/tmp';

it('serves the production reader from an installation containing spaces, percent and Korean characters', async () => {
  const apps = join(tempDir(), '논문 Reader 100%', 'apps');
  const dist = join(apps, 'web', 'dist');
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<html><head></head><body>Reader</body></html>');
  const moduleUrl = pathToFileURL(join(apps, 'server', 'src', 'config.ts')).href;
  const app = new Hono().get('*', webStatic(defaultWebDist(moduleUrl), () => 'fixture'));
  const response = await app.request('/');
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('<body>Reader</body>');
});

it('maps a Windows module URL to a single drive and decoded components', () => {
  const url = 'file:///C:/논문%20Reader/apps/server/src/config.ts';
  expect(defaultWebDist(url, true)).toBe(String.raw`C:\논문 Reader\apps\web\dist`);
});
