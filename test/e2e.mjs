/**
 * Browser end-to-end tests for Canvas Studio.
 *
 * Run from the test/ directory after installing Playwright:
 *   npm install
 *   npx playwright install chromium
 *   npm test
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const SRC_DIR = path.resolve(fileURLToPath(new URL('../src/', import.meta.url)));
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/**
 * Tiny static file server rooted at src/. The app uses relative ESM imports
 * and cannot be loaded through file:// because of browser CORS rules.
 */
function startServer() {
  const server = http.createServer((request, response) => {
    let pathname;

    try {
      pathname = decodeURIComponent(
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname,
      );
    } catch {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Bad Request');
      return;
    }

    const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(SRC_DIR, relativePath);

    if (filePath !== SRC_DIR && !filePath.startsWith(`${SRC_DIR}${path.sep}`)) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }

    fs.readFile(filePath, (error, data) => {
      if (error) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
        return;
      }

      const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()]
        ?? 'application/octet-stream';

      response.writeHead(200, { 'Content-Type': contentType });
      response.end(data);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function pngDimensions(buffer) {
  assert.equal(
    buffer.subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
    'PNG signature',
  );

  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

const server = await startServer();
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}/`;

let browser;

try {
  browser = await chromium.launch({ headless: true });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto(BASE, { waitUntil: 'networkidle' });

  async function nonWhiteCount() {
    return page.evaluate(() => {
      const canvas = document.getElementById('canvas');
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;

      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) count += 1;
      }

      return count;
    });
  }

  async function pixel(px, py) {
    return page.evaluate(([x, y]) => {
      const canvas = document.getElementById('canvas');
      const data = canvas.getContext('2d').getImageData(x, y, 1, 1).data;
      return Array.from(data);
    }, [px, py]);
  }

  async function drawStroke(startLogical, endLogical, steps = 28) {
    const box = await page.locator('#canvas').boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Canvas must be visible');

    const canvas = await page.evaluate(() => ({
      width: document.getElementById('canvas').width,
      height: document.getElementById('canvas').height,
    }));

    const toScreen = (point) => ({
      x: box.x + (point.x / canvas.width) * box.width,
      y: box.y + (point.y / canvas.height) * box.height,
    });

    const start = toScreen(startLogical);
    const end = toScreen(endLogical);

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();

    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await page.mouse.move(
        start.x + (end.x - start.x) * t,
        start.y + (end.y - start.y) * t,
      );
    }

    await page.mouse.up();
    await page.waitForTimeout(120);
  }

  async function exportAndCheck(expectedWidth, expectedHeight) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-btn').click(),
    ]);

    const downloadPath = await download.path();
    const buffer = fs.readFileSync(downloadPath);
    const dimensions = pngDimensions(buffer);

    assert.equal(dimensions.width, expectedWidth, 'PNG width');
    assert.equal(dimensions.height, expectedHeight, 'PNG height');
    assert.ok(buffer.length > 1000, 'PNG should contain image data');

    return {
      name: download.suggestedFilename(),
      dimensions,
      size: buffer.length,
    };
  }

  /* ---------- Initial state ---------- */
  const initialInfo = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      width: canvas.width,
      height: canvas.height,
      cssWidth: canvas.getBoundingClientRect().width,
      cssHeight: canvas.getBoundingClientRect().height,
      docPill: document.getElementById('doc-size-pill').textContent,
      activePill: document.getElementById('active-layer-pill').textContent,
      undoDisabled: document.getElementById('undo-btn').disabled,
      redoDisabled: document.getElementById('redo-btn').disabled,
      history: document.getElementById('history-label').textContent,
      swatches: document.querySelectorAll('.color-swatch').length,
      layerRows: document.querySelectorAll('.layer-row').length,
      bodyOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

  console.log('initial', initialInfo);
  assert.equal(initialInfo.width, 1024);
  assert.equal(initialInfo.height, 1024);
  assert.equal(initialInfo.docPill, '1024 × 1024 px');
  assert.equal(initialInfo.activePill, '背景');
  assert.equal(initialInfo.undoDisabled, true);
  assert.equal(initialInfo.redoDisabled, true);
  assert.equal(initialInfo.swatches, 12);
  assert.equal(initialInfo.layerRows, 1);
  assert.ok(Math.abs(initialInfo.cssWidth - initialInfo.cssHeight) < 1, 'Canvas should stay square');
  assert.ok(initialInfo.cssWidth > 500, 'Canvas should use the available workspace');
  assert.equal(initialInfo.bodyOverflowX, 0);
  assert.equal(await nonWhiteCount(), 0, 'Initial canvas is white');

  /* ---------- Palette + brush drawing ---------- */
  await page.getByRole('button', { name: 'レッド' }).click();
  assert.equal(await page.locator('#current-color-label').textContent(), '#EF4444');
  assert.equal(await page.locator('.color-swatch.selected').count(), 1);
  assert.equal(
    await page.locator('.color-swatch.selected').getAttribute('aria-label'),
    'レッド',
  );

  // Arbitrary brush width through the slider, then a preset.
  await page.locator('#brush-size').evaluate((element) => {
    element.value = '7';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#brush-size-output').textContent(), '7 px');

  await page.locator('.chip-btn[data-size="16"]').click();
  assert.equal(await page.locator('#brush-size-output').textContent(), '16 px');

  await drawStroke({ x: 200, y: 220 }, { x: 700, y: 720 });

  const afterRed = await nonWhiteCount();
  console.log('after red stroke', afterRed);
  assert.ok(afterRed > 1000, 'Stroke should paint pixels');

  const centerPixel = await pixel(450, 470);
  console.log('center pixel', centerPixel);
  assert.ok(centerPixel[0] > 150 && centerPixel[1] < 120, 'Stroke should be red');

  const historyAfterStroke = await page.locator('#history-label').textContent();
  assert.match(historyAfterStroke, /ストローク \(16px\)/);
  assert.equal(await page.locator('#undo-btn').isDisabled(), false);
  assert.equal(await page.locator('#redo-btn').isDisabled(), true);

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await nonWhiteCount(), 0, 'Undo removes the stroke');
  assert.equal(await page.locator('#redo-btn').isDisabled(), false);

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.ok(await nonWhiteCount() > 1000, 'Redo restores the stroke');

  /* ---------- Custom color add/remove ---------- */
  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#00ff00';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });

  assert.equal(await page.locator('#current-color-label').textContent(), '#00FF00');
  assert.equal(await page.locator('#add-color-btn').isDisabled(), false);

  await page.locator('#add-color-btn').click();
  assert.equal(await page.locator('.color-swatch').count(), 13);
  assert.equal(await page.locator('#add-color-btn').isDisabled(), true);
  assert.equal(await page.locator('.swatch-remove').count(), 1);

  await page.locator('.swatch-remove').click();
  assert.equal(await page.locator('.color-swatch').count(), 12);

  /* ---------- Add layer, draw blue, hide background ---------- */
  await page.locator('#add-layer-btn').click();
  assert.equal(await page.locator('.layer-row').count(), 2);
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'レイヤー 1');
  assert.equal(
    await page.locator('#history-label').textContent(),
    '最後: レイヤーを追加: レイヤー 1',
  );

  await page.getByRole('button', { name: 'ブルー' }).click();
  await page.locator('.chip-btn[data-size="32"]').click();
  await drawStroke({ x: 850, y: 150 }, { x: 260, y: 850 }, 34);

  const withBlue = await nonWhiteCount();
  assert.ok(withBlue > afterRed, 'Blue stroke on the new layer adds pixels');

  await page.locator('.layer-row').nth(1).locator('[data-layer-action="visibility"]').click();
  await page.waitForTimeout(80);

  const blankPixel = await pixel(50, 50);
  assert.equal(blankPixel[3], 0, 'Hidden background leaves transparent pixels');
  assert.ok(await nonWhiteCount() > 0, 'Strokes on the visible top layer remain');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  const restoredBackgroundPixel = await pixel(50, 50);
  assert.equal(restoredBackgroundPixel[3], 255, 'Undo visibility restores background');
  assert.equal(restoredBackgroundPixel[0], 255, 'Background is white again');

  /* ---------- Layer opacity ---------- */
  const topOpacitySlider = page.locator('.layer-row').first().locator('.layer-opacity');
  await topOpacitySlider.focus();
  await topOpacitySlider.evaluate((element) => {
    element.value = '50';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(80);

  assert.match(await page.locator('#history-label').textContent(), /不透明度を変更/);
  assert.equal(
    await page.locator('.layer-row').first().locator('.opacity-value').textContent(),
    '50%',
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row').first().locator('.opacity-value').textContent(),
    '100%',
  );

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row').first().locator('.opacity-value').textContent(),
    '50%',
  );

  /* ---------- Rename layer ---------- */
  const activeNameInput = page.locator('.layer-row').first().locator('.layer-name');
  await activeNameInput.fill('スケッチ');
  await activeNameInput.press('Enter');
  await page.waitForTimeout(80);

  assert.equal(await page.locator('#active-layer-pill').textContent(), 'スケッチ');
  assert.match(await page.locator('#history-label').textContent(), /名前を変更/);

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'レイヤー 1');

  /* ---------- Clear active layer + undo ---------- */
  const beforeClear = await nonWhiteCount();
  await page.locator('#clear-layer-btn').click();
  await page.waitForTimeout(80);

  assert.match(await page.locator('#history-label').textContent(), /レイヤーを消去/);
  assert.ok(await nonWhiteCount() < beforeClear, 'Clear removes active-layer pixels');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await nonWhiteCount(), beforeClear, 'Undo clear restores pixels');

  /* ---------- Delete a non-active layer + undo ---------- */
  const rowNames = await page.$$eval('.layer-row', (rows) =>
    rows.map((row) => row.querySelector('.layer-name').value),
  );
  const backgroundIndex = rowNames.indexOf('背景');
  assert.ok(backgroundIndex >= 0, 'Background row exists');

  await page.locator('.layer-row').nth(backgroundIndex).locator('[data-layer-action="delete"]').click();
  assert.equal(await page.locator('.layer-row').count(), 1);
  assert.match(await page.locator('#history-label').textContent(), /レイヤーを削除/);

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('.layer-row').count(), 2);

  /* ---------- PNG export ---------- */
  const export1 = await exportAndCheck(1024, 1024);
  console.log('export 1', export1);

  /* ---------- Keyboard shortcut ---------- */
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(80);
  const historyAfterKeyboardUndo = await page.locator('#history-label').textContent();
  console.log('keyboard undo history', historyAfterKeyboardUndo);
  assert.ok(!historyAfterKeyboardUndo.startsWith('履歴なし'), 'Keyboard undo keeps history active');

  /* ---------- New arbitrary-size canvas ---------- */
  await page.locator('#canvas-width').fill('5000');
  await page.locator('#canvas-height').fill('800');
  await page.locator('#new-canvas-btn').click();
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), false);
  assert.match(await page.locator('#toast').textContent(), /範囲/);
  assert.equal(await page.locator('#canvas').evaluate((element) => element.width), 1024);

  await page.locator('#canvas-width').fill('1200');
  await page.locator('#canvas-height').fill('800');
  await page.locator('#new-canvas-btn').click();
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), true);
  assert.match(await page.locator('#dialog-description').textContent(), /1200 × 800 px/);

  await page.locator('#dialog-cancel').click();
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), false);
  assert.equal(await page.locator('#canvas').evaluate((element) => element.width), 1024);

  await page.locator('#new-canvas-btn').click();
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), true);
  await page.locator('#dialog-confirm').click();
  await page.waitForTimeout(120);

  const newDoc = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      width: canvas.width,
      height: canvas.height,
      pill: document.getElementById('doc-size-pill').textContent,
      rows: document.querySelectorAll('.layer-row').length,
      undoDisabled: document.getElementById('undo-btn').disabled,
      redoDisabled: document.getElementById('redo-btn').disabled,
      history: document.getElementById('history-label').textContent,
    };
  });

  console.log('new doc', newDoc);
  assert.equal(newDoc.width, 1200);
  assert.equal(newDoc.height, 800);
  assert.equal(newDoc.pill, '1200 × 800 px');
  assert.equal(newDoc.rows, 1);
  assert.equal(newDoc.undoDisabled, true);
  assert.equal(newDoc.redoDisabled, true);
  assert.equal(newDoc.history, '履歴なし');
  assert.equal(await nonWhiteCount(), 0, 'New canvas starts white');

  await drawStroke({ x: 100, y: 100 }, { x: 1000, y: 650 }, 32);
  assert.ok(await nonWhiteCount() > 1000, 'Drawing works on the resized canvas');
  assert.match(
    await page.locator('#history-label').textContent(),
    /ストローク \(32px\)/,
  );

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(80);
  assert.equal(await nonWhiteCount(), 0, 'Keyboard undo works on new canvas');

  await page.keyboard.press('Control+Shift+z');
  await page.waitForTimeout(80);
  assert.ok(await nonWhiteCount() > 1000, 'Keyboard redo works on new canvas');

  /* ---------- Eraser + undo/redo ---------- */
  const strokePointBeforeErase = await pixel(550, 375);
  assert.equal(strokePointBeforeErase[3], 255, 'Stroke point is opaque before erase');

  await page.locator('#tool-eraser').click();
  assert.equal(
    await page.locator('#tool-eraser').getAttribute('aria-pressed'),
    'true',
  );

  await drawStroke({ x: 550, y: 300 }, { x: 550, y: 450 }, 16);

  const strokePointAfterErase = await pixel(550, 375);
  assert.equal(strokePointAfterErase[3], 0, 'Eraser makes the painted point transparent');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  const strokePointAfterUndoErase = await pixel(550, 375);
  assert.equal(strokePointAfterUndoErase[3], 255, 'Undo eraser restores opacity');

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  const strokePointAfterRedoErase = await pixel(550, 375);
  assert.equal(strokePointAfterRedoErase[3], 0, 'Redo eraser erases again');

  await page.locator('#tool-brush').click();

  const export2 = await exportAndCheck(1200, 800);
  console.log('export 2', export2);

  /* ---------- Responsive layout ---------- */
  await page.setViewportSize({ width: 700, height: 900 });
  await page.waitForTimeout(120);

  const mobileInfo = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
    canvasWidth: document.getElementById('canvas').getBoundingClientRect().width,
    canvasHeight: document.getElementById('canvas').getBoundingClientRect().height,
  }));

  console.log('mobile', mobileInfo);
  assert.equal(mobileInfo.overflowX, 0, 'No horizontal overflow on mobile');
  assert.ok(
    mobileInfo.canvasWidth > 0 && mobileInfo.canvasHeight > 0,
    'Canvas visible on mobile',
  );

  assert.deepEqual(consoleErrors, [], 'No console errors');
  console.log('ALL TESTS PASSED');
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
