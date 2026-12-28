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

function decodeBase64Url(value) {
  assert.equal(typeof value, 'string', 'Base64url binary must be a string');
  assert.ok(value.length > 0, 'Base64url binary must not be empty');
  assert.ok(!/[+/=]/.test(value), 'Base64url must not contain +, / or padding');
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/**
 * Parse PSD header and layer records sufficiently to verify layer retention:
 * names (Unicode luni when present), top-to-bottom order, bounds, opacity,
 * hidden flag, blend mode and RLE channel markers.
 */
function psdSummary(buffer) {
  assert.ok(buffer.length >= 26, 'PSD header must fit');
  assert.equal(buffer.subarray(0, 4).toString('latin1'), '8BPS', 'PSD signature');
  assert.equal(buffer.readUInt16BE(4), 1, 'PSD version');
  assert.equal(
    buffer.subarray(6, 12).toString('hex'),
    '000000000000',
    'PSD reserved bytes must be zero',
  );

  const channels = buffer.readUInt16BE(12);
  const height = buffer.readUInt32BE(14);
  const width = buffer.readUInt32BE(18);
  const depth = buffer.readUInt16BE(22);
  const colorMode = buffer.readUInt16BE(24);

  assert.deepEqual({ depth, colorMode }, { depth: 8, colorMode: 3 }, 'PSD RGB 8-bit header');

  let cursor = 26;

  // Color mode data section.
  cursor += 4 + buffer.readUInt32BE(cursor);
  // Image resources section.
  cursor += 4 + buffer.readUInt32BE(cursor);

  const layerMaskStart = cursor;
  const layerMaskLength = buffer.readUInt32BE(layerMaskStart);
  assert.ok(layerMaskLength > 0, 'PSD layer/mask section must not be empty');

  const layerInfoLengthPosition = layerMaskStart + 4;
  const layerInfoLength = buffer.readUInt32BE(layerInfoLengthPosition);
  const layerInfoStart = layerInfoLengthPosition + 4;
  const signedLayerCount = buffer.readInt16BE(layerInfoStart);
  const globalAlpha = signedLayerCount < 0;
  const layerCount = Math.abs(signedLayerCount);

  // The composite alpha channel and negative layer count are written together.
  assert.equal(channels, globalAlpha ? 4 : 3, 'PSD composite channel count follows transparency');

  const layers = [];
  let p = layerInfoStart + 2;

  for (let index = 0; index < layerCount; index += 1) {
    const top = buffer.readInt32BE(p);
    const left = buffer.readInt32BE(p + 4);
    const bottom = buffer.readInt32BE(p + 8);
    const right = buffer.readInt32BE(p + 12);
    p += 16;

    const channelCount = buffer.readUInt16BE(p);
    p += 2;
    const channelIds = [];
    const channelLengths = [];
    for (let channel = 0; channel < channelCount; channel += 1) {
      channelIds.push(buffer.readInt16BE(p));
      channelLengths.push(buffer.readUInt32BE(p + 2));
      p += 6;
    }

    assert.equal(buffer.subarray(p, p + 4).toString('latin1'), '8BIM', 'Layer blend signature');
    p += 4;
    const blendKey = buffer.subarray(p, p + 4).toString('latin1');
    p += 4;

    const opacity = buffer.readUInt8(p) / 255;
    const flags = buffer.readUInt8(p + 2);
    p += 4; // opacity, clipping, flags, filler

    const extraLength = buffer.readUInt32BE(p);
    p += 4;
    const extraStart = p;
    const extraEnd = extraStart + extraLength;

    // Layer mask section length and blending ranges section length (both empty).
    let extraCursor = extraStart;
    const maskDataLength = buffer.readUInt32BE(extraCursor);
    extraCursor += 4 + maskDataLength;
    const blendingRangesLength = buffer.readUInt32BE(extraCursor);
    extraCursor += 4 + blendingRangesLength;

    // Pascal fallback name, padded relative to its own start to four bytes.
    const pascalStart = extraCursor;
    const pascalLength = buffer.readUInt8(pascalStart);
    let name = buffer
      .subarray(pascalStart + 1, pascalStart + 1 + pascalLength)
      .toString('ascii');
    extraCursor = pascalStart + 1 + pascalLength;
    while ((extraCursor - pascalStart) % 4 !== 0) extraCursor += 1;

    // Additional layer information blocks, notably luni for Unicode names.
    while (extraCursor + 12 <= extraEnd) {
      const signature = buffer.subarray(extraCursor, extraCursor + 4).toString('latin1');
      assert.ok(signature === '8BIM' || signature === '8B64', 'Additional info signature');
      const key = buffer.subarray(extraCursor + 4, extraCursor + 8).toString('latin1');
      const blockLength = buffer.readUInt32BE(extraCursor + 8);
      const dataStart = extraCursor + 12;

      if (key === 'luni') {
        const characterCount = buffer.readUInt32BE(dataStart);
        assert.ok(characterCount * 2 <= blockLength - 4, 'Unicode layer name length');
        const characters = [];
        for (let character = 0; character < characterCount; character += 1) {
          characters.push(String.fromCharCode(buffer.readUInt16BE(dataStart + 4 + character * 2)));
        }
        name = characters.join('');
      }

      extraCursor += 12 + blockLength;
    }

    assert.equal(extraCursor, extraEnd, 'Layer extra data length');
    p = extraEnd;

    layers.push({
      name,
      top,
      left,
      bottom,
      right,
      opacity,
      hidden: (flags & 0x02) !== 0,
      blendKey,
      channelIds,
      channelLengths,
    });
  }

  // Layer channel image data is stored after all layer records.
  let channelDataCursor = p;
  for (const layer of layers) {
    for (const channelLength of layer.channelLengths) {
      assert.ok(channelLength >= 2, 'PSD layer channel must have a compression marker');
      assert.equal(buffer.readUInt16BE(channelDataCursor), 1, 'PSD layer channel uses RLE compression');
      channelDataCursor += channelLength;
    }
  }
  assert.ok(
    channelDataCursor <= layerInfoStart + layerInfoLength,
    'Layer channel data fits inside the layer info section',
  );

  const imageDataStart = layerMaskStart + 4 + layerMaskLength;
  assert.equal(
    buffer.readUInt16BE(imageDataStart),
    1,
    'PSD composite image uses RLE compression',
  );

  return {
    channels,
    width,
    height,
    globalAlpha,
    layers,
    layerCount,
    layerInfoLength,
    imageDataStart,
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

  async function drawDot(point, settle = 140) {
    const box = await page.locator('#canvas').boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Canvas must be visible');

    const canvas = await page.evaluate(() => ({
      width: document.getElementById('canvas').width,
      height: document.getElementById('canvas').height,
    }));

    const screen = {
      x: box.x + (point.x / canvas.width) * box.width,
      y: box.y + (point.y / canvas.height) * box.height,
    };

    await page.mouse.move(screen.x, screen.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(settle);
  }

  async function clickCanvas(point, settle = 200) {
    const box = await page.locator('#canvas').boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Canvas must be visible');

    const canvas = await page.evaluate(() => ({
      width: document.getElementById('canvas').width,
      height: document.getElementById('canvas').height,
    }));

    const screen = {
      x: box.x + (point.x / canvas.width) * box.width,
      y: box.y + (point.y / canvas.height) * box.height,
    };

    await page.mouse.move(screen.x, screen.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(settle);
  }

  async function lasso(corners, steps = 12) {
    const box = await page.locator('#canvas').boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Canvas must be visible');

    const canvas = await page.evaluate(() => ({
      width: document.getElementById('canvas').width,
      height: document.getElementById('canvas').height,
    }));

    const screen = corners.map((point) => ({
      x: box.x + (point.x / canvas.width) * box.width,
      y: box.y + (point.y / canvas.height) * box.height,
    }));

    await page.mouse.move(screen[0].x, screen[0].y);
    await page.mouse.down();

    for (let index = 1; index < screen.length; index += 1) {
      const start = screen[index - 1];
      const end = screen[index];
      for (let step = 1; step <= steps; step += 1) {
        const t = step / steps;
        await page.mouse.move(
          start.x + (end.x - start.x) * t,
          start.y + (end.y - start.y) * t,
        );
      }
    }

    await page.mouse.up();
    await page.waitForTimeout(240);
  }

  async function setBrush(size) {
    await page.locator('#brush-size').evaluate((element, value) => {
      element.value = String(value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }, size);
    await page.waitForTimeout(30);
  }

  async function setColorInput(rowSelector, selector, value) {
    const input = page.locator(rowSelector).locator(selector);
    await input.focus();
    await input.evaluate((element, next) => {
      element.value = next;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await page.waitForTimeout(100);
  }

  async function setRange(selector, value) {
    await page.locator(selector).evaluate((element, next) => {
      element.value = String(next);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await page.waitForTimeout(60);
  }

  async function drawEmbedStroke(startLogical, endLogical, steps = 20) {
    const box = await page.locator('#embed-host #canvas').boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Embedded canvas must be visible');

    const canvas = await page.locator('#embed-host #canvas').evaluate((element) => ({
      width: element.width,
      height: element.height,
    }));

    const start = {
      x: box.x + (startLogical.x / canvas.width) * box.width,
      y: box.y + (startLogical.y / canvas.height) * box.height,
    };
    const end = {
      x: box.x + (endLogical.x / canvas.width) * box.width,
      y: box.y + (endLogical.y / canvas.height) * box.height,
    };

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let index = 1; index <= steps; index += 1) {
      const t = index / steps;
      await page.mouse.move(
        start.x + (end.x - start.x) * t,
        start.y + (end.y - start.y) * t,
      );
    }
    await page.mouse.up();
    await page.waitForTimeout(160);
  }

  async function floatingGeometry(id) {
    return page.locator(`#${id}`).evaluate((element) => ({
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
      width: Number.parseFloat(element.style.width),
      height: Number.parseFloat(element.style.height),
    }));
  }

  async function dragWindowPart(id, partSelector, dx, dy) {
    const part = page.locator(`#${id} ${partSelector}`);
    const box = await part.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, `${id} ${partSelector} must be visible`);

    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    const steps = Math.max(4, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 40));

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    for (let index = 1; index <= steps; index += 1) {
      await page.mouse.move(startX + dx * (index / steps), startY + dy * (index / steps));
    }
    await page.mouse.up();
    await page.waitForTimeout(60);
  }

  function near(actual, expected, tolerance = 2, message = 'pixel') {
    assert.ok(
      Math.abs(actual - expected) <= tolerance,
      `${message}: got ${actual}, expected ${expected}`,
    );
  }

  async function pngPixelStats(buffer) {
    return page.evaluate(async (dataUrl) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0;
      let dark = 0;
      let nonWhite = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) nonWhite += 1;
        if (data[i] > 200 && data[i + 1] < 120 && data[i + 2] < 120) red += 1;
        if (data[i] < 90 && data[i + 1] < 90 && data[i + 2] < 90) dark += 1;
      }
      return { width: image.width, height: image.height, red, dark, nonWhite };
    }, `data:image/png;base64,${buffer.toString('base64')}`);
  }

  async function setControlValue(locator, value) {
    await locator.evaluate((element, nextValue) => {
      element.value = nextValue;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await page.waitForTimeout(60);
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

  async function exportPsdAndCheck(expectedWidth, expectedHeight) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-psd-btn').click(),
    ]);

    const buffer = fs.readFileSync(await download.path());
    const summary = psdSummary(buffer);
    assert.equal(summary.width, expectedWidth, 'PSD width');
    assert.equal(summary.height, expectedHeight, 'PSD height');
    assert.ok(buffer.length > 1000, 'PSD should contain layer and composite data');
    assert.equal(
      download.suggestedFilename(),
      `oekaki-${expectedWidth}x${expectedHeight}.psd`,
      'PSD download filename',
    );

    return { name: download.suggestedFilename(), summary, size: buffer.length };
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
  assert.equal(
    await page.locator('.layer-row').first().locator('.transparency-value').textContent(),
    '透明 50%',
    'Transparency is displayed as the complement of opacity',
  );

  // The 50% top layer blends its blue stroke with the white background.
  const halfOpacityPixel = await pixel(555, 500);
  near(halfOpacityPixel[0], 157, 4, '50% opacity blue red channel');
  near(halfOpacityPixel[1], 192, 4, '50% opacity blue green channel');
  near(halfOpacityPixel[2], 250, 4, '50% opacity blue blue channel');
  assert.equal(halfOpacityPixel[3], 255, 'The composite stays opaque over the background');

  async function thumbnailMaxAlpha() {
    return page.locator('.layer-row').first().locator('.layer-thumb').evaluate((element) => {
      const context = element.getContext('2d');
      if (!context) return 0;
      const data = context.getImageData(0, 0, element.width, element.height).data;
      let maximum = 0;
      for (let offset = 3; offset < data.length; offset += 4) {
        maximum = Math.max(maximum, data[offset]);
      }
      return maximum;
    });
  }

  const halfAlphaThumbnail = await thumbnailMaxAlpha();
  assert.ok(
    halfAlphaThumbnail >= 120 && halfAlphaThumbnail <= 130,
    `Thumbnail alpha reflects 50% opacity (got ${halfAlphaThumbnail})`,
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row').first().locator('.opacity-value').textContent(),
    '100%',
  );
  assert.equal(
    await page.locator('.layer-row').first().locator('.transparency-value').textContent(),
    '透明 0%',
  );
  assert.ok(
    (await thumbnailMaxAlpha()) >= 250,
    'The thumbnail is opaque again after undo',
  );

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row').first().locator('.opacity-value').textContent(),
    '50%',
  );
  assert.equal(
    await page.locator('.layer-row').first().locator('.transparency-value').textContent(),
    '透明 50%',
  );

  // At 0% opacity the layer disappears from the composite and thumbnail.
  await topOpacitySlider.focus();
  await topOpacitySlider.evaluate((element) => {
    element.value = '0';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row').first().locator('.transparency-value').textContent(),
    '透明 100%',
  );
  assert.deepEqual(
    await pixel(555, 500),
    [255, 255, 255, 255],
    'A fully transparent layer is not composited',
  );
  assert.equal(await thumbnailMaxAlpha(), 0, 'A fully transparent layer has a transparent thumbnail');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row').first().locator('.transparency-value').textContent(),
    '透明 50%',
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

  /* ---------- PSD export (layers retained) ---------- */
  const exportPsd1 = await exportPsdAndCheck(1024, 1024);
  console.log('psd export 1', {
    name: exportPsd1.name,
    size: exportPsd1.size,
    layerCount: exportPsd1.summary.layerCount,
    layers: exportPsd1.summary.layers.map(({ name, blendKey, opacity, hidden }) => ({
      name, blendKey, opacity, hidden,
    })),
  });
  assert.equal(exportPsd1.summary.channels, 3, 'Opaque composite uses three RGB channels');
  assert.equal(exportPsd1.summary.globalAlpha, false, 'Opaque composite has no global alpha channel');
  assert.equal(exportPsd1.summary.layerCount, 2, 'PSD keeps both stack layers');
  assert.deepEqual(
    exportPsd1.summary.layers.map(({ name }) => name),
    ['レイヤー 1', '背景'],
    'PSD records are ordered top-to-bottom',
  );
  assert.deepEqual(
    exportPsd1.summary.layers.map(({ blendKey }) => blendKey),
    ['norm', 'norm'],
    'PSD layer blend mode keys',
  );
  assert.deepEqual(
    exportPsd1.summary.layers.map(({ opacity }) => Math.round(opacity * 255)),
    [128, 255],
    'PSD preserves layer opacity values',
  );
  assert.deepEqual(
    exportPsd1.summary.layers.map(({ hidden }) => hidden),
    [false, false],
    'PSD preserves layer visibility flags',
  );
  for (const layer of exportPsd1.summary.layers) {
    assert.deepEqual(
      [layer.top, layer.left, layer.bottom, layer.right],
      [0, 0, 1024, 1024],
      'PSD layer bounds cover the native document',
    );
    assert.deepEqual(layer.channelIds, [-1, 0, 1, 2], 'PSD layer channel IDs');
    assert.ok(layer.channelLengths.every((length) => length > 2), 'PSD layer channel data lengths');
  }
  assert.match(
    await page.locator('#toast').textContent(),
    /oekaki-1024x1024\.psd を保存しました/,
    'PSD export success toast',
  );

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

  await drawStroke({ x: 350, y: 200 }, { x: 750, y: 550 }, 32);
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

  /* ---------- Layer blend modes ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(32);
  await drawStroke({ x: 300, y: 500 }, { x: 700, y: 500 }, 16);

  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(80);
  await page.getByRole('button', { name: 'イエロー' }).click();
  await drawStroke({ x: 300, y: 500 }, { x: 900, y: 500 }, 18);

  const blendSelect = page.locator('.layer-row.active .layer-blend');
  assert.equal(await blendSelect.locator('option').count(), 3);
  assert.deepEqual(
    await blendSelect.locator('option').allTextContents(),
    ['そのまま', '乗算', '減算'],
  );
  assert.deepEqual(await pixel(500, 500), [250, 204, 21, 255], 'Normal mode shows yellow');
  assert.deepEqual(await pixel(800, 500), [250, 204, 21, 255], 'Normal mode over white');

  await blendSelect.selectOption('multiply');
  await page.waitForTimeout(120);
  const multiplyPixel = await pixel(500, 500);
  near(multiplyPixel[0], 234);
  near(multiplyPixel[1], 55);
  near(multiplyPixel[2], 6);
  assert.equal(multiplyPixel[3], 255, 'Multiply remains opaque');
  assert.deepEqual(await pixel(800, 500), [250, 204, 21, 255], 'Multiply over white');
  assert.match(
    await page.locator('#history-label').textContent(),
    /合成モードを変更.*乗算/,
  );

  await blendSelect.selectOption('subtract');
  await page.waitForTimeout(120);
  const subtractPixel = await pixel(500, 500);
  near(subtractPixel[0], 0);
  near(subtractPixel[1], 0);
  near(subtractPixel[2], 47);
  assert.equal(subtractPixel[3], 255, 'Subtract remains opaque');
  const subtractWhitePixel = await pixel(800, 500);
  near(subtractWhitePixel[0], 5);
  near(subtractWhitePixel[1], 51);
  near(subtractWhitePixel[2], 234);
  assert.match(
    await page.locator('#history-label').textContent(),
    /合成モードを変更.*減算/,
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  const undoMultiplyPixel = await pixel(500, 500);
  near(undoMultiplyPixel[0], 234);
  near(undoMultiplyPixel[1], 55);
  near(undoMultiplyPixel[2], 6);
  assert.equal(await blendSelect.inputValue(), 'multiply', 'Undo blend mode');

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  const redoSubtractPixel = await pixel(500, 500);
  near(redoSubtractPixel[2], 47);
  assert.equal(await blendSelect.inputValue(), 'subtract', 'Redo blend mode');

  /* ---------- Fixed stroke color per layer ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);
  await page.getByRole('button', { name: 'レッド' }).click();
  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(80);

  const activeRow = page.locator('.layer-row.active');
  assert.equal(await activeRow.locator('.layer-lock-color').isChecked(), false);
  await activeRow.locator('.layer-lock-color').check();
  await page.waitForTimeout(100);
  assert.equal(await activeRow.locator('.layer-lock-color').isChecked(), true);
  assert.match(await page.locator('#stroke-rule').textContent(), /固定色 #111827/);
  assert.match(
    await page.locator('#history-label').textContent(),
    /ストローク色を固定/,
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await activeRow.locator('.layer-lock-color').isChecked(), false);
  assert.match(await page.locator('#stroke-rule').textContent(), /パレットの選択色 #EF4444/);
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await activeRow.locator('.layer-lock-color').isChecked(), true);

  await setBrush(24);
  await drawDot({ x: 500, y: 500 });
  assert.deepEqual(await pixel(500, 500), [17, 24, 39, 255], 'Fixed black stroke');

  await setColorInput('.layer-row.active', '.layer-fixed-color', '#00ff00');
  assert.match(await page.locator('#stroke-rule').textContent(), /固定色 #00FF00/);
  assert.match(await page.locator('#history-label').textContent(), /固定色を変更/);

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#stroke-rule').textContent(), /固定色 #111827/);
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#stroke-rule').textContent(), /固定色 #00FF00/);

  await page.getByRole('button', { name: 'ブルー' }).click();
  await drawDot({ x: 300, y: 400 });
  assert.deepEqual(
    await pixel(300, 400),
    [0, 255, 0, 255],
    'Locked layer ignores palette selection',
  );

  await activeRow.locator('.layer-lock-color').uncheck();
  await page.waitForTimeout(100);
  assert.match(await page.locator('#stroke-rule').textContent(), /パレットの選択色 #3B82F6/);
  await drawDot({ x: 700, y: 400 });
  assert.deepEqual(
    await pixel(700, 400),
    [59, 130, 246, 255],
    'Unlocked layer follows palette selection',
  );

  /* ---------- Lasso selection clips strokes ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.locator('#tool-lasso').click();
  assert.equal(await page.locator('#tool-lasso').getAttribute('aria-pressed'), 'true');
  await lasso([
    { x: 300, y: 300 },
    { x: 300, y: 700 },
    { x: 700, y: 700 },
    { x: 700, y: 300 },
  ]);
  assert.equal(
    await page.locator('#tool-brush').getAttribute('aria-pressed'),
    'true',
    'Lasso switches back to brush',
  );
  assert.match(
    await page.locator('#selection-status').textContent(),
    /選択範囲 \(背景\): 投げ縄/,
  );
  assert.match(
    await page.locator('#history-label').textContent(),
    /投げ縄で範囲選択/,
  );

  const tintedWhite = await pixel(500, 500);
  assert.equal(tintedWhite[0], 255);
  assert.ok(tintedWhite[1] > 220 && tintedWhite[2] > 220, 'Lasso overlay tints selected area');
  assert.deepEqual(await pixel(150, 500), [255, 255, 255, 255], 'Outside lasso unchanged');

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(12);
  await drawStroke({ x: 150, y: 500 }, { x: 850, y: 500 }, 28);

  assert.match(
    await page.locator('#history-label').textContent(),
    /ストローク.*選択範囲内/,
  );
  const lassoInsidePixel = await pixel(500, 500);
  assert.ok(
    lassoInsidePixel[0] > 180 && lassoInsidePixel[1] < 130 && lassoInsidePixel[2] < 130,
    'Stroke paints inside lasso',
  );
  assert.deepEqual(
    await pixel(150, 500),
    [255, 255, 255, 255],
    'Stroke is clipped outside lasso',
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.match(
    await page.locator('#history-label').textContent(),
    /投げ縄で範囲選択/,
    'Undo stroke reveals the selection command',
  );
  const undoneLassoPixel = await pixel(500, 500);
  assert.ok(undoneLassoPixel[1] > 210 && undoneLassoPixel[2] > 210, 'Undo removes clipped stroke');

  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#selection-status').textContent(), '選択範囲なし');
  assert.equal(await page.locator('#clear-selection-btn').isDisabled(), true);
  assert.deepEqual(
    await pixel(500, 500),
    [255, 255, 255, 255],
    'Clearing selection removes its overlay',
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.match(
    await page.locator('#selection-status').textContent(),
    /投げ縄/,
    'Undo clear restores lasso selection',
  );
  assert.ok((await pixel(500, 500))[1] > 220, 'Restored lasso overlay is visible');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#selection-status').textContent(), '選択範囲なし');

  await drawStroke({ x: 150, y: 250 }, { x: 450, y: 250 }, 18);
  assert.deepEqual(
    await pixel(300, 250),
    [239, 68, 68, 255],
    'Cleared selection allows strokes everywhere',
  );

  /* ---------- Color-range selection ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(128);
  await drawDot({ x: 500, y: 500 }, 180);
  await setBrush(20);

  await page.locator('#tool-color-select').click();
  await page.waitForTimeout(60);
  assert.equal(
    await page.locator('#color-boundary-row').evaluate((element) => element.hidden),
    false,
  );
  assert.equal(await page.locator('#color-boundary-output').textContent(), '24段階');

  await clickCanvas({ x: 500, y: 500 }, 300);
  assert.equal(await page.locator('#tool-brush').getAttribute('aria-pressed'), 'true');
  assert.equal(
    await page.locator('#color-boundary-row').evaluate((element) => element.hidden),
    true,
  );
  assert.match(
    await page.locator('#history-label').textContent(),
    /色範囲で選択/,
  );

  const status24 = await page.locator('#selection-status').textContent();
  const count24 = Number(status24.match(/\/ ([\d,]+) px/)?.[1].replace(/,/g, ''));
  assert.match(status24, /色範囲（境界線 24段階/);
  assert.ok(count24 > 10000 && count24 < 50000, 'Default threshold selects red blob');

  await page.getByRole('button', { name: 'ブルー' }).click();
  await drawStroke({ x: 100, y: 500 }, { x: 900, y: 500 }, 28);
  assert.deepEqual(
    await pixel(100, 500),
    [255, 255, 255, 255],
    'Color selection clips strokes outside the selected color region',
  );
  const blueInsidePixel = await pixel(500, 500);
  assert.ok(
    blueInsidePixel[2] > 180 && blueInsidePixel[0] < 130,
    'Stroke paints blue inside the color region',
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  const restoredRedPixel = await pixel(500, 500);
  assert.ok(
    restoredRedPixel[0] > 200 && restoredRedPixel[1] < 120,
    'Undo restores red blob under the selection overlay',
  );

  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#selection-status').textContent(), '選択範囲なし');
  assert.deepEqual(await pixel(100, 100), [255, 255, 255, 255]);
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.match(
    await page.locator('#selection-status').textContent(),
    /色範囲/,
    'Undo clear restores color selection',
  );
  assert.ok((await pixel(500, 500))[0] > 200, 'Restored color overlay is visible');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);

  // Threshold 1 only selects pixels that match the seed color exactly.
  await page.locator('#tool-color-select').click();
  await setRange('#color-boundary', 1);
  assert.equal(await page.locator('#color-boundary-output').textContent(), '1段階');
  await clickCanvas({ x: 500, y: 500 }, 300);
  const status1 = await page.locator('#selection-status').textContent();
  const count1 = Number(status1.match(/\/ ([\d,]+) px/)?.[1].replace(/,/g, ''));
  assert.match(status1, /色範囲（境界線 1段階/);
  assert.ok(count1 > 0 && count1 < count24, 'Threshold 1 selects only exact matching pixels');

  // Threshold 255 selects every opaque pixel of the composite.
  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(100);
  await page.locator('#tool-color-select').click();
  await setRange('#color-boundary', 255);
  await clickCanvas({ x: 500, y: 500 }, 300);
  const status255 = await page.locator('#selection-status').textContent();
  const count255 = Number(status255.match(/\/ ([\d,]+) px/)?.[1].replace(/,/g, ''));
  assert.equal(count255, 1024 * 1024, 'Threshold 255 selects the whole opaque composite');

  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(100);

  /* ---------- Selection-scoped image rotation (lasso) ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.locator('#tool-lasso').click();
  await lasso([
    { x: 300, y: 300 },
    { x: 300, y: 700 },
    { x: 700, y: 700 },
    { x: 700, y: 300 },
  ]);
  assert.equal(
    await page.locator('#rotate-selection-btn').isDisabled(),
    false,
    'Rotation is available when a selection exists',
  );

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(48);
  await drawDot({ x: 400, y: 400 }, 180);
  await page.getByRole('button', { name: 'ブルー' }).click();
  await setBrush(48);
  await drawDot({ x: 600, y: 600 }, 180);

  await page.locator('#selection-rotation').evaluate((element) => {
    element.value = '180';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#selection-rotation-output').textContent(), '180°');

  await page.locator('#rotate-selection-btn').click();
  await page.waitForTimeout(180);
  assert.match(
    await page.locator('#history-label').textContent(),
    /選択範囲の画像を回転/,
    'Selection pixel rotation is a history command',
  );

  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(140);
  assert.equal(
    await page.locator('#rotate-selection-btn').isDisabled(),
    true,
    'Rotation is disabled without a selection',
  );

  const movedLeftDot = await pixel(400, 400);
  assert.ok(
    movedLeftDot[2] > 180 && movedLeftDot[0] < 130,
    '180° rotation moves the blue dot to the left position',
  );
  const movedRightDot = await pixel(600, 600);
  assert.ok(
    movedRightDot[0] > 180 && movedRightDot[1] < 130,
    '180° rotation moves the red dot to the right position',
  );
  assert.deepEqual(
    await pixel(100, 100),
    [255, 255, 255, 255],
    'Selection rotation leaves pixels outside the selection unchanged',
  );

  // Undo clear -> undo rotation -> clear again, then verify the original dots.
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(140);

  const restoredLeftDot = await pixel(400, 400);
  assert.ok(
    restoredLeftDot[0] > 180 && restoredLeftDot[1] < 130,
    'Undo restores the red dot at the left position',
  );
  const restoredRightDot = await pixel(600, 600);
  assert.ok(
    restoredRightDot[2] > 180 && restoredRightDot[0] < 130,
    'Undo restores the blue dot at the right position',
  );

  /* ---------- Selection rotation clips pixels to the selection ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.locator('#tool-lasso').click();
  await lasso([
    { x: 300, y: 300 },
    { x: 300, y: 700 },
    { x: 700, y: 700 },
    { x: 700, y: 300 },
  ]);
  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(48);
  await drawDot({ x: 320, y: 320 }, 180);

  await page.locator('#selection-rotation').evaluate((element) => {
    element.value = '45';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#selection-rotation-output').textContent(), '45°');
  await page.locator('#rotate-selection-btn').click();
  await page.waitForTimeout(180);
  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(140);

  assert.deepEqual(
    await pixel(500, 246),
    [255, 255, 255, 255],
    'Rotated pixels landing outside the selection are discarded',
  );
  assert.equal(
    (await pixel(320, 320))[3],
    0,
    'Pixels vacated by the rotation become transparent inside the selection',
  );

  /* ---------- Selection rotation REDO ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.locator('#tool-lasso').click();
  await lasso([
    { x: 300, y: 300 },
    { x: 300, y: 700 },
    { x: 700, y: 700 },
    { x: 700, y: 300 },
  ]);
  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(48);
  await drawDot({ x: 400, y: 400 }, 180);

  await page.locator('#selection-rotation').evaluate((element) => {
    element.value = '180';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#rotate-selection-btn').click();
  await page.waitForTimeout(160);
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(160);
  assert.match(
    await page.locator('#history-label').textContent(),
    /選択範囲の画像を回転/,
    'REDO reapplies the selection rotation command',
  );
  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(140);

  const redoDot = await pixel(600, 600);
  assert.ok(
    redoDot[0] > 180 && redoDot[1] < 130,
    'REDO paints the rotated red dot at the destination position',
  );
  assert.deepEqual(
    await pixel(400, 400),
    [255, 255, 255, 255],
    'REDO clears the original position inside the rotated selection',
  );

  /* ---------- Selection-scoped image rotation (color range) ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(128);
  await drawDot({ x: 300, y: 300 }, 220);
  await setRange('#color-boundary', 255);
  await page.locator('#tool-color-select').click();
  await clickCanvas({ x: 300, y: 300 }, 300);
  assert.match(await page.locator('#selection-status').textContent(), /色範囲/);
  assert.equal(await page.locator('#rotate-selection-btn').isDisabled(), false);

  await page.locator('#selection-rotation').evaluate((element) => {
    element.value = '180';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#rotate-selection-btn').click();
  await page.waitForTimeout(220);
  assert.match(
    await page.locator('#history-label').textContent(),
    /選択範囲の画像を回転/,
    'Color-range pixel rotation is a history command',
  );

  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(140);
  const rotatedColorBlob = await pixel(724, 724);
  assert.ok(
    rotatedColorBlob[0] > 180 && rotatedColorBlob[1] < 130,
    'Color-range rotation moves the selected blob across the canvas',
  );
  assert.deepEqual(
    await pixel(300, 300),
    [255, 255, 255, 255],
    'The original color-range position is vacated',
  );

  /* ---------- Temporary editing-area rotation ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(32);
  await page.locator('#editing-rotation').evaluate((element) => {
    element.value = '90';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(80);

  assert.equal(await page.locator('#editing-rotation-output').textContent(), '90°');
  assert.equal(
    await page.locator('#reset-editing-rotation-btn').isDisabled(),
    false,
    'Reset is enabled for a non-zero view rotation',
  );
  const transform90 = await page.locator('#canvas').evaluate((element) => element.style.transform);
  assert.match(transform90, /rotate\(90deg\)/, 'Canvas view is rotated');
  assert.match(transform90, /scale\(/, 'The rotated view is fitted into the stage');

  // Drag a vertical line through the visual center. With a 90° view rotation
  // it must land on the native horizontal axis, not on the native vertical axis.
  const rotatedBox = await page.locator('#canvas').boundingBox();
  assert.ok(rotatedBox && rotatedBox.width > 0 && rotatedBox.height > 0);
  const viewCenterX = rotatedBox.x + rotatedBox.width / 2;
  const viewCenterY = rotatedBox.y + rotatedBox.height / 2;
  await page.mouse.move(viewCenterX, viewCenterY - 80);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(
      viewCenterX,
      viewCenterY - 80 + (160 * step) / 10,
    );
  }
  await page.mouse.up();
  await page.waitForTimeout(160);

  const rotatedStrokePixel = await pixel(450, 512);
  assert.ok(
    rotatedStrokePixel[0] > 180 && rotatedStrokePixel[1] < 130,
    'The rotated pointer mapping paints on the native horizontal axis',
  );
  assert.deepEqual(
    await pixel(512, 450),
    [255, 255, 255, 255],
    'The stroke does not appear on the native vertical axis',
  );

  await page.locator('#reset-editing-rotation-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#editing-rotation-output').textContent(), '0°');
  assert.equal(await page.locator('#reset-editing-rotation-btn').isDisabled(), true);
  assert.equal(
    await page.locator('#canvas').evaluate((element) => element.style.transform),
    '',
    'Reset removes the temporary CSS rotation',
  );
  assert.ok(
    (await pixel(450, 512))[0] > 180,
    'Resetting the view leaves the drawn pixels untouched',
  );

  // A non-right-angle view rotation still fits by scaling, and a new document
  // clears the temporary orientation.
  await page.locator('#editing-rotation').evaluate((element) => {
    element.value = '45';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(80);
  const transform45 = await page.locator('#canvas').evaluate((element) => element.style.transform);
  assert.match(transform45, /rotate\(45deg\) scale\(/);

  // A vertical visual drag at 45° maps to the native diagonal axis.
  const scaledBox = await page.locator('#canvas').boundingBox();
  assert.ok(scaledBox && scaledBox.width > 0 && scaledBox.height > 0);
  const scaledCenterX = scaledBox.x + scaledBox.width / 2;
  const scaledCenterY = scaledBox.y + scaledBox.height / 2;
  await page.mouse.move(scaledCenterX, scaledCenterY - 80);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(
      scaledCenterX,
      scaledCenterY - 80 + (160 * step) / 10,
    );
  }
  await page.mouse.up();
  await page.waitForTimeout(160);

  assert.ok(
    (await pixel(450, 450))[0] > 180,
    'At 45° the visual vertical drag lands on the native diagonal',
  );
  assert.deepEqual(
    await pixel(512, 450),
    [255, 255, 255, 255],
    'At 45° the visual vertical drag does not land on a native vertical line',
  );

  await page.locator('#new-canvas-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#dialog-confirm').click();
  await page.waitForTimeout(160);
  assert.equal(await page.locator('#editing-rotation-output').textContent(), '0°');
  assert.equal(await page.locator('#reset-editing-rotation-btn').isDisabled(), true);
  assert.equal(
    await page.locator('#canvas').evaluate((element) => element.style.transform),
    '',
    'A new document removes the temporary editing rotation',
  );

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

  /* ---------- Embeddable package API ---------- */
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.waitForTimeout(120);

  const embedInfo = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    window.__createCanvasStudio = createCanvasStudio;

    const host = document.createElement('div');
    host.id = 'embed-host';
    host.style.position = 'fixed';
    host.style.left = '280px';
    host.style.top = '48px';
    host.style.zIndex = '20';
    document.body.appendChild(host);

    const studio = createCanvasStudio({
      container: host,
      imageSize: { width: 480, height: 360 },
      widgetSize: { width: 800, height: 680 },
      profile: {
        layers: [
          { name: '黄の背景', blendMode: 'normal', fill: '#facc15' },
          {
            name: '赤の乗算',
            blendMode: 'multiply',
            strokeColorLocked: true,
            fixedColor: '#ef4444',
          },
          {
            name: '青の減算',
            blendMode: 'subtract',
            strokeColorLocked: false,
            fixedColor: '#111827',
            opacity: 0.8,
            visible: true,
          },
        ],
        activeLayer: '赤の乗算',
        palette: ['#111827', '#ef4444', '#3b82f6'],
        color: '#3b82f6',
        brushSize: 20,
        colorBoundary: 16,
        tool: 'brush',
      },
    });

    window.__embedStudio = studio;
    const shadow = host.shadowRoot;

    // The shadow-root stylesheets load asynchronously; wait before reading
    // computed layout from the embedded widget.
    const links = [...shadow.querySelectorAll('link[rel="stylesheet"]')];
    await Promise.all(links.map((link) => {
      if (link.sheet) return Promise.resolve();
      return new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    }));

    // Resolve the layout after the shadow stylesheets establish real sizes;
    // the floating manager initializes its windows from the layer's bounds.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));

    const canvas = shadow.getElementById('canvas');
    const layerRows = [...shadow.querySelectorAll('.layer-row')].map((row) => ({
      name: row.querySelector('.layer-name').value,
      blend: row.querySelector('.layer-blend').value,
      locked: row.querySelector('.layer-lock-color').checked,
      fixed: row.querySelector('.layer-fixed-color').value,
      active: row.classList.contains('active'),
    }));

    return {
      shadowMode: shadow.mode,
      hostWidth: host.style.width,
      hostHeight: host.style.height,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      docPill: shadow.getElementById('doc-size-pill').textContent,
      activePill: shadow.getElementById('active-layer-pill').textContent,
      strokeRule: shadow.getElementById('stroke-rule').textContent,
      brushInput: shadow.getElementById('brush-size').value,
      layerRows,
      swatches: shadow.querySelectorAll('.color-swatch').length,
      floatingWindowCount: shadow.querySelectorAll('.floating-window').length,
      floatingLayerPointerEvents: getComputedStyle(shadow.getElementById('floating-layer')).pointerEvents,
      floatingLayout: [...shadow.querySelectorAll('.floating-window')].map((windowElement) => ({
        id: windowElement.id,
        left: Number.parseFloat(windowElement.style.left),
        top: Number.parseFloat(windowElement.style.top),
        width: Number.parseFloat(windowElement.style.width),
        height: Number.parseFloat(windowElement.style.height),
      })),
      tabBarHidden: shadow.getElementById('tab-bar').hidden,
      tabListCount: shadow.querySelectorAll('.tab-item').length,
      tabAddDisabled: shadow.getElementById('tab-add-btn').disabled,
      profile: studio.getProfile(),
    };
  });

  assert.equal(embedInfo.shadowMode, 'open', 'Widget uses an open shadow root');
  assert.equal(embedInfo.hostWidth, '800px', 'widgetSize width is applied to container');
  assert.equal(embedInfo.hostHeight, '680px', 'widgetSize height is applied to container');
  assert.equal(embedInfo.canvasWidth, 480, 'Embedded image width');
  assert.equal(embedInfo.canvasHeight, 360, 'Embedded image height');
  assert.equal(embedInfo.docPill, '480 × 360 px');
  assert.equal(embedInfo.tabBarHidden, true, 'Library embedding ignores standalone tabs');
  assert.equal(embedInfo.tabListCount, 0, 'Embedded widget has no tab items');
  assert.equal(embedInfo.tabAddDisabled, true, 'Embedded widget disables tab creation');
  assert.equal(embedInfo.activePill, '赤の乗算');
  assert.match(embedInfo.strokeRule, /固定色 #EF4444/, 'Profile locks the active layer color');
  assert.equal(embedInfo.brushInput, '20');
  assert.equal(embedInfo.swatches, 3, 'Profile palette is mounted');
  assert.equal(embedInfo.floatingWindowCount, 3, 'Each input panel is a floating window');
  assert.equal(embedInfo.floatingLayerPointerEvents, 'none', 'Floating layer passes canvas pointer events through');
  assert.equal(embedInfo.floatingLayout[0].id, 'window-palette');
  assert.equal(embedInfo.floatingLayout[0].left, 16, 'Palette window starts inset from the left boundary');
  assert.equal(embedInfo.floatingLayout[0].top, 16, 'Palette window starts inset from the top boundary');
  assert.equal(embedInfo.floatingLayout[0].width, 360, 'Palette window default width');
  assert.equal(embedInfo.floatingLayout[1].id, 'window-tools');
  assert.equal(embedInfo.floatingLayout[1].left, 392, 'Narrow container puts tools beside palette');
  assert.equal(embedInfo.floatingLayout[1].width, 364, 'Narrow container caps each top-row window at half width');
  assert.equal(embedInfo.floatingLayout[1].top, 16, 'Tool window shares the top row');
  assert.equal(embedInfo.floatingLayout[2].id, 'window-layers');
  assert.equal(embedInfo.floatingLayout[2].left, 16, 'Layers window starts below the palette');
  assert.equal(embedInfo.floatingLayout[2].top, 398, 'Layers window starts below the palette');
  assert.ok(
    embedInfo.floatingLayout[2].top > embedInfo.floatingLayout[0].top,
    'Container width drives floating-window responsive layout',
  );

  assert.deepEqual(
    embedInfo.layerRows.map(({ name }) => name),
    ['青の減算', '赤の乗算', '黄の背景'],
    'Profile layer names appear top-to-bottom',
  );
  assert.deepEqual(
    embedInfo.layerRows.map(({ blend }) => blend),
    ['subtract', 'multiply', 'normal'],
    'Profile blend modes are initialized',
  );
  assert.deepEqual(
    embedInfo.layerRows.map(({ locked }) => locked),
    [false, true, false],
    'Profile fixed-color locks are initialized',
  );
  assert.deepEqual(
    embedInfo.layerRows.map(({ fixed }) => fixed),
    ['#111827', '#ef4444', '#111827'],
  );
  assert.deepEqual(embedInfo.layerRows.map(({ active }) => active), [false, true, false]);

  assert.deepEqual(embedInfo.profile.imageSize, { width: 480, height: 360 });
  assert.deepEqual(
    embedInfo.profile.layers.map(({ name, blendMode, strokeColorLocked, fixedColor }) => ({
      name,
      blendMode,
      strokeColorLocked,
      fixedColor,
    })),
    [
      { name: '黄の背景', blendMode: 'normal', strokeColorLocked: false, fixedColor: '#111827' },
      { name: '赤の乗算', blendMode: 'multiply', strokeColorLocked: true, fixedColor: '#ef4444' },
      { name: '青の減算', blendMode: 'subtract', strokeColorLocked: false, fixedColor: '#111827' },
    ],
  );
  assert.equal(embedInfo.profile.activeLayer, 1);
  assert.equal(embedInfo.profile.color, '#3b82f6');
  assert.equal(embedInfo.profile.brushSize, 20);
  assert.equal(embedInfo.profile.colorBoundary, 16);
  assert.equal(embedInfo.profile.tool, 'brush');

  await page.waitForTimeout(350);

  // The active profile layer is locked to red and multiplies the yellow base.
  await drawEmbedStroke({ x: 260, y: 300 }, { x: 400, y: 300 });
  const embedBytes = await page.evaluate(async () => {
    const studio = window.__embedStudio;
    const rgba = studio.exportRGBA();
    const offset = (300 * 480 + 300) * 4;
    const png = await studio.exportPNG();
    const psd = studio.exportPSD();
    const jsonText = await studio.exportJSON();
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const psdView = new DataView(psd.buffer, psd.byteOffset, psd.byteLength);
    const chunks = [];
    for (let position = 0; position < psd.byteLength; position += 8192) {
      chunks.push(String.fromCharCode(...psd.subarray(position, position + 8192)));
    }
    return {
      rgbaIsUint8Array: rgba instanceof Uint8Array,
      rgbaLength: rgba.byteLength,
      rgbaPixel: Array.from(rgba.slice(offset, offset + 4)),
      pngIsUint8Array: png instanceof Uint8Array,
      pngLength: png.byteLength,
      pngSignature: Array.from(png.slice(0, 8)),
      pngWidth: view.getUint32(16),
      pngHeight: view.getUint32(20),
      psdIsUint8Array: psd instanceof Uint8Array,
      psdLength: psd.byteLength,
      psdSignature: Array.from(psd.slice(0, 4)),
      psdChannels: psdView.getUint16(12),
      psdHeight: psdView.getUint32(14),
      psdWidth: psdView.getUint32(18),
      psdBase64: btoa(chunks.join('')),
      jsonText,
    };
  });

  assert.equal(embedBytes.rgbaIsUint8Array, true, 'exportRGBA returns Uint8Array');
  assert.equal(embedBytes.rgbaLength, 480 * 360 * 4, 'RGBA byte length');
  near(embedBytes.rgbaPixel[0], 234);
  near(embedBytes.rgbaPixel[1], 55);
  near(embedBytes.rgbaPixel[2], 6);
  assert.equal(embedBytes.rgbaPixel[3], 255, 'Profile multiply stroke is opaque');

  assert.equal(embedBytes.pngIsUint8Array, true, 'exportPNG resolves to Uint8Array');
  assert.ok(embedBytes.pngLength > 1000, 'PNG bytes contain image data');
  assert.deepEqual(
    embedBytes.pngSignature,
    [137, 80, 78, 71, 13, 10, 26, 10],
    'PNG signature in TypedArray',
  );
  assert.equal(embedBytes.pngWidth, 480, 'PNG bytes encode image width');
  assert.equal(embedBytes.pngHeight, 360, 'PNG bytes encode image height');

  assert.equal(embedBytes.psdIsUint8Array, true, 'exportPSD synchronously returns Uint8Array');
  assert.ok(embedBytes.psdLength > 1000, 'PSD bytes contain layer and composite data');
  assert.deepEqual(embedBytes.psdSignature, [56, 66, 80, 83], 'PSD signature in TypedArray');
  assert.equal(embedBytes.psdWidth, 480, 'PSD bytes encode image width');
  assert.equal(embedBytes.psdHeight, 360, 'PSD bytes encode image height');

  assert.equal(typeof embedBytes.jsonText, 'string', 'exportJSON resolves to a JSON string');
  const embedJson = JSON.parse(embedBytes.jsonText);
  assert.deepEqual(
    { width: embedJson.width, height: embedJson.height, layerCount: embedJson.layerCount },
    { width: 480, height: 360, layerCount: 3 },
    'JSON layer export header',
  );
  assert.equal(embedJson.layerOrder, 'bottom-to-top', 'JSON layer order contract');
  assert.equal(embedJson.binaryEncoding, 'base64url', 'JSON binary encoding contract');
  assert.deepEqual(
    embedJson.layers.map(({ name }) => name),
    ['黄の背景', '赤の乗算', '青の減算'],
    'JSON layers follow profile bottom-to-top order',
  );
  assert.deepEqual(
    embedJson.layers.map(({ kind }) => kind),
    ['paint', 'paint', 'paint'],
    'JSON layer kinds',
  );
  assert.deepEqual(
    embedJson.layers.map(({ blendMode }) => blendMode),
    ['normal', 'multiply', 'subtract'],
    'JSON layer blend modes',
  );
  assert.deepEqual(
    embedJson.layers.map(({ opacity }) => opacity),
    [1, 1, 0.8],
    'JSON layer opacity metadata',
  );
  assert.deepEqual(
    embedJson.layers.map(({ visible }) => visible),
    [true, true, true],
    'JSON layer visibility metadata',
  );

  for (let index = 0; index < embedJson.layers.length; index += 1) {
    const layerJson = embedJson.layers[index];
    assert.equal(layerJson.index, index, 'JSON layer index');
    assert.equal(layerJson.format, 'png', 'JSON layer format');
    const layerPng = decodeBase64Url(layerJson.binaryBase64Url);
    const layerDimensions = pngDimensions(layerPng);
    assert.equal(layerDimensions.width, 480, `JSON layer ${index} PNG width`);
    assert.equal(layerDimensions.height, 360, `JSON layer ${index} PNG height`);
  }

  const embedPsdSummary = psdSummary(Buffer.from(embedBytes.psdBase64, 'base64'));
  console.log('embedded PSD summary', {
    size: embedBytes.psdLength,
    channels: embedPsdSummary.channels,
    globalAlpha: embedPsdSummary.globalAlpha,
    layers: embedPsdSummary.layers.map(({ name, blendKey, opacity, hidden }) => ({
      name, blendKey, opacity, hidden,
    })),
  });
  assert.equal(embedPsdSummary.channels, 3, 'Opaque embedded composite uses RGB channels');
  assert.equal(embedPsdSummary.globalAlpha, false, 'Embedded composite has no global alpha channel');
  assert.equal(embedPsdSummary.layerCount, 3, 'PSD keeps all embedded layers');
  assert.deepEqual(
    embedPsdSummary.layers.map(({ name }) => name),
    ['青の減算', '赤の乗算', '黄の背景'],
    'PSD preserves Unicode layer names in top-to-bottom stack order',
  );
  assert.deepEqual(
    embedPsdSummary.layers.map(({ blendKey }) => blendKey),
    ['fsub', 'mul ', 'norm'],
    'PSD preserves subtract/multiply/normal blend modes',
  );
  assert.deepEqual(
    embedPsdSummary.layers.map(({ opacity }) => Math.round(opacity * 255)),
    [204, 255, 255],
    'PSD preserves embedded layer opacity',
  );
  assert.deepEqual(
    embedPsdSummary.layers.map(({ hidden }) => hidden),
    [false, false, false],
    'PSD preserves embedded visibility',
  );
  for (const layer of embedPsdSummary.layers) {
    assert.deepEqual(
      [layer.top, layer.left, layer.bottom, layer.right],
      [0, 0, 360, 480],
      'Embedded PSD layer bounds cover the native document',
    );
    assert.deepEqual(layer.channelIds, [-1, 0, 1, 2], 'Embedded PSD layer channel IDs');
    assert.ok(layer.channelLengths.every((length) => length > 2), 'Embedded PSD channel lengths');
  }

  const embedValidationErrors = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const probe = (options) => {
      try {
        createCanvasStudio(options);
        return null;
      } catch (error) {
        return `${error.name}: ${error.message}`;
      }
    };

    return {
      badImageSize: probe({
        container: 'body',
        imageSize: { width: 0, height: 360 },
        widgetSize: { width: 600, height: 500 },
      }),
      badWidgetSize: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        widgetSize: { width: 0, height: 500 },
      }),
      badBlendMode: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '描画', blendMode: 'screen' }] },
      }),
      badActiveLayer: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '描画' }], activeLayer: '存在しない' },
      }),
      badTextKind: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '文字', kind: 'image' }] },
      }),
      badTextPosition: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '文字', kind: 'text', text: { content: 'a', x: -1 } }] },
      }),
      badTextStyle: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '文字', kind: 'text', text: { style: { fontSize: 0 } } }] },
      }),
      duplicateContainer: probe({
        container: '#embed-host',
        imageSize: { width: 100, height: 100 },
      }),
    };
  });

  assert.match(embedValidationErrors.badImageSize, /RangeError/);
  assert.match(embedValidationErrors.badWidgetSize, /RangeError/);
  assert.match(embedValidationErrors.badBlendMode, /TypeError/);
  assert.match(embedValidationErrors.badActiveLayer, /RangeError/);
  assert.match(embedValidationErrors.badTextKind, /TypeError/);
  assert.match(embedValidationErrors.badTextPosition, /RangeError/);
  assert.match(embedValidationErrors.badTextStyle, /RangeError/);
  assert.match(embedValidationErrors.duplicateContainer, /already has an active/);

  // A second widget in another container stays independent; profile and size
  // are local to its shadow root.
  const secondEmbed = await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = 'embed-host-2';
    host.style.position = 'fixed';
    host.style.left = '820px';
    host.style.top = '20px';
    host.style.zIndex = '20';
    document.body.appendChild(host);

    const studio = window.__createCanvasStudio({
      container: host,
      imageSize: { width: 200, height: 160 },
      widgetSize: { width: 600, height: 520 },
      profile: {
        layers: [{ name: '青の背景', blendMode: 'normal', fill: '#3b82f6' }],
        activeLayer: 0,
        palette: ['#3b82f6'],
        color: '#3b82f6',
        brushSize: 5,
        colorBoundary: 24,
        tool: 'eraser',
      },
    });
    window.__embedStudio2 = studio;

    const shadow = host.shadowRoot;
    const canvas = shadow.getElementById('canvas');
    const rgba = studio.exportRGBA();
    const offset = (10 * 200 + 10) * 4;

    return {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      docPill: shadow.getElementById('doc-size-pill').textContent,
      activePill: shadow.getElementById('active-layer-pill').textContent,
      toolEraserPressed: shadow.getElementById('tool-eraser').getAttribute('aria-pressed'),
      toolBrushPressed: shadow.getElementById('tool-brush').getAttribute('aria-pressed'),
      brushInput: shadow.getElementById('brush-size').value,
      layerRows: shadow.querySelectorAll('.layer-row').length,
      rgbaIsUint8Array: rgba instanceof Uint8Array,
      rgbaLength: rgba.byteLength,
      rgbaPixel: Array.from(rgba.slice(offset, offset + 4)),
    };
  });

  assert.equal(secondEmbed.canvasWidth, 200);
  assert.equal(secondEmbed.canvasHeight, 160);
  assert.equal(secondEmbed.docPill, '200 × 160 px');
  assert.equal(secondEmbed.activePill, '青の背景');
  assert.equal(secondEmbed.toolEraserPressed, 'true');
  assert.equal(secondEmbed.toolBrushPressed, 'false');
  assert.equal(secondEmbed.brushInput, '5');
  assert.equal(secondEmbed.layerRows, 1);
  assert.equal(secondEmbed.rgbaIsUint8Array, true);
  assert.equal(secondEmbed.rgbaLength, 200 * 160 * 4);
  assert.deepEqual(secondEmbed.rgbaPixel, [59, 130, 246, 255]);

  const embedCleanup = await page.evaluate(() => {
    window.__embedStudio2.destroy();
    const host2 = document.getElementById('embed-host-2');
    const host2Children = host2.shadowRoot.children.length;
    const host2Width = host2.style.width;
    host2.remove();

    window.__embedStudio.destroy();
    const host1 = document.getElementById('embed-host');
    const host1Children = host1.shadowRoot.children.length;
    const host1Width = host1.style.width;
    host1.remove();

    return { host1Children, host1Width, host2Children, host2Width };
  });

  assert.equal(embedCleanup.host1Children, 0, 'Destroy clears the widget shadow root');
  assert.equal(embedCleanup.host2Children, 0, 'Destroy clears the second widget');
  assert.equal(embedCleanup.host1Width, '', 'Destroy restores the container style');
  assert.equal(embedCleanup.host2Width, '', 'Destroy restores the second container style');

  /* ---------- Embedded SVG text profile + export ---------- */
  const embedText = await page.evaluate(async () => {
    const host = document.createElement('div');
    host.id = 'embed-text-host';
    host.style.position = 'fixed';
    host.style.left = '120px';
    host.style.top = '90px';
    host.style.zIndex = '25';
    document.body.appendChild(host);

    const studio = window.__createCanvasStudio({
      container: host,
      imageSize: { width: 320, height: 240 },
      widgetSize: { width: 700, height: 560 },
      profile: {
        layers: [
          { name: '背景', blendMode: 'normal', fill: '#ffffff' },
          {
            name: '文字',
            kind: 'text',
            text: {
              content: 'ABC\nDEF',
              x: 80,
              y: 90,
              style: {
                fontFamily: 'sans-serif',
                fontSize: 60,
                fontWeight: 700,
                fontStyle: 'italic',
                fill: '#ef4444',
                stroke: '#111827',
                strokeWidth: 2,
                strokeLineJoin: 'round',
                strokeLineCap: 'round',
                letterSpacing: 4,
                lineHeight: 1.2,
                textDecoration: 'underline line-through',
                textAnchor: 'start',
                dominantBaseline: 'middle',
                opacity: 0.8,
              },
            },
          },
        ],
        activeLayer: '文字',
      },
    });
    window.__embedTextStudio = studio;

    const profile = studio.getProfile();
    const rgba = studio.exportRGBA();
    let rgbaRed = 0;
    let rgbaDark = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] > 200 && rgba[i + 1] < 120 && rgba[i + 2] < 120) rgbaRed += 1;
      if (rgba[i] < 90 && rgba[i + 1] < 90 && rgba[i + 2] < 90) rgbaDark += 1;
    }

    const png = await studio.exportPNG();
    const url = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pngData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let pngRed = 0;
    let pngDark = 0;
    for (let i = 0; i < pngData.length; i += 4) {
      if (pngData[i] > 200 && pngData[i + 1] < 120 && pngData[i + 2] < 120) pngRed += 1;
      if (pngData[i] < 90 && pngData[i + 1] < 90 && pngData[i + 2] < 90) pngDark += 1;
    }
    URL.revokeObjectURL(url);

    const jsonText = await studio.exportJSON();
    const jsonLayers = JSON.parse(jsonText).layers;
    const jsonTextLayer = jsonLayers.find((layer) => layer.kind === 'text');
    if (!jsonTextLayer) throw new Error('JSON export contains the text layer');
    if (jsonTextLayer.format !== 'png') throw new Error('JSON text layer format must be png');
    if (/[+/=]/.test(jsonTextLayer.binaryBase64Url)) {
      throw new Error('JSON text layer uses unpadded base64url');
    }
    let jsonTextBase64 = jsonTextLayer.binaryBase64Url.replace(/-/g, '+').replace(/_/g, '/');
    jsonTextBase64 += '='.repeat((4 - (jsonTextBase64.length % 4)) % 4);
    const jsonTextBinary = atob(jsonTextBase64);
    const jsonTextBytes = new Uint8Array(jsonTextBinary.length);
    for (let index = 0; index < jsonTextBinary.length; index += 1) {
      jsonTextBytes[index] = jsonTextBinary.charCodeAt(index);
    }
    const jsonTextUrl = URL.createObjectURL(new Blob([jsonTextBytes], { type: 'image/png' }));
    const jsonTextImage = new Image();
    jsonTextImage.src = jsonTextUrl;
    await jsonTextImage.decode();
    const jsonTextCanvas = document.createElement('canvas');
    jsonTextCanvas.width = jsonTextImage.width;
    jsonTextCanvas.height = jsonTextImage.height;
    const jsonTextContext = jsonTextCanvas.getContext('2d');
    jsonTextContext.drawImage(jsonTextImage, 0, 0);
    const jsonTextData = jsonTextContext.getImageData(0, 0, jsonTextImage.width, jsonTextImage.height).data;
    let jsonTextRed = 0;
    let jsonTextDark = 0;
    for (let index = 0; index < jsonTextData.length; index += 4) {
      if (jsonTextData[index] > 200 && jsonTextData[index + 1] < 120 && jsonTextData[index + 2] < 120) jsonTextRed += 1;
      if (jsonTextData[index] < 90 && jsonTextData[index + 1] < 90 && jsonTextData[index + 2] < 90) jsonTextDark += 1;
    }
    URL.revokeObjectURL(jsonTextUrl);

    const shadow = host.shadowRoot;
    const textLayer = profile.layers.find((layer) => layer.kind === 'text');
    return {
      svg: textLayer.svg,
      svgMarkup: {
        isSvg: textLayer.svg.startsWith('<svg '),
        hasText: textLayer.svg.includes('<text '),
        hasTspans: (textLayer.svg.match(/<tspan /g) ?? []).length === 2,
        hasLineHeightDy: textLayer.svg.includes('dy="72"'),
        hasCssStyle:
          textLayer.svg.includes('font-family:sans-serif')
          && textLayer.svg.includes('font-size:60px')
          && textLayer.svg.includes('fill:#ef4444')
          && textLayer.svg.includes('stroke:#111827')
          && textLayer.svg.includes('stroke-width:2px')
          && textLayer.svg.includes('font-style:italic')
          && textLayer.svg.includes('stroke-linejoin:round')
          && textLayer.svg.includes('stroke-linecap:round')
          && textLayer.svg.includes('letter-spacing:4px')
          && textLayer.svg.includes('line-height:1.2')
          && textLayer.svg.includes('opacity:0.8')
          && textLayer.svg.includes('text-decoration:underline line-through')
          && textLayer.svg.includes('text-anchor:start')
          && textLayer.svg.includes('dominant-baseline:middle')
          && textLayer.svg.includes('dominant-baseline="middle"'),
      },
      textModel: textLayer.text,
      rgbaIsUint8Array: rgba instanceof Uint8Array,
      rgbaLength: rgba.byteLength,
      rgbaRed,
      rgbaDark,
      pngIsUint8Array: png instanceof Uint8Array,
      pngLength: png.byteLength,
      pngWidth: image.width,
      pngHeight: image.height,
      pngRed,
      pngDark,
      jsonText,
      jsonTextRed,
      jsonTextDark,
      activePill: shadow.getElementById('active-layer-pill').textContent,
      controlsHidden: shadow.getElementById('text-controls').hidden,
      contentInput: shadow.getElementById('text-content').value,
      xInput: shadow.getElementById('text-x').value,
      yInput: shadow.getElementById('text-y').value,
      fillInput: shadow.getElementById('text-fill').value,
      fontSizeInput: shadow.getElementById('text-font-size').value,
      fontWeightInput: shadow.getElementById('text-font-weight').value,
      strokeEnabled: shadow.getElementById('text-stroke-enabled').checked,
      anchorInput: shadow.getElementById('text-anchor').value,
      baselineInput: shadow.getElementById('text-baseline').value,
      fontStyleInput: shadow.getElementById('text-font-style').value,
      joinInput: shadow.getElementById('text-stroke-linejoin').value,
      capInput: shadow.getElementById('text-stroke-linecap').value,
      decorationInput: shadow.getElementById('text-decoration').value,
      textOpacityOutput: shadow.getElementById('text-opacity-output').textContent,
      rowNames: [...shadow.querySelectorAll('.layer-row')].map((row) => row.querySelector('.layer-name').value),
      badges: shadow.querySelectorAll('.layer-kind-badge').length,
      topMoveUpDisabled: [...shadow.querySelectorAll('.layer-row')][0]
        ?.querySelector('[data-layer-action="move-up"]').disabled,
      topMoveDownDisabled: [...shadow.querySelectorAll('.layer-row')][0]
        ?.querySelector('[data-layer-action="move-down"]').disabled,
    };
  });

  assert.equal(embedText.activePill, '文字');
  assert.equal(embedText.controlsHidden, false, 'Embedded text profile exposes text controls');
  assert.equal(embedText.contentInput, 'ABC\nDEF');
  assert.equal(embedText.xInput, '80');
  assert.equal(embedText.yInput, '90');
  assert.equal(embedText.fillInput, '#ef4444');
  assert.equal(embedText.fontSizeInput, '60');
  assert.equal(embedText.fontWeightInput, '700');
  assert.equal(embedText.strokeEnabled, true);
  assert.equal(embedText.anchorInput, 'left');
  assert.equal(embedText.baselineInput, 'middle');
  assert.equal(embedText.fontStyleInput, 'italic');
  assert.equal(embedText.joinInput, 'round');
  assert.equal(embedText.capInput, 'round');
  assert.equal(embedText.decorationInput, 'underline line-through');
  assert.equal(embedText.textOpacityOutput, '80%');
  assert.deepEqual(embedText.rowNames, ['文字', '背景']);
  assert.equal(embedText.badges, 1, 'Text layers show a kind badge');
  assert.equal(embedText.topMoveUpDisabled, true);
  assert.equal(embedText.topMoveDownDisabled, false);

  assert.ok(embedText.svgMarkup.isSvg, 'Text layer keeps serialized SVG markup');
  assert.ok(embedText.svgMarkup.hasText, 'SVG markup contains a <text> element');
  assert.ok(embedText.svgMarkup.hasTspans, 'Multiline content is represented with tspans');
  assert.ok(embedText.svgMarkup.hasLineHeightDy, 'CSS line-height is reflected in tspan dy values');
  assert.ok(embedText.svgMarkup.hasCssStyle, 'CSS-like SVG presentation options are retained');

  assert.deepEqual(embedText.textModel, {
    content: 'ABC\nDEF',
    x: 80,
    y: 90,
    style: {
      fontFamily: 'sans-serif',
      fontSize: 60,
      fontWeight: 700,
      fontStyle: 'italic',
      fill: '#ef4444',
      stroke: '#111827',
      strokeWidth: 2,
      strokeLineJoin: 'round',
      strokeLineCap: 'round',
      letterSpacing: 4,
      lineHeight: 1.2,
      opacity: 0.8,
      textDecoration: 'underline line-through',
      textAnchor: 'start',
      dominantBaseline: 'middle',
    },
  });

  assert.equal(embedText.rgbaIsUint8Array, true);
  assert.equal(embedText.rgbaLength, 320 * 240 * 4);
  assert.ok(embedText.rgbaRed > 0, 'exportRGBA composites the text fill');
  assert.ok(embedText.rgbaDark > 0, 'exportRGBA composites the text stroke');

  assert.equal(embedText.pngIsUint8Array, true);
  assert.ok(embedText.pngLength > 1000);
  assert.equal(embedText.pngWidth, 320);
  assert.equal(embedText.pngHeight, 240);
  assert.ok(embedText.pngRed > 0, 'PNG export rasterizes and composites the text fill');
  assert.ok(embedText.pngDark > 0, 'PNG export rasterizes and composites the text stroke');

  assert.equal(typeof embedText.jsonText, 'string', 'Text profile exportJSON resolves to JSON text');
  const embedTextJson = JSON.parse(embedText.jsonText);
  assert.deepEqual(
    { width: embedTextJson.width, height: embedTextJson.height, layerCount: embedTextJson.layerCount },
    { width: 320, height: 240, layerCount: 2 },
    'Text profile JSON header',
  );
  assert.deepEqual(
    embedTextJson.layers.map(({ name, kind }) => ({ name, kind })),
    [
      { name: '背景', kind: 'paint' },
      { name: '文字', kind: 'text' },
    ],
    'Text profile JSON layers include rasterized text layer',
  );
  assert.deepEqual(
    embedTextJson.layers.map(({ format }) => format),
    ['png', 'png'],
    'Text profile JSON layer formats',
  );
  for (let index = 0; index < embedTextJson.layers.length; index += 1) {
    const layerPng = decodeBase64Url(embedTextJson.layers[index].binaryBase64Url);
    const layerDimensions = pngDimensions(layerPng);
    assert.equal(layerDimensions.width, 320, `Text profile JSON layer ${index} width`);
    assert.equal(layerDimensions.height, 240, `Text profile JSON layer ${index} height`);
  }
  assert.ok(embedText.jsonTextRed > 0, 'JSON text layer PNG rasterizes the text fill');
  assert.ok(embedText.jsonTextDark > 0, 'JSON text layer PNG rasterizes the text stroke');

  const embedTextCleanup = await page.evaluate(() => {
    window.__embedTextStudio.destroy();
    const host = document.getElementById('embed-text-host');
    const children = host.shadowRoot.children.length;
    const width = host.style.width;
    host.remove();
    return { children, width };
  });
  assert.equal(embedTextCleanup.children, 0);
  assert.equal(embedTextCleanup.width, '', 'Destroy restores the embedded text host style');

  /* ---------- Floating input windows ---------- */
  await page.waitForTimeout(120);

  const initialFloating = await page.evaluate(() => ({
    count: document.querySelectorAll('.floating-window').length,
    resizeHandles: document.querySelectorAll('.window-resize-handle').length,
    layerPointerEvents: getComputedStyle(document.getElementById('floating-layer')).pointerEvents,
    layerWidth: document.getElementById('floating-layer').getBoundingClientRect().width,
    windows: [...document.querySelectorAll('.floating-window')].map((windowElement) => ({
      id: windowElement.id,
      left: Number.parseFloat(windowElement.style.left),
      top: Number.parseFloat(windowElement.style.top),
      width: Number.parseFloat(windowElement.style.width),
      height: Number.parseFloat(windowElement.style.height),
    })),
  }));

  assert.equal(initialFloating.count, 3, 'Palette, tools, and layers are floating windows');
  assert.equal(initialFloating.resizeHandles, 3, 'Every floating window has a resize handle');
  assert.equal(initialFloating.layerPointerEvents, 'none', 'The floating layer passes canvas events through');
  assert.equal(initialFloating.layerWidth, 1400, 'Floating windows are bounded by the canvas stage');
  const initialPalette = initialFloating.windows.find((windowElement) => windowElement.id === 'window-palette');
  const initialTools = initialFloating.windows.find((windowElement) => windowElement.id === 'window-tools');
  assert.equal(initialPalette.left, 16, 'Palette starts away from the outer left boundary');
  assert.equal(initialPalette.top, 16);
  assert.equal(initialPalette.width, 360);
  assert.equal(initialPalette.height, 334);
  assert.equal(initialTools.left, 1004, 'Tools start inset from the outer right boundary');
  assert.equal(initialTools.top, 16);
  assert.equal(initialTools.width, 380);
  assert.equal(initialTools.height, 370);

  // Moving a left edge to within the inclusive 10px threshold attaches it to
  // the outer left boundary of the floating layer.
  await dragWindowPart('window-palette', '.window-grip', -7, 0);
  assert.equal((await floatingGeometry('window-palette')).left, 0, 'Left edge snaps at 9px');

  // At 11px it does not attach.
  await dragWindowPart('window-palette', '.window-grip', 11, 0);
  assert.equal((await floatingGeometry('window-palette')).left, 11, 'Left edge does not snap at 11px');

  // At exactly 10px it does attach, proving the inclusive threshold.
  await dragWindowPart('window-palette', '.window-grip', -1, 0);
  assert.equal((await floatingGeometry('window-palette')).left, 0, 'Left edge snaps at exactly 10px');

  // The bottom-right handle resizes in both directions and clamps to the
  // minimum window size.
  await dragWindowPart('window-palette', '.window-resize-handle', 60, 40);
  const expandedPalette = await floatingGeometry('window-palette');
  assert.equal(expandedPalette.width, 420, 'Palette grows horizontally via the resize handle');
  assert.equal(expandedPalette.height, 374, 'Palette grows vertically via the resize handle');

  await dragWindowPart('window-palette', '.window-resize-handle', -300, -300);
  const minimumPalette = await floatingGeometry('window-palette');
  assert.equal(minimumPalette.width, 220, 'Palette width clamps at the minimum');
  assert.equal(minimumPalette.height, 150, 'Palette height clamps at the minimum');

  // Right-edge outer snapping uses right-edge proximity. Tools begin inset
  // 16px; moving 7px puts their right edge 9px from the layer boundary.
  await dragWindowPart('window-tools', '.window-grip', 7, 0);
  const rightSnappedTools = await floatingGeometry('window-tools');
  assert.equal(rightSnappedTools.left, 1020, 'Right edge snaps to the outer right boundary');

  // Sibling attachment compares the dragged window's left edge to the other
  // window's right edge. Palette is 220px wide and starts at x=0.
  await dragWindowPart('window-tools', '.window-grip', -800, 0);
  assert.equal((await floatingGeometry('window-tools')).left, 220, 'Tools left edge attaches to palette right edge');

  await dragWindowPart('window-tools', '.window-resize-handle', 40, 25);
  const resizedTools = await floatingGeometry('window-tools');
  assert.equal(resizedTools.width, 420, 'Tools resize handle changes width');
  assert.equal(resizedTools.height, 395, 'Tools resize handle changes height');

  /* ---------- SVG-equivalent text layers + movement ---------- */
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  assert.equal(
    await page.locator('#text-controls').evaluate((element) => element.hidden),
    true,
    'Text controls stay hidden while a paint layer is active',
  );

  await page.locator('#add-text-layer-btn').click();
  await page.waitForTimeout(120);
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'テキスト 1');
  assert.equal(
    await page.locator('#text-controls').evaluate((element) => element.hidden),
    false,
    'Text controls appear for the active text layer',
  );
  assert.equal(await page.locator('.layer-kind-badge').count(), 1);
  assert.match(
    await page.locator('#history-label').textContent(),
    /テキストレイヤーを追加/,
  );

  // Undo/redo the layer insertion itself.
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.layer-row').count(), 1);
  assert.equal(await page.locator('#active-layer-pill').textContent(), '背景');
  assert.equal(
    await page.locator('#text-controls').evaluate((element) => element.hidden),
    true,
  );
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.layer-row').count(), 2);
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'テキスト 1');

  await setControlValue(page.locator('#text-content'), 'HELLO\nWORLD');
  await setControlValue(page.locator('#text-font-size'), '96');
  await setControlValue(page.locator('#text-fill'), '#ef4444');
  await page.locator('#text-stroke-enabled').evaluate((element) => {
    element.checked = true;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(80);
  await setControlValue(page.locator('#text-stroke'), '#111827');
  await setControlValue(page.locator('#text-stroke-width'), '2');
  await setControlValue(page.locator('#text-anchor'), 'left');
  await setControlValue(page.locator('#text-x'), '200');
  await setControlValue(page.locator('#text-y'), '300');

  assert.equal(await page.locator('#text-x').inputValue(), '200');
  assert.equal(await page.locator('#text-y').inputValue(), '300');
  assert.equal(await page.locator('#text-fill').inputValue(), '#ef4444');

  const textInk = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    let dark = 0;
    let nonWhite = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) nonWhite += 1;
      if (data[i] > 200 && data[i + 1] < 120 && data[i + 2] < 120) red += 1;
      if (data[i] < 90 && data[i + 1] < 90 && data[i + 2] < 90) dark += 1;
    }
    return { red, dark, nonWhite };
  });
  assert.ok(textInk.red > 0, 'CSS fill is rasterized into the composite');
  assert.ok(textInk.dark > 0, 'CSS stroke outline is rasterized into the composite');

  // PNG export integrates the rasterized SVG text into the painted image.
  const [textDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-btn').click(),
  ]);
  const textPngBuffer = fs.readFileSync(await textDownload.path());
  const textPngDimensions = pngDimensions(textPngBuffer);
  assert.deepEqual(textPngDimensions, { width: 1024, height: 1024 });
  const exportedTextStats = await pngPixelStats(textPngBuffer);
  assert.ok(exportedTextStats.red > 0, 'Exported PNG contains the red text fill');
  assert.ok(exportedTextStats.dark > 0, 'Exported PNG contains the dark text stroke');

  // Dragging on the canvas moves the SVG text position. The brush engine skips
  // text layers, and the movement engine records one UNDO/REDO command.
  await drawStroke({ x: 512, y: 512 }, { x: 612, y: 562 }, 10);
  assert.match(
    await page.locator('#history-label').textContent(),
    /テキストを移動/,
  );
  assert.equal(await page.locator('#text-x').inputValue(), '300');
  assert.equal(await page.locator('#text-y').inputValue(), '350');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#text-x').inputValue(), '200');
  assert.equal(await page.locator('#text-y').inputValue(), '300');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#text-x').inputValue(), '300');
  assert.equal(await page.locator('#text-y').inputValue(), '350');

  // Text layers participate in stack reordering with UNDO/REDO, using the same
  // up/down controls as paint layers.
  const inkBeforeReorder = await nonWhiteCount();
  assert.ok(inkBeforeReorder > 0, 'Text is visible before moving its layer');
  const textRow = page.locator('.layer-row.active');
  assert.equal(
    await textRow.locator('[data-layer-action="move-up"]').isDisabled(),
    true,
    'The top layer cannot move further up',
  );
  await textRow.locator('[data-layer-action="move-down"]').click();
  await page.waitForTimeout(120);
  assert.equal(await nonWhiteCount(), 0, 'Moving text behind the opaque background hides it');
  assert.match(
    await page.locator('#history-label').textContent(),
    /レイヤーを下へ移動/,
  );
  assert.deepEqual(
    await page.locator('.layer-row').evaluateAll((rows) => rows.map((row) => row.querySelector('.layer-name').value)),
    ['背景', 'テキスト 1'],
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await nonWhiteCount(), inkBeforeReorder, 'Undo restores text above the background');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await nonWhiteCount(), 0, 'Redo moves text behind the background again');

  const bottomTextRow = page.locator('.layer-row.active');
  assert.equal(
    await bottomTextRow.locator('[data-layer-action="move-down"]').isDisabled(),
    true,
    'The bottom layer cannot move further down',
  );
  await bottomTextRow.locator('[data-layer-action="move-up"]').click();
  await page.waitForTimeout(120);
  assert.equal(await nonWhiteCount(), inkBeforeReorder, 'Move up restores the text above the background');
  assert.match(
    await page.locator('#history-label').textContent(),
    /レイヤーを上へ移動/,
  );

  // Clearing a text layer empties the SVG text; undo restores content, style,
  // and position together.
  await page.locator('#clear-layer-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await nonWhiteCount(), 0, 'Clearing the text layer removes its glyphs');
  assert.match(
    await page.locator('#history-label').textContent(),
    /テキストレイヤーを消去/,
  );
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await nonWhiteCount(), inkBeforeReorder, 'Undo clear restores the rasterized text');
  assert.equal(await page.locator('#text-content').inputValue(), 'HELLO\nWORLD');
  assert.equal(await page.locator('#text-font-size').inputValue(), '96');
  assert.equal(await page.locator('#text-fill').inputValue(), '#ef4444');
  assert.equal(await page.locator('#text-x').inputValue(), '300');
  assert.equal(await page.locator('#text-y').inputValue(), '350');

  // Selection tools reject text layers and show a helpful toast.
  await page.locator('#tool-lasso').click();
  await clickCanvas({ x: 512, y: 512 }, 120);
  assert.match(
    await page.locator('#toast').textContent(),
    /テキストレイヤーでは範囲選択できません/,
  );
  await page.locator('#tool-brush').click();

  /* ---------- Standalone image tabs ---------- */
  assert.equal(
    await page.locator('#tab-bar').evaluate((element) => element.hidden),
    false,
    'Standalone page shows the image-tab bar',
  );
  assert.equal(await page.locator('.tab-item').count(), 1);
  assert.equal(
    await page.locator('.tab-close').isDisabled(),
    true,
    'The last remaining tab cannot be closed',
  );
  assert.match(
    await page.locator('#tab-memory').textContent(),
    /画像キャッシュ目安/,
    'Tab indicator reports approximate image-cache usage',
  );

  const tabOneInk = await nonWhiteCount();
  assert.ok(tabOneInk > 0, 'The first tab has text content before switching');
  const tabOneHistoryLabel = await page.locator('#history-label').textContent();
  const tabOneSizePill = await page.locator('#doc-size-pill').textContent();
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'テキスト 1');

  await page.locator('#tab-add-btn').click();
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.tab-item').count(), 2, 'A new tab is created');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 2',
    'The newly added tab becomes active',
  );
  assert.equal(
    await page.locator('#doc-size-pill').textContent(),
    tabOneSizePill,
    'New tab uses the requested document dimensions',
  );
  assert.equal(await nonWhiteCount(), 0, 'The new tab starts as a blank background');
  assert.equal(await page.locator('#active-layer-pill').textContent(), '背景');
  assert.equal(await page.locator('#undo-btn').isDisabled(), true, 'New tab has its own empty history');
  assert.match(
    await page.locator('#tab-memory').textContent(),
    /2\/8/,
    'Tab count is shown in the memory-conscious indicator',
  );

  // Tab 2 has its own layers and history. Switching back must restore tab 1's
  // compressed raster and its history without executing tab 2's commands.
  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#3b82f6';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await setBrush(24);
  await drawStroke({ x: 180, y: 360 }, { x: 800, y: 360 }, 16);
  assert.ok(await nonWhiteCount() > 0, 'A stroke is committed in tab 2');
  assert.match(await page.locator('#history-label').textContent(), /ストローク/);
  assert.equal(await page.locator('#undo-btn').isDisabled(), false);

  await page.locator('.tab-select').filter({ hasText: '画像 1' }).click();
  await page.waitForTimeout(400);
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 1',
    'Switching returns to tab 1',
  );
  assert.equal(await nonWhiteCount(), tabOneInk, 'Tab 1 raster is restored from its compressed cache');
  assert.equal(
    await page.locator('#history-label').textContent(),
    tabOneHistoryLabel,
    'Tab 1 history is preserved independently of tab 2',
  );
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'テキスト 1');
  assert.equal(
    await page.locator('#text-content').inputValue(),
    'HELLO\nWORLD',
    'Tab 1 text model survives the switch',
  );
  assert.equal(
    await page.locator('.tab-item.active .tab-close').isDisabled(),
    false,
    'A close button is enabled when more than one tab exists',
  );

  await page.locator('.tab-select').filter({ hasText: '画像 2' }).click();
  await page.waitForTimeout(400);
  assert.ok(await nonWhiteCount() > 0, 'Tab 2 stroke is restored');
  assert.match(await page.locator('#history-label').textContent(), /ストローク/);

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await nonWhiteCount(), 0, 'Tab 2 undo works after its raster restore');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  assert.ok(await nonWhiteCount() > 0, 'Tab 2 redo works after its raster restore');

  await page.locator('.tab-item.active .tab-close').click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.tab-item').count(), 1, 'Closing the active tab leaves the other tab');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 1',
    'Closing the active tab activates the remaining tab',
  );
  assert.equal(await nonWhiteCount(), tabOneInk, 'Remaining tab raster and text are restored');
  assert.equal(await page.locator('#text-content').inputValue(), 'HELLO\nWORLD');
  assert.equal(await page.locator('#undo-btn').isDisabled(), false, 'Remaining tab keeps its undo history');
  assert.equal(
    await page.locator('.tab-close').isDisabled(),
    true,
    'Closing the last tab is prevented',
  );

  // The standalone editor caps the number of live tabs and reports the count.
  for (let index = 0; index < 7; index += 1) {
    await page.locator('#tab-add-btn').click();
    await page.waitForTimeout(140);
  }
  assert.equal(await page.locator('.tab-item').count(), 8, 'Standalone tabs are capped at eight');
  assert.equal(
    await page.locator('#tab-add-btn').isDisabled(),
    true,
    'Tab creation is disabled at the cap',
  );
  assert.match(await page.locator('#tab-memory').textContent(), /8\/8/);

  assert.deepEqual(consoleErrors, [], 'No console errors');
  console.log('ALL TESTS PASSED');
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
