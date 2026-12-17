import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from 'playwright';
import captures from './gallery-captures.json';

export const galleryDate = '2026-12-09T02:06:13.000Z';
export const galleryEmail = 'sam.rivera@cedar.example.test';
export const galleryContact = 'mira.chen@cedar.example.test';
export const galleryViewport = { width: 1440, height: 960 };
export const galleryTimezone = 'Asia/Kolkata';

const screenshotStyle = `
  *, *::before, *::after { animation: none !important; transition: none !important; }
`;

export async function captureGalleryFrame(page: Page, directory: string, name: string) {
  const frame = captures.find(candidate => candidate.capture === name);
  if (!frame) return;

  assert.deepEqual(page.viewportSize(), { width: frame.width, height: frame.height }, frame.file);
  const anchor = page.getByRole('heading', { name: frame.anchor, exact: true });
  await anchor.waitFor();
  await page.evaluate(async () => {
    for (const weight of [400, 500, 600]) {
      const faces = await document.fonts.load(`${weight} 16px Inter`);
      if (!faces.length) throw new Error('The bundled Inter font is missing');
    }
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

  const alerts = page.locator('.folio-workspace [role="alert"], dialog[open] [role="alert"]');
  assert.equal(await alerts.filter({ visible: true }).count(), 0, frame.file);
  assert.equal(await page.getByText(/^View unavailable:/).filter({ visible: true }).count(), 0, frame.file);
  assert.equal(await page.getByText(/^Loading (?:workspace|email capture|private email)/).filter({ visible: true }).count(), 0, frame.file);
  assert.equal(await page.locator('.authscreen').filter({ visible: true }).count(), 0, frame.file);
  const content = page.getByText(frame.content, { exact: true }).filter({ visible: true }).first();
  await content.waitFor();

  // Keep the populated outcome and a portion of its controls in the phone captures.
  if (frame.scroll === 'article') {
    await content.evaluate(element => {
      const article = element.closest('article');
      if (!article) throw new Error('Expected a populated article');
      article.scrollIntoView({ block: 'end', behavior: 'instant' });
    });
  } else if (frame.scroll === 'top') {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  } else {
    await anchor.evaluate((element, block) => {
      element.scrollIntoView({ block, behavior: 'instant' });
    }, frame.scroll === 'nearest' ? 'nearest' as const : 'start' as const);
  }

  // Refuse to export a frame if a non-fictional email is visible in the app.
  const body = await page.locator('body').innerText();
  const addresses = body.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [];
  assert(addresses.every(address => address.endsWith('.example.test') || address.endsWith('@example.test')), frame.file);

  await page.screenshot({
    path: join(directory, frame.file),
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    style: screenshotStyle,
  });
}
