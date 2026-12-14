// Renders public/icons/icon.svg to the PNG sizes the PWA manifest and iOS need.
// Uses the Playwright/Chromium already available in the dev environment.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// Resolved from the project, or from a globally installed Playwright.
const { chromium } = require('playwright');
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8');
const targets = [
  { file: 'icon-192.png', size: 192, pad: 0 },
  { file: 'icon-512.png', size: 512, pad: 0 },
  { file: 'apple-touch-icon.png', size: 180, pad: 0, square: true },
  { file: 'icon-maskable-512.png', size: 512, pad: 0.1, square: true },
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const t of targets) {
  const inner = Math.round(t.size * (1 - t.pad * 2));
  // Maskable/iOS icons must be full-bleed squares: paint the background colour behind.
  const html = `<html><body style="margin:0;background:${t.square ? '#130e1d' : 'transparent'};width:${t.size}px;height:${t.size}px;display:grid;place-items:center">
    <div style="width:${inner}px;height:${inner}px">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</div></body></html>`;
  await page.setViewportSize({ width: t.size, height: t.size });
  await page.setContent(html);
  await page.screenshot({ path: join(dir, t.file), omitBackground: !t.square });
  console.log('wrote', t.file);
}
await browser.close();
