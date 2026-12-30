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

  async function clearOpfsWorkspace() {
    await page.evaluate(async () => {
      const studio = window.__canvasStudio;
      if (studio) {
        try {
          await studio.flushStorage();
        } catch {
          // Continue clearing even if a pending save reports an error.
        }
        studio.destroy();
      }
      window.__canvasStudio = null;
      await new Promise((resolve) => setTimeout(resolve, 40));

      const root = await navigator.storage.getDirectory();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          await root.removeEntry('canvas-studio', { recursive: true });
          return;
        } catch (error) {
          if (error?.name === 'NotFoundError') return;
          if (attempt === 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
      }
    });
  }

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

  async function toneCountsInRect(x, y, width, height) {
    return page.evaluate(([left, top, rectWidth, rectHeight]) => {
      const canvas = document.getElementById('canvas');
      const data = canvas.getContext('2d').getImageData(left, top, rectWidth, rectHeight).data;
      let red = 0;
      let yellow = 0;
      let other = 0;
      for (let index = 0; index < data.length; index += 4) {
        const r = data[index];
        const g = data[index + 1];
        const b = data[index + 2];
        const a = data[index + 3];
        if (a === 255 && r === 239 && g === 68 && b === 68) red += 1;
        else if (a === 255 && r === 250 && g === 204 && b === 21) yellow += 1;
        else other += 1;
      }
      return { red, yellow, other, total: rectWidth * rectHeight };
    }, [x, y, width, height]);
  }

  async function setToneField(selector, value) {
    await page.locator(selector).evaluate((element, next) => {
      element.value = String(next);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await page.waitForTimeout(80);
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

  async function openLayerSettings(rowSelector = '.layer-row.active') {
    await page.locator(rowSelector).locator('[data-layer-action="settings"]').click();
    await page.waitForTimeout(80);
    assert.equal(
      await page.locator('#layer-settings-dialog').evaluate((element) => element.open),
      true,
      'Layer settings sub-screen opens',
    );
  }

  async function saveLayerSettings() {
    await page.locator('#layer-settings-save').click();
    await page.waitForTimeout(120);
    assert.equal(
      await page.locator('#layer-settings-dialog').evaluate((element) => element.open),
      false,
      'Layer settings sub-screen closes after save',
    );
  }

  async function cancelLayerSettings() {
    await page.locator('#layer-settings-cancel').click();
    await page.waitForTimeout(80);
    assert.equal(
      await page.locator('#layer-settings-dialog').evaluate((element) => element.open),
      false,
      'Layer settings sub-screen closes after cancel',
    );
  }

  async function drawEmbedStroke(
    startLogical,
    endLogical,
    steps = 20,
    canvasSelector = '#embed-host #canvas',
  ) {
    const canvasLocator = page.locator(canvasSelector);
    const box = await canvasLocator.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Embedded canvas must be visible');

    const canvas = await canvasLocator.evaluate((element) => ({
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

  /* ---------- Layer-unit movement mode (drag, arrows, undo/redo) ---------- */
  await page.locator('#layer-move-mode-btn').click();
  await page.waitForTimeout(50);
  assert.equal(
    await page.locator('#layer-move-mode-btn').getAttribute('aria-pressed'),
    'true',
    'Layer move mode button reports pressed',
  );
  assert.equal(await page.locator('#tool-brush').getAttribute('aria-pressed'), 'false', 'Layer move mode exits brush tool state');
  assert.match(
    await page.locator('#stroke-rule').textContent(),
    /レイヤー移動モード/,
    'Stroke rule describes the active layer-move mode',
  );

  assert.deepEqual(await pixel(555, 500), [59, 130, 246, 255], 'Blue stroke midpoint starts at its painted position');
  await page.evaluate(() => {
    for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = 'hidden';
  });
  try {
    await drawStroke({ x: 600, y: 400 }, { x: 660, y: 400 }, 12);
  } finally {
    await page.evaluate(() => {
      for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = '';
    });
  }
  assert.match(
    await page.locator('#history-label').textContent(),
    /レイヤーを移動: レイヤー 1/,
    'Layer drag is recorded as one UNDO history command',
  );
  assert.deepEqual(await pixel(555, 500), [255, 255, 255, 255], 'Dragging the layer shifts its paint away from the old midpoint');
  near((await pixel(615, 500))[0], 59, 2, 'Dragged blue stroke red channel');
  near((await pixel(615, 500))[1], 130, 2, 'Dragged blue stroke green channel');
  near((await pixel(615, 500))[2], 246, 2, 'Dragged blue stroke blue channel');

  // Arrow keys move the active layer by one pixel; Shift+arrow moves ten pixels.
  await page.locator('#layer-move-mode-btn').focus();
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForTimeout(60);
  }
  assert.match(await page.locator('#history-label').textContent(), /レイヤーを移動/);
  assert.deepEqual(await pixel(615, 500), [255, 255, 255, 255], 'Shift+ArrowRight moves the layer another 30 pixels');
  near((await pixel(645, 500))[0], 59, 2, 'Arrow-moved blue stroke red channel');
  near((await pixel(645, 500))[2], 246, 2, 'Arrow-moved blue stroke blue channel');

  for (let step = 0; step < 3; step += 1) {
    await page.locator('#undo-btn').click();
    await page.waitForTimeout(80);
  }
  near((await pixel(615, 500))[2], 246, 2, 'Undo arrow steps restores the dragged stroke position');
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.deepEqual(await pixel(555, 500), [59, 130, 246, 255], 'Undo drag restores the original stroke midpoint');
  assert.deepEqual(await pixel(615, 500), [255, 255, 255, 255], 'Restored stroke no longer covers the dragged midpoint');

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  near((await pixel(615, 500))[2], 246, 2, 'Redo drag restores the shifted position');
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);

  await page.locator('#tool-brush').click();
  await page.waitForTimeout(50);
  assert.equal(
    await page.locator('#layer-move-mode-btn').getAttribute('aria-pressed'),
    'false',
    'Selecting the brush exits layer move mode',
  );

  const backgroundVisibilityBtn = page.locator('.layer-row').nth(1).locator('[data-layer-action="visibility"]');
  assert.equal(await backgroundVisibilityBtn.getAttribute('role'), 'switch', 'Visibility control is an accessible switch');
  assert.equal(await backgroundVisibilityBtn.getAttribute('aria-checked'), 'true', 'Visible layer switch reports checked');
  await backgroundVisibilityBtn.click();
  await page.waitForTimeout(80);

  assert.equal(await backgroundVisibilityBtn.getAttribute('aria-checked'), 'false', 'Hidden layer switch reports unchecked');
  assert.match(await backgroundVisibilityBtn.getAttribute('aria-label'), /表示する/, 'Hidden layer switch label offers to show the layer');
  const blankPixel = await pixel(50, 50);
  assert.equal(blankPixel[3], 0, 'Hidden background leaves transparent pixels');
  assert.ok(await nonWhiteCount() > 0, 'Strokes on the visible top layer remain');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await backgroundVisibilityBtn.getAttribute('aria-checked'), 'true', 'Undo visibility restores the switch state');
  const restoredBackgroundPixel = await pixel(50, 50);
  assert.equal(restoredBackgroundPixel[3], 255, 'Undo visibility restores background');
  assert.equal(restoredBackgroundPixel[0], 255, 'Background is white again');

  /* ---------- Layer opacity (only editable in the settings sub-screen) ---------- */
  await openLayerSettings('.layer-row.active');
  assert.equal(
    await page.locator('.layer-row').first().locator('.layer-opacity').count(),
    0,
    'Inline opacity slider is not editable in the normal layer row',
  );
  await setRange('#layer-settings-opacity', 50);
  assert.equal(await page.locator('#layer-settings-opacity-output').textContent(), '50%');
  assert.equal(await page.locator('#layer-settings-transparency').textContent(), '透明 50%');
  await saveLayerSettings();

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
  await openLayerSettings('.layer-row.active');
  await setRange('#layer-settings-opacity', 0);
  await saveLayerSettings();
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

  /* ---------- Rename layer in the sub-screen ---------- */
  assert.equal(
    await page.locator('.layer-row').first().locator('.layer-name').evaluate((element) => element.readOnly),
    true,
    'Inline layer name is read-only',
  );
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-name').fill('スケッチ');
  await saveLayerSettings();

  assert.equal(await page.locator('#active-layer-pill').textContent(), 'スケッチ');
  assert.equal(await page.locator('.layer-row').first().locator('.layer-name').inputValue(), 'スケッチ');
  assert.match(await page.locator('#history-label').textContent(), /名前を変更/);

  // Cancel discards the draft instead of applying settings immediately.
  const historyBeforeCancel = await page.locator('#history-label').textContent();
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-name').fill('破棄される名前');
  await cancelLayerSettings();
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'スケッチ', 'Cancel keeps the saved layer name');
  assert.equal(
    await page.locator('.layer-row').first().locator('.layer-name').inputValue(),
    'スケッチ',
    'Cancel does not change the read-only row summary',
  );
  assert.equal(await page.locator('#history-label').textContent(), historyBeforeCancel, 'Cancel adds no history command');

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
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await page.getByRole('button', { name: 'レッド' }).click();
  await setBrush(32);
  await drawStroke({ x: 300, y: 500 }, { x: 700, y: 500 }, 16);

  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(80);
  await page.getByRole('button', { name: 'イエロー' }).click();
  await drawStroke({ x: 300, y: 500 }, { x: 900, y: 500 }, 18);

  assert.equal(
    await page.locator('.layer-row.active .layer-blend').count(),
    0,
    'Inline blend select is not editable in the normal layer row',
  );
  await openLayerSettings('.layer-row.active');
  const blendSelect = page.locator('#layer-settings-blend');
  assert.equal(await blendSelect.locator('option').count(), 3);
  assert.deepEqual(
    await blendSelect.locator('option').allTextContents(),
    ['そのまま', '乗算', '減算'],
  );
  assert.deepEqual(await pixel(500, 500), [250, 204, 21, 255], 'Normal mode shows yellow');
  assert.deepEqual(await pixel(800, 500), [250, 204, 21, 255], 'Normal mode over white');

  await blendSelect.selectOption('multiply');
  await saveLayerSettings();
  await page.waitForTimeout(80);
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

  await openLayerSettings('.layer-row.active');
  await blendSelect.selectOption('subtract');
  await saveLayerSettings();
  await page.waitForTimeout(80);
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
  assert.equal(
    await page.locator('.layer-row.active .layer-blend-value').textContent(),
    '乗算',
    'Undo blend mode',
  );

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(100);
  const redoSubtractPixel = await pixel(500, 500);
  near(redoSubtractPixel[2], 47);
  assert.equal(
    await page.locator('.layer-row.active .layer-blend-value').textContent(),
    '減算',
    'Redo blend mode',
  );

  /* ---------- Fixed stroke color per layer ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);
  await page.getByRole('button', { name: 'レッド' }).click();
  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(80);

  const activeRow = page.locator('.layer-row.active');
  assert.equal(
    await activeRow.locator('.layer-lock-color').count(),
    0,
    'Inline color lock checkbox is not editable in the normal layer row',
  );

  await openLayerSettings('.layer-row.active');
  assert.equal(await page.locator('#layer-settings-color-lock').isChecked(), false);
  await page.locator('#layer-settings-color-lock').check();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.match(
    await activeRow.locator('.layer-fixed-summary').textContent(),
    /固定色 #111827/,
    'Fixed-color summary appears after saving',
  );
  assert.match(await page.locator('#stroke-rule').textContent(), /固定色 #111827/);
  assert.match(
    await page.locator('#history-label').textContent(),
    /ストローク色を固定/,
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await activeRow.locator('.layer-fixed-summary').count(), 0, 'Undo removes fixed-color summary');
  assert.match(await page.locator('#stroke-rule').textContent(), /パレットの選択色 #EF4444/);
  await openLayerSettings('.layer-row.active');
  assert.equal(await page.locator('#layer-settings-color-lock').isChecked(), false, 'Undo clears color lock in dialog');
  await cancelLayerSettings();
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.match(
    await page.locator('.layer-row.active .layer-fixed-summary').textContent(),
    /固定色 #111827/,
    'Redo restores the fixed-color summary',
  );

  await setBrush(24);
  await drawDot({ x: 500, y: 500 });
  assert.deepEqual(await pixel(500, 500), [17, 24, 39, 255], 'Fixed black stroke');

  await openLayerSettings('.layer-row.active');
  await setColorInput('#layer-settings-dialog', '#layer-settings-fixed-color', '#00ff00');
  await saveLayerSettings();
  await page.waitForTimeout(80);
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

  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-color-lock').uncheck();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#stroke-rule').textContent(), /パレットの選択色 #3B82F6/);
  await drawDot({ x: 700, y: 400 });
  assert.deepEqual(
    await pixel(700, 400),
    [59, 130, 246, 255],
    'Unlocked layer follows palette selection',
  );

  /* ---------- Screen tone for two-color printing ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  assert.equal(
    await page.locator('.tone-swatch').count(),
    16,
    'Sixteen built-in tone patterns are offered',
  );
  assert.equal(
    await page.locator('#tone-custom-open').textContent(),
    '＋ 自作トーンを追加',
    'Custom tone settings button is visible',
  );
  assert.equal(await page.locator('#tone-current-label').textContent(), '網点 50%');
  assert.equal(await page.locator('#tone-foreground-label').textContent(), '#111827');
  assert.equal(await page.locator('#tone-background-label').textContent(), '#FFFFFF');
  assert.equal(await page.locator('#stroke-rule').textContent(), '描画色: パレットの選択色 #111827');

  await setToneField('#tone-foreground', '#ef4444');
  await setToneField('#tone-background', '#facc15');
  assert.equal(await page.locator('#tone-foreground-label').textContent(), '#EF4444');
  assert.equal(await page.locator('#tone-background-label').textContent(), '#FACC15');

  await page.getByRole('button', { name: '網点 スクリーントーン', exact: true }).click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('.tone-swatch.selected').count(), 1);
  assert.equal(
    await page.locator('.tone-swatch.selected').getAttribute('aria-label'),
    '網点 スクリーントーン',
  );
  assert.equal(await page.locator('.color-swatch.selected').count(), 0);
  assert.match(
    await page.locator('#stroke-rule').textContent(),
    /スクリーントーン 網点 50%.*インク #EF4444.*ベース #FACC15/,
  );
  assert.equal(await page.locator('#current-color-label').textContent(), 'トーン 網点 50%');

  await setBrush(32);
  await drawStroke({ x: 300, y: 500 }, { x: 700, y: 500 });
  const toneStrokeStats = await toneCountsInRect(350, 492, 300, 16);
  assert.ok(toneStrokeStats.red > 0, 'Tone stroke paints foreground ink pixels');
  assert.ok(toneStrokeStats.yellow > 0, 'Tone stroke paints base ink pixels');
  assert.equal(toneStrokeStats.other, 0, 'Interior tone stroke uses exactly the two selected colors');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await nonWhiteCount(), 0, 'Undo removes the tone stroke');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.ok(await nonWhiteCount() > 1000, 'Redo restores the tone stroke');

  // At 100% density every masked pixel uses the foreground ink.
  await setToneField('#tone-density', 100);
  assert.equal(await page.locator('#tone-density-output').textContent(), '100%');
  assert.equal(await page.locator('#tone-current-label').textContent(), '網点 100%');
  await setBrush(24);
  await drawStroke({ x: 300, y: 300 }, { x: 700, y: 300 });
  const denseToneStats = await toneCountsInRect(350, 294, 300, 12);
  assert.equal(denseToneStats.other, 0, '100% tone stroke contains only ink colors');
  assert.equal(denseToneStats.yellow, 0, '100% dots cover every stroke pixel');
  assert.equal(denseToneStats.red, denseToneStats.total, '100% tone foreground fills the stroke');

  // A newly added built-in wave pattern also renders a repeating two-color mask.
  await page.getByRole('button', { name: '波線 スクリーントーン', exact: true }).click();
  await page.waitForTimeout(80);
  await setToneField('#tone-density', 50);
  assert.equal(
    await page.locator('.tone-swatch.selected').getAttribute('aria-label'),
    '波線 スクリーントーン',
  );
  assert.equal(await page.locator('#tone-current-label').textContent(), '波線 50%');
  await setBrush(20);
  await drawStroke({ x: 300, y: 850 }, { x: 700, y: 850 });
  const waveToneStats = await toneCountsInRect(350, 841, 300, 18);
  assert.equal(waveToneStats.other, 0, 'Wave tone uses only selected ink colors');
  assert.ok(waveToneStats.red > 0, 'Wave tone paints foreground ink');
  assert.ok(waveToneStats.yellow > 0, 'Wave tone paints base ink');

  // Pattern choices update previews and apply a diagonal two-color mask.
  await page.getByRole('button', { name: '斜線 スクリーントーン', exact: true }).click();
  await page.waitForTimeout(80);
  await setToneField('#tone-density', 50);
  assert.equal(
    await page.locator('.tone-swatch.selected').getAttribute('aria-label'),
    '斜線 スクリーントーン',
  );
  assert.equal(await page.locator('#tone-current-label').textContent(), '斜線 50%');
  await drawStroke({ x: 300, y: 700 }, { x: 700, y: 700 });
  const diagonalToneStats = await toneCountsInRect(350, 694, 300, 12);
  assert.equal(diagonalToneStats.other, 0, 'Diagonal tone uses only selected ink colors');
  assert.ok(diagonalToneStats.red > 0, 'Diagonal tone paints foreground ink');
  assert.ok(diagonalToneStats.yellow > 0, 'Diagonal tone paints base ink');

  // Fixed layer color still overrides the selected tone; unlocking restores it.
  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(80);
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-color-lock').check();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#stroke-rule').textContent(), /固定色 #111827/);
  await drawDot({ x: 800, y: 800 });
  assert.deepEqual(await pixel(800, 800), [17, 24, 39, 255], 'Locked layer uses solid fixed color');

  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-color-lock').uncheck();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  await setBrush(32);
  await drawDot({ x: 850, y: 800 });
  assert.deepEqual(await pixel(850, 800), [239, 68, 68, 255], 'Unlocked layer follows the selected tone');

  // Custom dot-grid settings: define dot size, spacing, and a gradient.
  await page.locator('#tone-custom-open').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('#tone-custom-dialog').evaluate((element) => element.open),
    true,
    'Custom tone settings dialog opens',
  );
  assert.equal(await page.locator('#tone-custom-name').inputValue(), '自作1');
  assert.equal(await page.locator('#tone-custom-dot-size').inputValue(), '4');
  assert.equal(await page.locator('#tone-custom-spacing').inputValue(), '8');
  assert.equal(await page.locator('#tone-custom-gradient-start').inputValue(), '100');
  assert.equal(await page.locator('#tone-custom-gradient-end').inputValue(), '20');
  assert.equal(await page.locator('#tone-custom-gradient-angle').inputValue(), '0');

  await setToneField('#tone-custom-name', '自作ドット');
  await setToneField('#tone-custom-dot-size', '6');
  await setToneField('#tone-custom-spacing', '10');
  await setToneField('#tone-custom-gradient-start', '100');
  await setToneField('#tone-custom-gradient-end', '0');
  await setToneField('#tone-custom-gradient-angle', '0');
  assert.equal(await page.locator('#tone-custom-dot-size-output').textContent(), '6px');
  assert.equal(await page.locator('#tone-custom-spacing-output').textContent(), '10px');
  assert.equal(await page.locator('#tone-custom-gradient-start-output').textContent(), '100%');
  assert.equal(await page.locator('#tone-custom-gradient-end-output').textContent(), '0%');
  assert.equal(await page.locator('#tone-custom-gradient-angle-output').textContent(), '0°');

  await page.locator('#tone-custom-add').click();
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('#tone-custom-dialog').evaluate((element) => element.open),
    false,
    'Custom tone dialog closes after adding',
  );
  assert.equal(
    await page.locator('.tone-swatch-custom').count(),
    1,
    'Custom dot-grid tone is added to the palette',
  );
  assert.equal(
    await page.locator('.tone-swatch.selected').getAttribute('aria-label'),
    '自作ドット 自作スクリーントーン',
  );
  assert.equal(
    await page.locator('#tone-current-label').textContent(),
    '自作ドット 6px/10px G100→0 0°',
  );
  assert.match(
    await page.locator('#stroke-rule').textContent(),
    /スクリーントーン 自作ドット \(ドット 6px \/ 間隔 10px \/ グラデーション 100%→0%・0°\)/,
  );
  assert.match(
    await page.locator('#stroke-rule').textContent(),
    /インク #EF4444.*ベース #FACC15/,
  );
  assert.equal(
    await page.locator('#tone-density').evaluate((element) => element.disabled),
    true,
    'Built-in density slider is disabled for custom dot grids',
  );
  assert.equal(await page.locator('#tone-density-output').textContent(), '—');
  assert.equal(
    await page.locator('#tone-density-label').textContent(),
    '密度（プリセット用）',
  );

  // The custom dot grid fades from 100% coverage on the left to 0% on the right.
  await setBrush(20);
  await drawStroke({ x: 150, y: 905 }, { x: 250, y: 905 });
  await drawStroke({ x: 800, y: 905 }, { x: 900, y: 905 });
  const customLeftStats = await toneCountsInRect(150, 895, 100, 20);
  const customRightStats = await toneCountsInRect(800, 895, 100, 20);
  assert.equal(customLeftStats.other, 0, 'Custom tone left stroke uses only ink colors');
  assert.equal(customRightStats.other, 0, 'Custom tone right stroke uses only ink colors');
  assert.ok(customLeftStats.red > 0, 'Custom tone paints large foreground dots on the high-coverage side');
  assert.ok(customLeftStats.yellow > 0, 'Custom tone paints base ink on the high-coverage side');
  assert.ok(customRightStats.red > 0, 'Custom tone keeps small center dots near the low-coverage side');
  assert.ok(customRightStats.yellow > 0, 'Custom tone paints more base ink near the low-coverage side');
  assert.ok(
    customLeftStats.red > customRightStats.red,
    'Custom tone gradient reduces foreground dot coverage toward the end',
  );
  assert.ok(
    customRightStats.yellow > customLeftStats.yellow,
    'Custom tone gradient increases base-ink coverage toward the end',
  );

  /* ---------- Tone strokes obey lasso clipping ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(120);

  await setToneField('#tone-foreground', '#ef4444');
  await setToneField('#tone-background', '#facc15');
  await page.getByRole('button', { name: '斜線 スクリーントーン', exact: true }).click();
  await page.waitForTimeout(80);

  await page.locator('#tool-lasso').click();
  await lasso([
    { x: 300, y: 300 },
    { x: 300, y: 700 },
    { x: 700, y: 700 },
    { x: 700, y: 300 },
  ]);
  await setBrush(12);
  await drawStroke({ x: 150, y: 500 }, { x: 850, y: 500 }, 28);
  const lassoTonePixel = await pixel(500, 500);
  assert.ok(
    lassoTonePixel[0] > 200 && lassoTonePixel[1] < 120 && lassoTonePixel[2] < 120,
    'Tone stroke paints foreground inside lasso (selection overlay tints it)',
  );
  assert.deepEqual(await pixel(150, 500), [255, 255, 255, 255], 'Tone stroke clipped outside lasso');

  /* ---------- Lasso selection clips strokes ---------- */
  await clearOpfsWorkspace();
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
  await clearOpfsWorkspace();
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
  await clearOpfsWorkspace();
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
  await clearOpfsWorkspace();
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
  await clearOpfsWorkspace();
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
  await clearOpfsWorkspace();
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
  await clearOpfsWorkspace();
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
    const profileLayers = [...studio.getProfile().layers].reverse();
    const layerRows = [...shadow.querySelectorAll('.layer-row')].map((row, index) => ({
      name: row.querySelector('.layer-name').value,
      blend: profileLayers[index].blendMode,
      locked: profileLayers[index].strokeColorLocked,
      fixed: profileLayers[index].fixedColor,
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
  assert.equal(embedInfo.floatingWindowCount, 4, 'Palette, tools, layers, and minimap are floating windows');
  assert.equal(embedInfo.floatingLayerPointerEvents, 'none', 'Floating layer passes canvas pointer events through');
  const embedPalette = embedInfo.floatingLayout.find((windowElement) => windowElement.id === 'window-palette');
  const embedTools = embedInfo.floatingLayout.find((windowElement) => windowElement.id === 'window-tools');
  const embedLayers = embedInfo.floatingLayout.find((windowElement) => windowElement.id === 'window-layers');
  const embedMinimap = embedInfo.floatingLayout.find((windowElement) => windowElement.id === 'window-minimap');
  assert.equal(embedPalette.left, 16, 'Palette window starts inset from the left boundary');
  assert.equal(embedPalette.top, 16, 'Palette window starts inset from the top boundary');
  assert.equal(embedPalette.width, 360, 'Palette window default width');
  assert.equal(embedTools.left, 392, 'Narrow container puts tools beside palette');
  assert.equal(embedTools.width, 364, 'Narrow container caps each top-row window at half width');
  assert.equal(embedTools.top, 16, 'Tool window shares the top row');
  assert.equal(embedLayers.left, 16, 'Layers window starts below the palette');
  assert.equal(embedLayers.top, 398, 'Layers window starts below the palette');
  assert.equal(embedMinimap.left, 536, 'Minimap sits below the tools window beside layers');
  assert.equal(embedMinimap.top, 398, 'Minimap shares the lower row with layers');
  assert.equal(embedMinimap.width, 220, 'Minimap window default width');
  assert.ok(
    embedLayers.top > embedPalette.top,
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
      badTonePattern: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], tone: { pattern: 'screen' } },
      }),
      badToneDensity: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], tone: { density: 0 } },
      }),
      badToneColor: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], tone: { foreground: 'red' } },
      }),
      badToneSelected: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], toneSelected: 'yes' },
      }),
      badCustomToneSize: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: {
          layers: [{ name: '背景' }],
          tone: { pattern: 'custom', custom: { dotSize: 0 } },
        },
      }),
      badCustomToneSpacing: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: {
          layers: [{ name: '背景' }],
          tone: { pattern: 'custom', custom: { spacing: 1 } },
        },
      }),
      badCustomToneName: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: {
          layers: [{ name: '背景' }],
          customTones: [{ name: '', dotSize: 4, spacing: 8 }],
        },
      }),
      badCustomTonesArray: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], customTones: 'not-an-array' },
      }),
      badEditLocked: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '描画', editLocked: 'yes' }] },
      }),
      badBrushPresetCount: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], brushPresets: [{ name: '細', size: 8, color: '#111827' }] },
      }),
      badBrushPresetColor: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: {
          layers: [{ name: '背景' }],
          brushPresets: [
            { name: 'a', size: 2, color: 'red' },
            { name: 'b', size: 8, color: '#111827' },
            { name: 'c', size: 16, color: '#ef4444' },
            { name: 'd', size: 32, color: '#3b82f6' },
            { name: 'e', size: 64, color: '#111827' },
          ],
        },
      }),
      badBrushPresetSize: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: {
          layers: [{ name: '背景' }],
          brushPresets: [
            { name: 'a', size: 0, color: '#111827' },
            { name: 'b', size: 8, color: '#111827' },
            { name: 'c', size: 16, color: '#ef4444' },
            { name: 'd', size: 32, color: '#3b82f6' },
            { name: 'e', size: 64, color: '#111827' },
          ],
        },
      }),
      badEraserPresetCount: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], eraserPresets: [] },
      }),
      badZoom: probe({
        container: 'body',
        imageSize: { width: 100, height: 100 },
        profile: { layers: [{ name: '背景' }], zoom: 49 },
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
  assert.match(embedValidationErrors.badTonePattern, /TypeError/);
  assert.match(embedValidationErrors.badToneDensity, /RangeError/);
  assert.match(embedValidationErrors.badToneColor, /TypeError/);
  assert.match(embedValidationErrors.badToneSelected, /TypeError/);
  assert.match(embedValidationErrors.badCustomToneSize, /RangeError/);
  assert.match(embedValidationErrors.badCustomToneSpacing, /RangeError/);
  assert.match(embedValidationErrors.badCustomToneName, /RangeError/);
  assert.match(embedValidationErrors.badCustomTonesArray, /TypeError/);
  assert.match(embedValidationErrors.badEditLocked, /TypeError/);
  assert.match(embedValidationErrors.badBrushPresetCount, /RangeError/);
  assert.match(embedValidationErrors.badBrushPresetColor, /TypeError/);
  assert.match(embedValidationErrors.badBrushPresetSize, /RangeError/);
  assert.match(embedValidationErrors.badEraserPresetCount, /RangeError/);
  assert.match(embedValidationErrors.badZoom, /RangeError/);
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

  /* ---------- Embedded screen-tone profile ---------- */
  const toneProfileSetup = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const host = document.createElement('div');
    host.id = 'embed-tone-host';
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
        layers: [{ name: '背景', blendMode: 'normal', fill: '#ffffff' }],
        activeLayer: 0,
        palette: ['#111827', '#ef4444', '#facc15'],
        color: '#111827',
        tone: {
          pattern: 'dots',
          density: 50,
          foreground: '#ef4444',
          background: '#facc15',
        },
        toneSelected: true,
        brushSize: 24,
        colorBoundary: 24,
        tool: 'brush',
      },
    });
    window.__embedToneStudio = studio;

    const shadow = host.shadowRoot;
    const links = [...shadow.querySelectorAll('link[rel="stylesheet"]')];
    await Promise.all(links.map((link) => {
      if (link.sheet) return Promise.resolve();
      return new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    }));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));

    const profile = studio.getProfile();
    return {
      tone: profile.tone,
      toneSelected: profile.toneSelected,
      strokeRule: shadow.getElementById('stroke-rule').textContent,
      toneCurrentLabel: shadow.getElementById('tone-current-label').textContent,
      selectedToneLabels: [...shadow.querySelectorAll('.tone-swatch.selected')]
        .map((button) => button.getAttribute('aria-label')),
      toneDensityValue: shadow.getElementById('tone-density').value,
      toneDensityOutput: shadow.getElementById('tone-density-output').textContent,
      toneForegroundValue: shadow.getElementById('tone-foreground').value,
      toneBackgroundValue: shadow.getElementById('tone-background').value,
      customTones: profile.customTones,
      canvasWidth: shadow.getElementById('canvas').width,
      canvasHeight: shadow.getElementById('canvas').height,
    };
  });

  assert.deepEqual(
    toneProfileSetup.tone,
    {
      pattern: 'dots',
      density: 50,
      foreground: '#ef4444',
      background: '#facc15',
      custom: null,
    },
    'Profile tone style is normalized and mounted',
  );
  assert.deepEqual(toneProfileSetup.customTones, [], 'Built-in profile has no custom tones');
  assert.equal(toneProfileSetup.toneSelected, true, 'Profile selects the screen tone');
  assert.equal(toneProfileSetup.toneCurrentLabel, '網点 50%');
  assert.equal(toneProfileSetup.toneDensityValue, '50');
  assert.equal(toneProfileSetup.toneDensityOutput, '50%');
  assert.equal(toneProfileSetup.toneForegroundValue, '#ef4444');
  assert.equal(toneProfileSetup.toneBackgroundValue, '#facc15');
  assert.deepEqual(toneProfileSetup.selectedToneLabels, ['網点 スクリーントーン']);
  assert.match(
    toneProfileSetup.strokeRule,
    /スクリーントーン 網点 50% \(インク #EF4444 \/ ベース #FACC15\)/,
  );
  assert.equal(toneProfileSetup.canvasWidth, 480);
  assert.equal(toneProfileSetup.canvasHeight, 360);

  await drawEmbedStroke(
    { x: 260, y: 300 },
    { x: 400, y: 300 },
    20,
    '#embed-tone-host #canvas',
  );
  const toneProfilePixels = await page.evaluate(() => {
    const studio = window.__embedToneStudio;
    const rgba = studio.exportRGBA();
    const width = 480;
    const sample = (x, y) => Array.from(rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4));
    return {
      foreground: sample(302, 300),
      background: sample(300, 300),
    };
  });
  assert.deepEqual(
    toneProfilePixels.foreground,
    [239, 68, 68, 255],
    'Embedded profile tone stroke paints foreground dots',
  );
  assert.deepEqual(
    toneProfilePixels.background,
    [250, 204, 21, 255],
    'Embedded profile tone stroke paints base pixels',
  );

  const toneProfileCleanup = await page.evaluate(() => {
    window.__embedToneStudio.destroy();
    const host = document.getElementById('embed-tone-host');
    const children = host.shadowRoot.children.length;
    const width = host.style.width;
    host.remove();
    return { children, width };
  });
  assert.equal(toneProfileCleanup.children, 0, 'Destroy clears the tone-profile widget');
  assert.equal(toneProfileCleanup.width, '', 'Destroy restores the tone-profile host style');

  /* ---------- Embedded custom tone profile + gradient rendering ---------- */
  const customToneSetup = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const host = document.createElement('div');
    host.id = 'embed-custom-tone-host';
    host.style.position = 'fixed';
    host.style.left = '280px';
    host.style.top = '48px';
    host.style.zIndex = '20';
    document.body.appendChild(host);

    const custom = {
      name: '自作ドット',
      dotSize: 6,
      spacing: 10,
      gradientStart: 100,
      gradientEnd: 0,
      gradientAngle: 0,
    };
    const studio = createCanvasStudio({
      container: host,
      imageSize: { width: 480, height: 360 },
      widgetSize: { width: 800, height: 680 },
      profile: {
        layers: [{ name: '背景', blendMode: 'normal', fill: '#ffffff' }],
        activeLayer: 0,
        palette: ['#111827', '#ef4444', '#facc15'],
        color: '#111827',
        tone: {
          pattern: 'custom',
          density: 50,
          foreground: '#ef4444',
          background: '#facc15',
          custom,
        },
        customTones: [custom],
        toneSelected: true,
        brushSize: 20,
        colorBoundary: 24,
        tool: 'brush',
      },
    });
    window.__embedCustomToneStudio = studio;

    const shadow = host.shadowRoot;
    const links = [...shadow.querySelectorAll('link[rel="stylesheet"]')];
    await Promise.all(links.map((link) => {
      if (link.sheet) return Promise.resolve();
      return new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    }));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));

    const profile = studio.getProfile();
    return {
      tone: profile.tone,
      customTones: profile.customTones,
      toneSelected: profile.toneSelected,
      strokeRule: shadow.getElementById('stroke-rule').textContent,
      toneCurrentLabel: shadow.getElementById('tone-current-label').textContent,
      selectedToneLabels: [...shadow.querySelectorAll('.tone-swatch.selected')]
        .map((button) => button.getAttribute('aria-label')),
      customSwatchCount: shadow.querySelectorAll('.tone-swatch-custom').length,
      toneDensityDisabled: shadow.getElementById('tone-density').disabled,
      toneDensityOutput: shadow.getElementById('tone-density-output').textContent,
      canvasWidth: shadow.getElementById('canvas').width,
      canvasHeight: shadow.getElementById('canvas').height,
    };
  });

  assert.deepEqual(
    customToneSetup.tone,
    {
      pattern: 'custom',
      density: 50,
      foreground: '#ef4444',
      background: '#facc15',
      custom: {
        name: '自作ドット',
        dotSize: 6,
        spacing: 10,
        gradientStart: 100,
        gradientEnd: 0,
        gradientAngle: 0,
      },
    },
    'Profile custom tone fields are normalized',
  );
  assert.deepEqual(customToneSetup.customTones, [customToneSetup.tone.custom], 'Profile custom tone list is mounted');
  assert.equal(customToneSetup.toneSelected, true, 'Profile selects the custom screen tone');
  assert.equal(customToneSetup.customSwatchCount, 1, 'Profile custom tone appears as one palette swatch');
  assert.deepEqual(customToneSetup.selectedToneLabels, ['自作ドット 自作スクリーントーン']);
  assert.equal(customToneSetup.toneDensityDisabled, true, 'Custom profile tone disables preset density');
  assert.equal(customToneSetup.toneDensityOutput, '—');
  assert.match(
    customToneSetup.strokeRule,
    /スクリーントーン 自作ドット \(ドット 6px \/ 間隔 10px \/ グラデーション 100%→0%・0°\)/,
  );
  assert.equal(customToneSetup.canvasWidth, 480);
  assert.equal(customToneSetup.canvasHeight, 360);

  await drawEmbedStroke(
    { x: 260, y: 305 },
    { x: 360, y: 305 },
    20,
    '#embed-custom-tone-host #canvas',
  );
  await drawEmbedStroke(
    { x: 379, y: 305 },
    { x: 479, y: 305 },
    20,
    '#embed-custom-tone-host #canvas',
  );
  const customTonePixels = await page.evaluate(() => {
    const rgba = window.__embedCustomToneStudio.exportRGBA();
    const width = 480;
    const count = (x, y, w, h) => {
      const stats = { red: 0, yellow: 0, other: 0, total: 0 };
      for (let py = y; py < y + h; py += 1) {
        for (let px = x; px < x + w; px += 1) {
          const offset = (py * width + px) * 4;
          const pixel = Array.from(rgba.slice(offset, offset + 4));
          stats.total += 1;
          if (pixel[0] === 239 && pixel[1] === 68 && pixel[2] === 68 && pixel[3] === 255) {
            stats.red += 1;
          } else if (pixel[0] === 250 && pixel[1] === 204 && pixel[2] === 21 && pixel[3] === 255) {
            stats.yellow += 1;
          } else {
            stats.other += 1;
          }
        }
      }
      return stats;
    };
    return {
      left: count(260, 295, 100, 20),
      right: count(379, 295, 100, 20),
    };
  });
  assert.equal(customTonePixels.left.other, 0, 'Custom profile tone left stroke uses only ink colors');
  assert.equal(customTonePixels.right.other, 0, 'Custom profile tone right stroke uses only ink colors');
  assert.ok(customTonePixels.left.red > 0, 'Custom profile tone paints large foreground dots on the high-coverage side');
  assert.ok(customTonePixels.left.yellow > 0, 'Custom profile tone paints base ink on the high-coverage side');
  assert.ok(customTonePixels.right.red > 0, 'Custom profile tone keeps small center dots near the low-coverage side');
  assert.ok(customTonePixels.right.yellow > 0, 'Custom profile tone paints base ink near the low-coverage side');
  assert.ok(
    customTonePixels.left.red > customTonePixels.right.red,
    'Custom profile tone gradient reduces foreground dot coverage toward the end',
  );
  assert.ok(
    customTonePixels.right.yellow > customTonePixels.left.yellow,
    'Custom profile tone gradient increases base-ink coverage toward the end',
  );

  const customToneCleanup = await page.evaluate(() => {
    window.__embedCustomToneStudio.destroy();
    const host = document.getElementById('embed-custom-tone-host');
    const children = host.shadowRoot.children.length;
    const width = host.style.width;
    host.remove();
    return { children, width };
  });
  assert.equal(customToneCleanup.children, 0, 'Destroy clears the custom-tone-profile widget');
  assert.equal(customToneCleanup.width, '', 'Destroy restores the custom-tone-profile host style');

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

  assert.equal(initialFloating.count, 4, 'Palette, tools, layers, and minimap are floating windows');
  assert.equal(initialFloating.resizeHandles, 4, 'Every floating window has a resize handle');
  assert.equal(initialFloating.layerPointerEvents, 'none', 'The floating layer passes canvas events through');
  assert.equal(initialFloating.layerWidth, 1400, 'Floating windows are bounded by the canvas stage');
  const initialPalette = initialFloating.windows.find((windowElement) => windowElement.id === 'window-palette');
  const initialTools = initialFloating.windows.find((windowElement) => windowElement.id === 'window-tools');
  assert.equal(initialPalette.left, 16, 'Palette starts away from the outer left boundary');
  assert.equal(initialPalette.top, 16);
  assert.equal(initialPalette.width, 360);
  assert.equal(initialPalette.height, 670, 'Standalone palette height includes all tone controls without clipping');
  assert.equal(initialTools.left, 1004, 'Tools start inset from the outer right boundary');
  assert.equal(initialTools.top, 16);
  assert.equal(initialTools.width, 380);
  assert.equal(initialTools.height, 370);
  const initialMinimap = initialFloating.windows.find((windowElement) => windowElement.id === 'window-minimap');
  assert.equal(initialMinimap.left, 580, 'Minimap is centered in the gap between palette and tools');
  assert.equal(initialMinimap.top, 16);
  assert.equal(initialMinimap.width, 220);
  assert.equal(initialMinimap.height, 230);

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
  assert.equal(expandedPalette.height, 710, 'Palette grows vertically via the resize handle');

  await dragWindowPart('window-palette', '.window-resize-handle', -800, -800);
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
  await clearOpfsWorkspace();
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

  await openLayerSettings('.layer-row.active');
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
  assert.equal(
    await page.locator('#layer-settings-dialog').evaluate((element) => element.open),
    true,
    'Text settings are edited in the layer settings dialog',
  );
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.match(
    await page.locator('#history-label').textContent(),
    /テキストを変更/,
    'Text dialog save creates one history command',
  );

  assert.equal(await page.locator('#text-x').inputValue(), '200');
  assert.equal(await page.locator('#text-y').inputValue(), '300');
  assert.equal(await page.locator('#text-fill').inputValue(), '#ef4444');

  // Edit lock rejects text changes saved from the dialog and keeps it open so
  // the draft can be corrected or discarded without mutating the model.
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-edit-lock').check();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  await openLayerSettings('.layer-row.active');
  await page.locator('#text-content').fill('LOCKED EDIT');
  await page.locator('#layer-settings-save').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('#layer-settings-dialog').evaluate((element) => element.open),
    true,
    'Rejected locked text edit keeps the settings dialog open',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /編集ロック中のテキストレイヤーではテキスト設定を変更できません/,
    'Locked text edit reports the rejection',
  );
  await cancelLayerSettings();
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-edit-lock').uncheck();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('#text-content').inputValue(),
    'HELLO\nWORLD',
    'Unlocking restores the original saved text model',
  );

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

  // Layer-unit movement mode translates the text model and its raster together.
  await page.locator('#layer-move-mode-btn').click();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#layer-move-mode-btn').getAttribute('aria-pressed'), 'true');
  assert.match(
    await page.locator('#stroke-rule').textContent(),
    /テキストレイヤー全体を移動/,
    'Layer move mode rule mentions whole-text-layer movement',
  );
  await page.evaluate(() => {
    for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = 'hidden';
  });
  try {
    await drawStroke({ x: 512, y: 512 }, { x: 612, y: 562 }, 10);
  } finally {
    await page.evaluate(() => {
      for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = '';
    });
  }
  assert.match(
    await page.locator('#history-label').textContent(),
    /レイヤーを移動: テキスト 1/,
    'Text-layer drag is recorded as one layer move command',
  );
  assert.equal(await page.locator('#text-x').inputValue(), '400', 'Layer drag updates the text model x');
  assert.equal(await page.locator('#text-y').inputValue(), '400', 'Layer drag updates the text model y');

  await page.locator('#layer-move-mode-btn').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#text-x').inputValue(), '401', 'Arrow key translates the text layer x');
  await page.keyboard.press('Shift+ArrowDown');
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#text-y').inputValue(), '410', 'Shift+ArrowDown translates the text layer y');

  for (let step = 0; step < 2; step += 1) {
    await page.locator('#undo-btn').click();
    await page.waitForTimeout(80);
  }
  assert.equal(await page.locator('#text-x').inputValue(), '400', 'Undo arrow moves returns the text x');
  assert.equal(await page.locator('#text-y').inputValue(), '400', 'Undo arrow moves returns the text y');
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#text-x').inputValue(), '300', 'Undo layer drag restores the prior text x');
  assert.equal(await page.locator('#text-y').inputValue(), '350', 'Undo layer drag restores the prior text y');

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#text-x').inputValue(), '400', 'Redo layer drag restores moved text x');
  assert.equal(await page.locator('#text-y').inputValue(), '400', 'Redo layer drag restores moved text y');
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(80);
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

  /* ---------- Window minimize / restore ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(150);

  const initialWindowControls = await page.evaluate(() => {
    const windows = [...document.querySelectorAll('.floating-window')];
    return {
      count: windows.length,
      minimizeButtons: document.querySelectorAll('.window-minimize-btn').length,
      restoreButtons: document.querySelectorAll('.window-restore-btn').length,
      restoreHidden: [...document.querySelectorAll('.window-restore-btn')].every((button) => button.hidden),
      geometry: windows.map((windowElement) => ({
        id: windowElement.id,
        left: Number.parseFloat(windowElement.style.left),
        top: Number.parseFloat(windowElement.style.top),
        width: Number.parseFloat(windowElement.style.width),
        height: Number.parseFloat(windowElement.style.height),
      })),
      bodyDisplay: document.getElementById('window-palette').querySelector('.window-body') && getComputedStyle(document.getElementById('window-palette').querySelector('.window-body')).display,
    };
  });
  assert.equal(initialWindowControls.count, 4, 'Four floating tool windows are available');
  assert.equal(initialWindowControls.minimizeButtons, 4, 'Every tool window has a minimize button');
  assert.equal(initialWindowControls.restoreButtons, 4, 'Every tool window has a restore button');
  assert.equal(initialWindowControls.restoreHidden, true, 'Restore buttons start hidden until minimized');

  await page.locator('#window-palette .window-minimize-btn').click();
  await page.waitForTimeout(80);
  const minimizedPalette = await page.evaluate(() => {
    const windowElement = document.getElementById('window-palette');
    const body = windowElement.querySelector('.window-body');
    return {
      minimized: windowElement.classList.contains('minimized'),
      height: Number.parseFloat(windowElement.style.height),
      bodyDisplay: getComputedStyle(body).display,
      minimizeHidden: windowElement.querySelector('.window-minimize-btn').hidden,
      restoreHidden: windowElement.querySelector('.window-restore-btn').hidden,
      titlebarHeight: windowElement.querySelector('.window-titlebar').getBoundingClientRect().height,
    };
  });
  assert.equal(minimizedPalette.minimized, true, 'Minimize collapses the palette window');
  assert.equal(minimizedPalette.bodyDisplay, 'none', 'Minimized window body is hidden');
  assert.equal(minimizedPalette.minimizeHidden, true, 'Minimize button is hidden while minimized');
  assert.equal(minimizedPalette.restoreHidden, false, 'Restore button appears while minimized');
  assert.ok(minimizedPalette.height < initialWindowControls.geometry.find((entry) => entry.id === 'window-palette').height, 'Minimized window shrinks to its titlebar');

  await page.locator('#window-palette .window-restore-btn').click();
  await page.waitForTimeout(80);
  const restoredPalette = await page.evaluate(() => {
    const windowElement = document.getElementById('window-palette');
    const body = windowElement.querySelector('.window-body');
    return {
      minimized: windowElement.classList.contains('minimized'),
      left: Number.parseFloat(windowElement.style.left),
      top: Number.parseFloat(windowElement.style.top),
      width: Number.parseFloat(windowElement.style.width),
      height: Number.parseFloat(windowElement.style.height),
      bodyDisplay: getComputedStyle(body).display,
      minimizeHidden: windowElement.querySelector('.window-minimize-btn').hidden,
      restoreHidden: windowElement.querySelector('.window-restore-btn').hidden,
    };
  });
  const initialPaletteGeometry = initialWindowControls.geometry.find((entry) => entry.id === 'window-palette');
  assert.equal(restoredPalette.minimized, false, 'Restore returns the palette window');
  assert.deepEqual(
    { left: restoredPalette.left, top: restoredPalette.top, width: restoredPalette.width, height: restoredPalette.height },
    {
      left: initialPaletteGeometry.left,
      top: initialPaletteGeometry.top,
      width: initialPaletteGeometry.width,
      height: initialPaletteGeometry.height,
    },
    'Restore returns the palette to its previous geometry',
  );
  assert.notEqual(restoredPalette.bodyDisplay, 'none', 'Restored window body is visible');
  assert.equal(restoredPalette.minimizeHidden, false, 'Minimize button is visible after restore');
  assert.equal(restoredPalette.restoreHidden, true, 'Restore button hides after restore');

  for (const button of await page.locator('.window-minimize-btn').all()) {
    await button.click();
    await page.waitForTimeout(50);
  }
  assert.equal(await page.locator('.floating-window.minimized').count(), 4, 'All four tool windows can be minimized');
  assert.equal(await page.locator('.window-restore-btn:visible').count(), 4, 'All four restore buttons become visible');
  for (const button of await page.locator('.window-restore-btn').all()) {
    await button.click();
    await page.waitForTimeout(50);
  }
  assert.equal(await page.locator('.floating-window.minimized').count(), 0, 'All four tool windows restore');
  assert.equal(await page.locator('.window-restore-btn:visible').count(), 0, 'Restore buttons hide again');

  /* ---------- Zoom slider, paired buttons, shortcuts, and minimap drag ---------- */
  const zoomInitial = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      slider: document.getElementById('zoom-slider').value,
      output: document.getElementById('zoom-output').textContent,
      canvasWidth: canvas.getBoundingClientRect().width,
      canvasHeight: canvas.getBoundingClientRect().height,
      scrollBehavior: getComputedStyle(document.getElementById('canvas-viewport')).scrollBehavior,
      outDisabled: document.getElementById('zoom-out-btn').disabled,
      inDisabled: document.getElementById('zoom-in-btn').disabled,
      resetDisabled: document.getElementById('zoom-reset-btn').disabled,
    };
  });
  assert.equal(zoomInitial.slider, '100');
  assert.equal(zoomInitial.output, '100%');
  assert.equal(zoomInitial.outDisabled, false);
  assert.equal(zoomInitial.inDisabled, false);
  assert.equal(zoomInitial.resetDisabled, true);
  assert.equal(zoomInitial.scrollBehavior, 'auto', 'Minimap scrolling is immediate (no smooth animation)');

  await setRange('#zoom-slider', 200);
  await page.waitForTimeout(100);
  const zoom200 = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    const viewport = document.getElementById('canvas-viewport');
    return {
      slider: document.getElementById('zoom-slider').value,
      output: document.getElementById('zoom-output').textContent,
      canvasWidth: canvas.getBoundingClientRect().width,
      canvasHeight: canvas.getBoundingClientRect().height,
      scrollWidth: viewport.scrollWidth,
      clientWidth: viewport.clientWidth,
      overlayLeft: document.getElementById('minimap-viewport').style.left,
      overlayTop: document.getElementById('minimap-viewport').style.top,
      overlayWidth: document.getElementById('minimap-viewport').style.width,
      overlayHeight: document.getElementById('minimap-viewport').style.height,
    };
  });
  assert.equal(zoom200.slider, '200');
  assert.equal(zoom200.output, '200%');
  assert.ok(Math.abs(zoom200.canvasWidth - zoomInitial.canvasWidth * 2) <= 2, 'Zoom slider doubles canvas CSS width');
  assert.ok(Math.abs(zoom200.canvasHeight - zoomInitial.canvasHeight * 2) <= 2, 'Zoom slider doubles canvas CSS height');
  assert.ok(zoom200.scrollWidth > zoom200.clientWidth, 'Zoomed canvas is wider than the visible viewport');
  assert.ok(Number.parseFloat(zoom200.overlayWidth) < 180, 'Visible-region rectangle shrinks when zoomed in');

  await page.locator('#zoom-in-btn').click();
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-output').textContent(), '210%', 'Zoom-in button steps by 10 percentage points');
  await page.locator('#zoom-out-btn').click();
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-output').textContent(), '200%', 'Zoom-out button steps by 10 percentage points');
  await page.locator('#zoom-reset-btn').click();
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-slider').inputValue(), '100', 'Reset button returns zoom to 100%');

  await setRange('#zoom-slider', 50);
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-out-btn').isDisabled(), true, 'Zoom-out is disabled at 50%');
  await setRange('#zoom-slider', 400);
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-in-btn').isDisabled(), true, 'Zoom-in is disabled at 400%');
  await page.locator('#zoom-reset-btn').click();
  await page.waitForTimeout(60);

  // Keyboard zoom shortcuts use the same modifier convention as undo/redo.
  await page.keyboard.press('Control+=');
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-output').textContent(), '110%', 'Ctrl+= zooms in by 10%');
  await page.keyboard.press('Control+-');
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-output').textContent(), '100%', 'Ctrl+- zooms out by 10%');
  await setRange('#zoom-slider', 200);
  await page.waitForTimeout(60);
  await page.keyboard.press('Control+0');
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#zoom-slider').inputValue(), '100', 'Ctrl+0 resets zoom to 100%');

  // Drag the visible-region rectangle at 300% and verify direct scrolling.
  await setRange('#zoom-slider', 300);
  await page.waitForTimeout(100);
  const overlayBefore = await page.locator('#minimap-viewport').boundingBox();
  assert.ok(overlayBefore && overlayBefore.width > 0 && overlayBefore.height > 0, 'Minimap visible-region rectangle must be draggable');
  const scrollBefore = await page.evaluate(() => ({
    scrollLeft: document.getElementById('canvas-viewport').scrollLeft,
    scrollTop: document.getElementById('canvas-viewport').scrollTop,
    overlayLeft: Number.parseFloat(document.getElementById('minimap-viewport').style.left),
    overlayTop: Number.parseFloat(document.getElementById('minimap-viewport').style.top),
  }));
  await page.mouse.move(overlayBefore.x + overlayBefore.width / 2, overlayBefore.y + overlayBefore.height / 2);
  await page.mouse.down();
  await page.mouse.move(overlayBefore.x + overlayBefore.width / 2 + 30, overlayBefore.y + overlayBefore.height / 2 + 20);
  const scrollImmediately = await page.evaluate(() => ({
    scrollLeft: document.getElementById('canvas-viewport').scrollLeft,
    scrollTop: document.getElementById('canvas-viewport').scrollTop,
    overlayLeft: Number.parseFloat(document.getElementById('minimap-viewport').style.left),
    overlayTop: Number.parseFloat(document.getElementById('minimap-viewport').style.top),
  }));
  await page.mouse.up();
  await page.waitForTimeout(120);
  const scrollSettled = await page.evaluate(() => ({
    scrollLeft: document.getElementById('canvas-viewport').scrollLeft,
    scrollTop: document.getElementById('canvas-viewport').scrollTop,
    overlayLeft: Number.parseFloat(document.getElementById('minimap-viewport').style.left),
    overlayTop: Number.parseFloat(document.getElementById('minimap-viewport').style.top),
  }));
  assert.ok(scrollImmediately.scrollLeft > scrollBefore.scrollLeft, 'Dragging the minimap rectangle scrolls horizontally immediately');
  assert.ok(scrollImmediately.scrollTop > scrollBefore.scrollTop, 'Dragging the minimap rectangle scrolls vertically immediately');
  assert.ok(scrollImmediately.overlayLeft > scrollBefore.overlayLeft, 'Minimap visible-region rectangle follows horizontal scroll');
  assert.ok(scrollImmediately.overlayTop > scrollBefore.overlayTop, 'Minimap visible-region rectangle follows vertical scroll');
  assert.equal(scrollSettled.scrollLeft, scrollImmediately.scrollLeft, 'Scroll position is direct, without animation settling');
  assert.equal(scrollSettled.scrollTop, scrollImmediately.scrollTop, 'Scroll position is direct, without animation settling');
  await page.locator('#zoom-reset-btn').click();
  await page.waitForTimeout(60);

  /* ---------- Brush and eraser presets + preset settings dialog ---------- */
  const brushPresetChips = await page.evaluate(() => [...document.querySelectorAll('#size-presets .preset-chip')].map((button) => ({
    tool: button.dataset.presetTool,
    size: button.dataset.size,
    color: button.dataset.color,
    name: button.querySelector('.preset-name').textContent,
    pressed: button.getAttribute('aria-pressed'),
  })));
  assert.equal(brushPresetChips.length, 5, 'Five brush presets are offered');
  assert.deepEqual(brushPresetChips.map((chip) => chip.size), ['2', '8', '16', '32', '64'], 'Brush preset sizes');
  assert.deepEqual(brushPresetChips.map((chip) => chip.color), ['#111827', '#111827', '#ef4444', '#3b82f6', '#111827'], 'Brush preset colors');
  assert.deepEqual(brushPresetChips.map((chip) => chip.pressed), ['false', 'true', 'false', 'false', 'false'], 'Standard preset starts selected');

  await page.locator('#size-presets .preset-chip[data-preset-index="2"]').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#brush-size').inputValue(), '16', 'Brush preset switches the diameter');
  assert.match(await page.locator('#stroke-rule').textContent(), /#EF4444/, 'Brush preset switches the drawing color');
  assert.equal(await page.locator('#size-presets .preset-chip[data-preset-index="2"]').getAttribute('aria-pressed'), 'true');

  await page.locator('#size-presets .preset-chip[data-preset-index="3"]').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#brush-size').inputValue(), '32');
  assert.match(await page.locator('#stroke-rule').textContent(), /#3B82F6/);

  await page.locator('#tool-eraser').click();
  await page.waitForTimeout(80);
  const eraserPresetChips = await page.evaluate(() => [...document.querySelectorAll('#size-presets .preset-chip')].map((button) => ({
    tool: button.dataset.presetTool,
    size: button.dataset.size,
    color: button.dataset.color,
    name: button.querySelector('.preset-name').textContent,
  })));
  assert.equal(eraserPresetChips.length, 5, 'Five eraser presets are offered');
  assert.ok(eraserPresetChips.every((chip) => chip.tool === 'eraser'), 'Eraser tool shows its own presets');
  assert.deepEqual(eraserPresetChips.map((chip) => chip.size), ['2', '8', '16', '32', '64'], 'Eraser preset sizes');
  assert.deepEqual(eraserPresetChips.map((chip) => chip.color), ['#94a3b8', '#94a3b8', '#facc15', '#f97316', '#ef4444'], 'Eraser preset colors');
  await page.locator('#size-presets .preset-chip[data-preset-index="2"]').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#brush-size').inputValue(), '16', 'Eraser preset switches the eraser diameter');

  await page.locator('#tool-brush').click();
  await page.waitForTimeout(60);
  await page.locator('#preset-edit-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#preset-dialog').evaluate((element) => element.open), true, 'Preset settings dialog opens');
  assert.equal(await page.locator('#preset-setting-list .preset-setting-row').count(), 5, 'Brush tab lists five editable presets');

  const brushRow0 = page.locator('#preset-setting-list .preset-setting-row[data-preset-index="0"]');
  await brushRow0.locator('.preset-setting-name').fill('');
  await page.locator('#preset-save').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#preset-dialog').evaluate((element) => element.open), true, 'Invalid preset keeps the dialog open');
  assert.match(await page.locator('#toast').textContent(), /1 to 24 characters/, 'Empty preset name is rejected');

  await brushRow0.locator('.preset-setting-name').fill('細線');
  await setRange('#preset-setting-list .preset-setting-row[data-preset-index="0"] .preset-setting-size', 4);
  await setColorInput('#preset-setting-list .preset-setting-row[data-preset-index="0"]', '.preset-setting-color', '#00aabb');

  await page.locator('#preset-tab-eraser').click();
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#preset-tab-eraser').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#preset-setting-list .preset-setting-row').count(), 5, 'Eraser tab lists five editable presets');
  const eraserRow1 = page.locator('#preset-setting-list .preset-setting-row[data-preset-index="1"]');
  await eraserRow1.locator('.preset-setting-name').fill('消し');
  await setRange('#preset-setting-list .preset-setting-row[data-preset-index="1"] .preset-setting-size', 10);
  await setColorInput('#preset-setting-list .preset-setting-row[data-preset-index="1"]', '.preset-setting-color', '#ff8800');
  await page.locator('#preset-save').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#preset-dialog').evaluate((element) => element.open), false, 'Valid preset settings are saved and dialog closes');
  assert.match(await page.locator('#toast').textContent(), /プリセットを保存しました/, 'Preset save reports success');

  await page.locator('#tool-brush').click();
  await page.waitForTimeout(60);
  const savedBrushChips = await page.evaluate(() => [...document.querySelectorAll('#size-presets .preset-chip')].map((button) => ({
    size: button.dataset.size,
    color: button.dataset.color,
    name: button.querySelector('.preset-name').textContent,
  })));
  assert.deepEqual(savedBrushChips[0], { size: '4', color: '#00aabb', name: '細線' }, 'Edited brush preset updates the chip');
  await page.locator('#size-presets .preset-chip[data-preset-index="0"]').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#brush-size').inputValue(), '4', 'Edited brush preset applies its size');
  assert.match(await page.locator('#stroke-rule').textContent(), /#00AABB/, 'Edited brush preset applies its color');

  await page.locator('#tool-eraser').click();
  await page.waitForTimeout(60);
  const savedEraserChips = await page.evaluate(() => [...document.querySelectorAll('#size-presets .preset-chip')].map((button) => ({
    size: button.dataset.size,
    color: button.dataset.color,
    name: button.querySelector('.preset-name').textContent,
  })));
  assert.deepEqual(savedEraserChips[1], { size: '10', color: '#ff8800', name: '消し' }, 'Edited eraser preset updates the chip');
  await page.locator('#size-presets .preset-chip[data-preset-index="1"]').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#brush-size').inputValue(), '10', 'Edited eraser preset applies its size');

  /* ---------- New-canvas size and layer presets ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(150);
  await page.locator('#new-canvas-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), true, 'New-canvas preset dialog opens');
  assert.equal(await page.locator('#new-size-presets .new-size-preset').count(), 4, 'New-canvas dialog offers size presets');
  await page.locator('#new-size-presets .new-size-preset[data-width="1920"]').click();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#new-canvas-width').inputValue(), '1920');
  assert.equal(await page.locator('#new-canvas-height').inputValue(), '1080');
  assert.match(await page.locator('#dialog-description').textContent(), /1920 × 1080 px/);

  await page.locator('#new-preset-add-layer').click();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#new-preset-layer-list .new-preset-layer-row').count(), 2, 'A layer preset row is added at the top');

  const topRow = page.locator('#new-preset-layer-list .new-preset-layer-row[data-index="0"]');
  await topRow.locator('.new-layer-name').fill('最上');
  await topRow.locator('.new-layer-blend').selectOption('multiply');
  await topRow.locator('.new-layer-edit-lock').check();
  await topRow.locator('.new-layer-fixed-color-lock').check();
  await setColorInput('#new-preset-layer-list .new-preset-layer-row[data-index="0"]', '.new-layer-fixed-color', '#0ea5e9');

  const redImageDataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 64, 32);
    return canvas.toDataURL('image/png');
  });
  const redImageBytes = Buffer.from(redImageDataUrl.split(',')[1], 'base64');
  await topRow.locator('.new-layer-image-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: redImageBytes,
  });
  await page.waitForTimeout(80);
  assert.equal(await topRow.locator('.new-layer-image-name').textContent(), 'red-image.png', 'Initial image filename is shown in the preset row');
  assert.equal(await topRow.locator('.new-layer-image-clear').isVisible(), true, 'Initial image can be cleared');

  await page.locator('#new-preset-add-layer').click();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#new-preset-layer-list .new-preset-layer-row').count(), 3, 'Three layer preset rows are configured');
  const middleRow = page.locator('#new-preset-layer-list .new-preset-layer-row[data-index="0"]');
  await middleRow.locator('.new-layer-name').fill('中間');
  await middleRow.locator('.new-layer-blend').selectOption('subtract');
  await middleRow.locator('.new-layer-fixed-color-lock').check();
  await setColorInput('#new-preset-layer-list .new-preset-layer-row[data-index="0"]', '.new-layer-fixed-color', '#00ff00');

  // Reorder rows: move the new middle row down, then up, then down again.
  await page.locator('#new-preset-layer-list .new-preset-layer-row[data-index="0"] .new-layer-move-btn[data-new-layer-action="move-down"]').click();
  await page.waitForTimeout(50);
  assert.deepEqual(
    await page.evaluate(() => [...document.querySelectorAll('.new-layer-name')].map((input) => input.value)),
    ['最上', '中間', '背景'],
    'Move-down reorders layer presets top-to-bottom',
  );
  await page.locator('#new-preset-layer-list .new-preset-layer-row[data-index="1"] .new-layer-move-btn[data-new-layer-action="move-up"]').click();
  await page.waitForTimeout(50);
  assert.deepEqual(
    await page.evaluate(() => [...document.querySelectorAll('.new-layer-name')].map((input) => input.value)),
    ['中間', '最上', '背景'],
    'Move-up reorders layer presets top-to-bottom',
  );
  await page.locator('#new-preset-layer-list .new-preset-layer-row[data-index="0"] .new-layer-move-btn[data-new-layer-action="move-down"]').click();
  await page.waitForTimeout(50);
  assert.deepEqual(
    await page.evaluate(() => [...document.querySelectorAll('.new-layer-name')].map((input) => input.value)),
    ['最上', '中間', '背景'],
  );

  await page.locator('#dialog-confirm').click();
  await page.waitForFunction(() => !document.getElementById('new-canvas-dialog').open, null, { timeout: 5000 });
  await page.waitForTimeout(220);

  assert.equal(await page.locator('#doc-size-pill').textContent(), '1920 × 1080 px', 'New canvas uses the size preset');
  assert.equal(await page.locator('.layer-row').count(), 3, 'New canvas creates the configured layers');
  const createdLayerRows = await page.evaluate(() => {
    const profileLayers = [...window.__canvasStudio.getProfile().layers].reverse();
    return [...document.querySelectorAll('.layer-row')].map((row, index) => ({
      name: row.querySelector('.layer-name').value,
      blend: profileLayers[index].blendMode,
      editLocked: profileLayers[index].editLocked,
      locked: profileLayers[index].strokeColorLocked,
      fixed: profileLayers[index].fixedColor,
      active: row.classList.contains('active'),
    }));
  });
  assert.deepEqual(createdLayerRows.map(({ name }) => name), ['最上', '中間', '背景'], 'Configured layer order is applied top-to-bottom');
  assert.deepEqual(createdLayerRows.map(({ blend }) => blend), ['multiply', 'subtract', 'normal'], 'Configured blend modes are applied');
  assert.deepEqual(createdLayerRows.map(({ editLocked }) => editLocked), [true, false, false], 'Configured edit locks are applied');
  assert.deepEqual(createdLayerRows.map(({ locked }) => locked), [true, true, false], 'Configured fixed-color locks are applied');
  assert.deepEqual(createdLayerRows.map(({ fixed }) => fixed), ['#0ea5e9', '#00ff00', '#111827']);
  assert.equal(createdLayerRows[0].active, true, 'The top configured layer is active');
  assert.equal(await page.locator('#active-layer-pill').textContent(), '最上');
  assert.equal(await page.locator('#undo-btn').isDisabled(), true, 'A preset-created canvas starts with empty history');
  assert.match(await page.locator('#stroke-rule').textContent(), /編集ロック/, 'Locked active layer is reported in the stroke rule');

  // The initial image is contain-fitted centered with no upscaling (64x32 in 1920x1080), and the multiply layer paints red over the white base.
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Initial image is loaded into the configured layer at canvas center');
  assert.deepEqual(await pixel(0, 0), [255, 255, 255, 255], 'Canvas background remains white outside the initial image');

  // Edit lock blocks strokes, clearing, and preserves history until unlocked.
  await drawDot({ x: 960, y: 540 });
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Brush stroke is blocked on an edit-locked layer');
  assert.equal(await page.locator('#undo-btn').isDisabled(), true, 'Blocked stroke does not alter history');
  await page.locator('#clear-layer-btn').click();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#toast').textContent(), /編集ロック/, 'Clear action is rejected while the layer is edit-locked');
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Clear action does not remove locked-layer pixels');

  // Layer-unit movement mode also rejects drags and arrow keys on a locked layer.
  await page.locator('#layer-move-mode-btn').click();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#layer-move-mode-btn').getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => {
    for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = 'hidden';
  });
  try {
    await drawStroke({ x: 960, y: 540 }, { x: 990, y: 540 }, 10);
  } finally {
    await page.evaluate(() => {
      for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = '';
    });
  }
  assert.match(await page.locator('#toast').textContent(), /編集ロック/, 'Locked layer rejects a drag move');
  assert.equal(await page.locator('#undo-btn').isDisabled(), true, 'Rejected drag move does not enter history');
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Rejected drag move preserves locked-layer pixels');

  await page.locator('#layer-move-mode-btn').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(60);
  assert.match(await page.locator('#toast').textContent(), /編集ロック/, 'Locked layer rejects arrow-key movement');
  assert.equal(await page.locator('#undo-btn').isDisabled(), true, 'Rejected arrow move does not enter history');
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Rejected arrow move preserves locked-layer pixels');

  // Range selection is rejected while locked, even though the canvas center is free of floating windows.
  await page.locator('#tool-color-select').click();
  await page.waitForTimeout(50);
  await page.evaluate(() => {
    for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = 'hidden';
  });
  try {
    await drawDot({ x: 960, y: 540 });
  } finally {
    await page.evaluate(() => {
      for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = '';
    });
  }
  assert.match(await page.locator('#toast').textContent(), /範囲選択できません/, 'Selection is rejected while the layer is edit-locked');
  assert.equal(await page.locator('#selection-status').textContent(), '選択範囲なし', 'Rejected selection does not create a selection');
  await page.locator('#tool-brush').click();
  await page.waitForTimeout(50);

  assert.equal(
    await page.locator('.layer-row.active .layer-edit-lock-input').count(),
    0,
    'Inline edit-lock checkbox is not editable in the normal layer row',
  );
  await openLayerSettings('.layer-row.active');
  assert.equal(await page.locator('#layer-settings-edit-lock').isChecked(), true);
  await page.locator('#layer-settings-edit-lock').uncheck();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.layer-row.active .layer-edit-lock-badge').count(),
    0,
    'Edit lock badge is removed after unlocking',
  );
  assert.match(await page.locator('#history-label').textContent(), /編集ロックを解除/, 'Edit-lock toggle is recorded as UNDO history');
  await drawDot({ x: 600, y: 300 });
  assert.deepEqual(await pixel(600, 300), [14, 165, 233, 255], 'Unlocked layer accepts strokes with its fixed color');

  // A stored selection can be rotated only while unlocked; re-locking rejects the
  // rotation operation, and clearing the selection removes its editing overlay.
  await page.locator('#tool-color-select').click();
  await page.waitForTimeout(50);
  await page.evaluate(() => {
    for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = 'hidden';
  });
  try {
    await drawDot({ x: 960, y: 540 });
  } finally {
    await page.evaluate(() => {
      for (const windowElement of document.querySelectorAll('.floating-window')) windowElement.style.visibility = '';
    });
  }
  assert.notEqual(await page.locator('#selection-status').textContent(), '選択範囲なし', 'Color selection is created on the unlocked layer');
  assert.equal(await page.locator('#rotate-selection-btn').isDisabled(), false);
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-edit-lock').check();
  await saveLayerSettings();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#history-label').textContent(), /編集をロック/, 'Re-locking is recorded in history');
  assert.equal(
    await page.locator('.layer-row.active .layer-edit-lock-badge').textContent(),
    '編集ロック',
    'Edit lock badge appears after re-locking',
  );
  await page.locator('#rotate-selection-btn').click();
  await page.waitForTimeout(80);
  assert.match(await page.locator('#toast').textContent(), /画像を回転できません/, 'Image rotation is rejected while the layer is edit-locked');
  await page.locator('#clear-selection-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#selection-status').textContent(), '選択範囲なし', 'Selection overlay can be cleared after the rejected rotation');
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Rejected rotation leaves image pixels unchanged');
  await page.locator('#tool-brush').click();
  await page.waitForTimeout(50);

  // Reopening the dialog restores the last accepted preset, including the image file.
  await page.locator('#new-canvas-btn').click();
  await page.waitForTimeout(80);
  const reopenedRows = await page.evaluate(() => [...document.querySelectorAll('.new-preset-layer-row')].map((row) => ({
    name: row.querySelector('.new-layer-name').value,
    blend: row.querySelector('.new-layer-blend').value,
    editLocked: row.querySelector('.new-layer-edit-lock').checked,
    locked: row.querySelector('.new-layer-fixed-color-lock').checked,
    fixed: row.querySelector('.new-layer-fixed-color').value,
    imageName: row.querySelector('.new-layer-image-name').textContent,
    hasClear: !row.querySelector('.new-layer-image-clear').hidden,
  })));
  assert.deepEqual(reopenedRows.map(({ name }) => name), ['最上', '中間', '背景'], 'Last accepted preset is retained for the next dialog');
  assert.deepEqual(reopenedRows.map(({ blend }) => blend), ['multiply', 'subtract', 'normal']);
  assert.deepEqual(reopenedRows.map(({ editLocked }) => editLocked), [true, false, false]);
  assert.deepEqual(reopenedRows.map(({ locked }) => locked), [true, true, false]);
  assert.deepEqual(reopenedRows.map(({ fixed }) => fixed), ['#0ea5e9', '#00ff00', '#111827']);
  assert.equal(reopenedRows[0].imageName, 'red-image.png', 'Accepted initial image file is retained');
  assert.equal(reopenedRows[0].hasClear, true);

  // A bad initial image fails before mutating the current canvas, so the existing
  // drawing and dialog contents remain intact.
  const reopenedTop = page.locator('.new-preset-layer-row[data-index="0"]');
  await reopenedTop.locator('.new-layer-image-file').setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not a png image'),
  });
  await page.waitForTimeout(80);
  await page.locator('#dialog-confirm').click();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), true, 'Failed image decode keeps the dialog open');
  assert.match(await page.locator('#toast').textContent(), /初期読み込み画像/, 'Failed initial image decode reports an error');
  assert.equal(await page.locator('#doc-size-pill').textContent(), '1920 × 1080 px', 'Failed new-canvas creation preserves the existing size');
  assert.deepEqual(await pixel(960, 540), [255, 0, 0, 255], 'Failed new-canvas creation preserves existing pixels');
  assert.equal(await page.locator('.layer-row').count(), 3, 'Failed new-canvas creation preserves existing layers');
  await page.locator('#dialog-cancel').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#new-canvas-dialog').evaluate((element) => element.open), false, 'New-canvas dialog can be cancelled after a failed image');

  /* ---------- Current-canvas image import ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(150);

  async function pngBytes(width, height, fill) {
    const dataUrl = await page.evaluate(({ canvasWidth, canvasHeight, fillColor }) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = fillColor;
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      return canvas.toDataURL('image/png');
    }, { canvasWidth: width, canvasHeight: height, fillColor: fill });
    return Buffer.from(dataUrl.split(',')[1], 'base64');
  }

  const importRedBytes = await pngBytes(64, 32, '#ff0000');
  const importLargeGreenBytes = await pngBytes(2048, 1024, '#00ff00');

  const layerNames = () => page.locator('.layer-name').evaluateAll((inputs) => inputs.map((input) => input.value));

  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('#image-import-dialog').evaluate((element) => element.open),
    true,
    'Image import dialog opens',
  );
  assert.equal(
    await page.locator('#image-import-confirm').isDisabled(),
    true,
    'Import cannot be confirmed before selecting a file',
  );
  assert.equal(
    await page.locator('#image-import-meta').textContent(),
    '画像ファイルを選択してください。',
    'Image dialog starts with a file-selection prompt',
  );

  await page.locator('#image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#image-import-confirm').isEnabled(), true, 'Confirm enables once a file is selected');
  assert.match(
    await page.locator('#image-import-meta').textContent(),
    /red-image\.png.*新しいレイヤー/,
    'Image dialog metadata reports filename and destination',
  );

  await page.locator('#image-import-cancel').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('#image-import-dialog').evaluate((element) => element.open),
    false,
    'Image import dialog can be cancelled',
  );
  assert.equal(
    await page.locator('#image-import-confirm').isDisabled(),
    true,
    'Cancel resets the image dialog file selection',
  );
  assert.equal(await page.locator('#image-import-meta').textContent(), '画像ファイルを選択してください。');

  // Default destination: add a transparent paint layer directly above the active
  // layer, centered on the document, with no enlargement of a small image.
  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.waitForTimeout(80);
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);

  assert.equal(
    await page.locator('#image-import-dialog').evaluate((element) => element.open),
    false,
    'Successful image import closes the dialog',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /画像「red-image\.png」を新しいレイヤー「red-image」へ読み込みました（64 × 32 px）/,
    'Import toast reports layer, filename, and drawn dimensions',
  );
  assert.match(
    await page.locator('#history-label').textContent(),
    /画像を読み込む: red-image\.png/,
    'Image import is recorded as one history command',
  );
  assert.deepEqual(
    await layerNames(),
    ['red-image', '背景'],
    'Imported image layer is inserted directly above the active layer',
  );
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'red-image');
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Small image is drawn centered at native size');
  assert.deepEqual(await pixel(479, 512), [255, 255, 255, 255], 'Native-size image does not enlarge or shift left');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['背景'], 'Undo removes the imported image layer');
  assert.equal(await page.locator('#active-layer-pill').textContent(), '背景', 'Undo restores the previously active layer');
  assert.deepEqual(await pixel(512, 512), [255, 255, 255, 255], 'Undo removes the imported pixels');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['red-image', '背景'], 'Redo restores the imported image layer');
  assert.equal(await page.locator('#active-layer-pill').textContent(), 'red-image');
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Redo restores the imported pixels');

  // A larger image is scaled down to fit while preserving aspect ratio and
  // staying centered.
  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'large-green.png',
    mimeType: 'image/png',
    buffer: importLargeGreenBytes,
  });
  await page.waitForTimeout(100);
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);
  assert.match(
    await page.locator('#toast').textContent(),
    /新しいレイヤー「large-green」へ読み込みました（1024 × 512 px）/,
    'Large image is scaled down to fit the document',
  );
  assert.deepEqual(
    await layerNames(),
    ['large-green', 'red-image', '背景'],
    'A new imported image layer is inserted above the current active layer',
  );
  assert.deepEqual(await pixel(512, 256), [0, 255, 0, 255], 'Scaled image reaches its centered top edge');
  assert.deepEqual(await pixel(512, 255), [255, 255, 255, 255], 'Scaled image does not move above its centered placement');
  assert.deepEqual(await pixel(0, 256), [0, 255, 0, 255], 'Scaled image fits the full document width');
  assert.deepEqual(await pixel(512, 768), [255, 255, 255, 255], 'Scaled image ends at its centered bottom edge');
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['red-image', '背景'], 'Undo removes the scaled image layer');
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Undo reveals the previous imported image layer');

  // Overlay and replace modes operate on the selected paint layer and preserve
  // existing content unless the layer is replaced. Undo/redo capture full pixels.
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(150);
  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#3b82f6';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(100);
  await setBrush(20);
  await drawStroke({ x: 100, y: 512 }, { x: 900, y: 512 }, 18);
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景']);
  assert.deepEqual(await pixel(400, 512), [59, 130, 246, 255], 'Selected paint layer contains a blue stroke');
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Blue stroke covers the document center');

  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.locator('#image-import-target').selectOption('active-overlay');
  await page.waitForTimeout(80);
  assert.match(
    await page.locator('#image-import-meta').textContent(),
    /選択中のレイヤーへ重ねる/,
    'Destination metadata reflects overlay mode',
  );
  assert.match(
    await page.locator('#image-import-hint').textContent(),
    /既存の画素の上へ画像を重ねます/,
    'Overlay hint names the selected paint layer',
  );
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);
  assert.match(
    await page.locator('#history-label').textContent(),
    /画像を読み込む（重ねる）: red-image\.png → レイヤー 1/,
    'Overlay import is recorded as one history command',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /画像「red-image\.png」をレイヤー「レイヤー 1」へ重ねました（64 × 32 px）/,
    'Overlay import toast reports the target layer',
  );
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Overlay image covers the document center');
  assert.deepEqual(await pixel(400, 512), [59, 130, 246, 255], 'Overlay preserves existing layer pixels outside the image');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Undo overlay restores the covered blue pixels');
  assert.deepEqual(await pixel(400, 512), [59, 130, 246, 255], 'Undo overlay preserves the rest of the stroke');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Redo overlay restores the centered image');
  assert.deepEqual(await pixel(400, 512), [59, 130, 246, 255], 'Redo overlay preserves existing layer pixels');

  // Return to the original blue stroke before replacing, so undo proves the
  // entire pre-replace raster is restored.
  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Undo overlay returns to the original blue layer');

  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.locator('#image-import-target').selectOption('active-replace');
  await page.waitForTimeout(80);
  assert.match(
    await page.locator('#image-import-hint').textContent(),
    /画素を画像で置き換えます/,
    'Replace hint explains that undo restores the layer',
  );
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);
  assert.match(
    await page.locator('#history-label').textContent(),
    /画像を読み込む（置き換え）: red-image\.png → レイヤー 1/,
    'Replace import is recorded as one history command',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /画像「red-image\.png」でレイヤー「レイヤー 1」を置き換えました（64 × 32 px）/,
    'Replace import toast reports the replaced layer',
  );
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Replace image covers the document center');
  assert.deepEqual(await pixel(400, 512), [255, 255, 255, 255], 'Replace clears the previous layer pixels');
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Replace keeps the layer stack unchanged');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Undo replace restores all old layer pixels');
  assert.deepEqual(await pixel(400, 512), [59, 130, 246, 255], 'Undo replace restores the blue stroke outside the image');
  await page.locator('#redo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Redo replace shows the centered image');
  assert.deepEqual(await pixel(400, 512), [255, 255, 255, 255], 'Redo replace clears pixels again');

  // A broken file fails during decode before mutating pixels, layers, or history.
  const historyBeforeFailedDecode = await page.locator('#history-label').textContent();
  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not a png image'),
  });
  await page.locator('#image-import-target').selectOption('active-overlay');
  await page.waitForTimeout(80);
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);
  assert.equal(
    await page.locator('#image-import-dialog').evaluate((element) => element.open),
    true,
    'Failed image decode keeps the dialog open',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /画像ファイルを読み込めませんでした/,
    'Failed image decode reports an error',
  );
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Failed decode preserves composite pixels');
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Failed decode preserves layer stack');
  assert.equal(
    await page.locator('#history-label').textContent(),
    historyBeforeFailedDecode,
    'Failed decode does not add a history command',
  );
  await page.locator('#image-import-cancel').click();
  await page.waitForTimeout(80);

  // Edit-locked layers reject overlay/replace imports before any mutation.
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-edit-lock').check();
  await saveLayerSettings();
  await page.waitForTimeout(120);
  const historyBeforeLockedImport = await page.locator('#history-label').textContent();
  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.locator('#image-import-target').selectOption('active-overlay');
  await page.waitForTimeout(80);
  assert.match(
    await page.locator('#image-import-hint').textContent(),
    /編集ロック中です/,
    'Locked-layer hint explains that import is unavailable',
  );
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);
  assert.equal(
    await page.locator('#image-import-dialog').evaluate((element) => element.open),
    true,
    'Rejected locked import keeps the dialog open',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /編集ロック中のレイヤーには画像を読み込めません/,
    'Locked active layer rejects overlay import',
  );
  assert.deepEqual(await pixel(512, 512), [255, 0, 0, 255], 'Locked import preserves composite pixels');
  assert.equal(
    await page.locator('#history-label').textContent(),
    historyBeforeLockedImport,
    'Locked import does not add a history command',
  );
  await page.locator('#image-import-cancel').click();
  await page.waitForTimeout(80);
  await openLayerSettings('.layer-row.active');
  await page.locator('#layer-settings-edit-lock').uncheck();
  await saveLayerSettings();
  await page.waitForTimeout(120);

  // Text layers cannot receive raster image imports.
  await page.locator('#add-text-layer-btn').click();
  await page.waitForTimeout(240);
  assert.deepEqual(await layerNames(), ['テキスト 1', 'レイヤー 1', '背景']);
  const historyBeforeTextImport = await page.locator('#history-label').textContent();
  const textLayerCenterPixel = await pixel(512, 512);
  await page.locator('#image-import-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.locator('#image-import-target').selectOption('active-overlay');
  await page.waitForTimeout(80);
  assert.match(
    await page.locator('#image-import-hint').textContent(),
    /テキストレイヤーです/,
    'Text-layer hint explains that a paint layer is required',
  );
  await page.locator('#image-import-confirm').click();
  await page.waitForTimeout(500);
  assert.equal(
    await page.locator('#image-import-dialog').evaluate((element) => element.open),
    true,
    'Rejected text-layer import keeps the dialog open',
  );
  assert.match(
    await page.locator('#toast').textContent(),
    /テキストレイヤーには画像を読み込めません/,
    'Text layer rejects raster image import',
  );
  assert.deepEqual(
    await pixel(512, 512),
    textLayerCenterPixel,
    'Rejected text-layer import preserves composite pixels',
  );
  assert.equal(
    await page.locator('#history-label').textContent(),
    historyBeforeTextImport,
    'Rejected text-layer import does not add a history command',
  );
  await page.locator('#image-import-cancel').click();
  await page.waitForTimeout(80);

  /* ---------- Embedded image import dialog ---------- */
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.waitForTimeout(120);

  const embedImageSetup = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const host = document.createElement('div');
    host.id = 'embed-image-host';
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
        layers: [{ name: '背景', blendMode: 'normal', fill: '#ffffff' }],
        activeLayer: '背景',
      },
    });
    window.__embedImageStudio = studio;

    const shadow = host.shadowRoot;
    const links = [...shadow.querySelectorAll('link[rel="stylesheet"]')];
    await Promise.all(links.map((link) => {
      if (link.sheet) return Promise.resolve();
      return new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    }));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));

    return {
      dialogPresent: shadow.getElementById('image-import-dialog') !== null,
      importButtonPresent: shadow.getElementById('image-import-btn') !== null,
      confirmDisabled: shadow.getElementById('image-import-confirm').disabled,
      rows: [...shadow.querySelectorAll('.layer-row .layer-name')].map((input) => input.value),
    };
  });
  assert.equal(embedImageSetup.dialogPresent, true, 'Embedded widget mounts the image import dialog');
  assert.equal(embedImageSetup.importButtonPresent, true, 'Embedded widget mounts the image import button');
  assert.equal(embedImageSetup.confirmDisabled, true, 'Embedded image import dialog starts without a file');
  assert.deepEqual(embedImageSetup.rows, ['背景']);

  await page.locator('#embed-image-host #image-import-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('#embed-image-host #image-import-dialog').evaluate((element) => element.open),
    true,
    'Embedded image import dialog opens',
  );
  await page.locator('#embed-image-host #image-import-file').setInputFiles({
    name: 'red-image.png',
    mimeType: 'image/png',
    buffer: importRedBytes,
  });
  await page.waitForTimeout(100);
  assert.match(
    await page.locator('#embed-image-host #image-import-meta').textContent(),
    /red-image\.png.*新しいレイヤー/,
    'Embedded image dialog reports the selected file and destination',
  );
  await page.locator('#embed-image-host #image-import-confirm').click();
  await page.waitForTimeout(500);

  assert.equal(
    await page.locator('#embed-image-host #image-import-dialog').evaluate((element) => element.open),
    false,
    'Embedded image import closes the dialog on success',
  );
  assert.match(
    await page.locator('#embed-image-host #toast').textContent(),
    /新しいレイヤー「red-image」へ読み込みました（64 × 32 px）/,
    'Embedded image import toast reports the centered native-size image',
  );
  assert.deepEqual(
    await page.evaluate(() => [...document.getElementById('embed-image-host').shadowRoot.querySelectorAll('.layer-row .layer-name')]
      .map((input) => input.value)),
    ['red-image', '背景'],
    'Embedded image import inserts a new paint layer above the active layer',
  );
  const embeddedImagePixels = await page.evaluate(() => {
    const rgba = window.__embedImageStudio.exportRGBA();
    const sample = (x, y) => Array.from(rgba.slice((y * 480 + x) * 4, (y * 480 + x) * 4 + 4));
    return { center: sample(240, 180), outsideLeft: sample(207, 180) };
  });
  assert.deepEqual(embeddedImagePixels.center, [255, 0, 0, 255], 'Embedded imported image is centered on the 480×360 document');
  assert.deepEqual(embeddedImagePixels.outsideLeft, [255, 255, 255, 255], 'Embedded small image is not enlarged');

  await page.locator('#embed-image-host #undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(
    await page.evaluate(() => [...document.getElementById('embed-image-host').shadowRoot.querySelectorAll('.layer-row .layer-name')]
      .map((input) => input.value)),
    ['背景'],
    'Embedded undo removes the imported image layer',
  );
  const embeddedUndoCenter = await page.evaluate(() => {
    const rgba = window.__embedImageStudio.exportRGBA();
    return Array.from(rgba.slice((180 * 480 + 240) * 4, (180 * 480 + 240) * 4 + 4));
  });
  assert.deepEqual(embeddedUndoCenter, [255, 255, 255, 255], 'Embedded undo removes the imported pixels');
  await page.locator('#embed-image-host #redo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(
    await page.evaluate(() => [...document.getElementById('embed-image-host').shadowRoot.querySelectorAll('.layer-row .layer-name')]
      .map((input) => input.value)),
    ['red-image', '背景'],
    'Embedded redo restores the imported image layer',
  );
  const embeddedRedoCenter = await page.evaluate(() => {
    const rgba = window.__embedImageStudio.exportRGBA();
    return Array.from(rgba.slice((180 * 480 + 240) * 4, (180 * 480 + 240) * 4 + 4));
  });
  assert.deepEqual(embeddedRedoCenter, [255, 0, 0, 255], 'Embedded redo restores the imported pixels');

  await page.evaluate(() => {
    window.__embedImageStudio.destroy();
    delete window.__embedImageStudio;
    document.getElementById('embed-image-host')?.remove();
  });

  /* ---------- Embedded preset/zoom/edit-lock profile plumbing ---------- */
  const embeddedPresetSetup = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const host = document.createElement('div');
    host.id = 'embed-feature-host';
    host.style.position = 'fixed';
    host.style.left = '280px';
    host.style.top = '48px';
    host.style.zIndex = '30';
    document.body.appendChild(host);

    const brushPresets = [
      { name: '極細', size: 3, color: '#00ff00' },
      { name: '細', size: 9, color: '#00aa00' },
      { name: '中', size: 15, color: '#ef4444' },
      { name: '太', size: 27, color: '#3b82f6' },
      { name: '特大', size: 45, color: '#111827' },
    ];
    const eraserPresets = [
      { name: '消細', size: 4, color: '#94a3b8' },
      { name: '消中', size: 12, color: '#facc15' },
      { name: '消大', size: 20, color: '#f97316' },
      { name: '消太', size: 36, color: '#ef4444' },
      { name: '消特大', size: 70, color: '#111827' },
    ];

    const studio = createCanvasStudio({
      container: host,
      imageSize: { width: 480, height: 360 },
      widgetSize: { width: 800, height: 680 },
      profile: {
        layers: [{
          name: '背景',
          blendMode: 'normal',
          fill: '#ffffff',
          editLocked: true,
          strokeColorLocked: false,
          fixedColor: '#111827',
        }],
        activeLayer: 0,
        palette: ['#111827', '#ef4444', '#3b82f6'],
        color: '#ef4444',
        brushSize: 15,
        brushPresets,
        eraserPresets,
        zoom: 150,
        colorBoundary: 24,
        tool: 'brush',
      },
    });
    window.__embedFeatureStudio = studio;

    const shadow = host.shadowRoot;
    const links = [...shadow.querySelectorAll('link[rel="stylesheet"]')];
    await Promise.all(links.map((link) => {
      if (link.sheet) return Promise.resolve();
      return new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    }));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));

    const canvas = shadow.getElementById('canvas');
    const canvasRect = canvas.getBoundingClientRect();
    const profile = studio.getProfile();
    const chips = [...shadow.querySelectorAll('.preset-chip')].map((chip) => ({
      size: chip.dataset.size,
      color: chip.dataset.color,
      name: chip.querySelector('.preset-name').textContent,
      pressed: chip.getAttribute('aria-pressed'),
    }));
    return {
      profile,
      chips,
      zoomSlider: shadow.getElementById('zoom-slider').value,
      zoomOutput: shadow.getElementById('zoom-output').textContent,
      canvasCssWidth: canvasRect.width,
      canvasCssHeight: canvasRect.height,
      editLocked: profile.layers[0].editLocked,
      strokeRule: shadow.getElementById('stroke-rule').textContent,
      historyLabel: shadow.getElementById('history-label').textContent,
    };
  });

  assert.deepEqual(embeddedPresetSetup.profile.brushPresets, [
    { name: '極細', size: 3, color: '#00ff00' },
    { name: '細', size: 9, color: '#00aa00' },
    { name: '中', size: 15, color: '#ef4444' },
    { name: '太', size: 27, color: '#3b82f6' },
    { name: '特大', size: 45, color: '#111827' },
  ], 'Embedded profile brush presets are normalized and exposed by getProfile');
  assert.deepEqual(embeddedPresetSetup.profile.eraserPresets, [
    { name: '消細', size: 4, color: '#94a3b8' },
    { name: '消中', size: 12, color: '#facc15' },
    { name: '消大', size: 20, color: '#f97316' },
    { name: '消太', size: 36, color: '#ef4444' },
    { name: '消特大', size: 70, color: '#111827' },
  ], 'Embedded profile eraser presets are normalized and exposed by getProfile');
  assert.equal(embeddedPresetSetup.profile.zoom, 150, 'Embedded profile zoom is normalized');
  assert.equal(embeddedPresetSetup.profile.layers[0].editLocked, true, 'Embedded profile edit lock is normalized');
  assert.equal(embeddedPresetSetup.zoomSlider, '150');
  assert.equal(embeddedPresetSetup.zoomOutput, '150%');
  assert.ok(Math.abs(embeddedPresetSetup.canvasCssWidth - 720) <= 2, 'Embedded profile zoom scales canvas CSS width');
  assert.ok(Math.abs(embeddedPresetSetup.canvasCssHeight - 540) <= 2, 'Embedded profile zoom scales canvas CSS height');
  assert.deepEqual(embeddedPresetSetup.chips.map(({ size }) => size), ['3', '9', '15', '27', '45']);
  assert.deepEqual(embeddedPresetSetup.chips.map(({ name }) => name), ['極細', '細', '中', '太', '特大']);
  assert.deepEqual(embeddedPresetSetup.chips.map(({ pressed }) => pressed), ['false', 'false', 'true', 'false', 'false']);
  assert.equal(embeddedPresetSetup.editLocked, true, 'Embedded layer edit lock checkbox reflects profile');
  assert.match(embeddedPresetSetup.strokeRule, /編集ロック/, 'Embedded locked active layer is reflected in the stroke rule');

  await drawEmbedStroke(
    { x: 200, y: 234 },
    { x: 300, y: 234 },
    20,
    '#embed-feature-host #canvas',
  );
  const lockedEmbedRgba = await page.evaluate(() => {
    const rgba = window.__embedFeatureStudio.exportRGBA();
    const offset = (234 * 480 + 250) * 4;
    return Array.from(rgba.slice(offset, offset + 4));
  });
  assert.deepEqual(lockedEmbedRgba, [255, 255, 255, 255], 'Embedded edit lock blocks the stroke');

  const embeddedUnlockAndPreset = await page.evaluate(() => {
    const shadow = document.getElementById('embed-feature-host').shadowRoot;
    const row = shadow.querySelector('.layer-row.active');
    row.querySelector('[data-layer-action="settings"]').click();
    const dialog = shadow.getElementById('layer-settings-dialog');
    shadow.getElementById('layer-settings-edit-lock').checked = false;
    shadow.getElementById('layer-settings-save').click();
    const brushChip = shadow.querySelectorAll('.preset-chip')[1];
    brushChip.click();
    return {
      history: shadow.getElementById('history-label').textContent,
      brushSize: shadow.getElementById('brush-size').value,
      brushOutput: shadow.getElementById('brush-size-output').textContent,
      editLocked: Boolean(shadow.querySelector('.layer-row.active .layer-edit-lock-badge')),
      dialogOpen: dialog.open,
      strokeRule: shadow.getElementById('stroke-rule').textContent,
    };
  });
  assert.equal(embeddedUnlockAndPreset.editLocked, false);
  assert.equal(embeddedUnlockAndPreset.dialogOpen, false, 'Embedded settings dialog closes after save');
  assert.match(embeddedUnlockAndPreset.history, /編集ロックを解除/, 'Embedded edit-lock toggle enters UNDO history');
  assert.equal(embeddedUnlockAndPreset.brushSize, '9', 'Embedded edited brush preset switches diameter');
  assert.equal(embeddedUnlockAndPreset.brushOutput, '9 px');
  assert.match(embeddedUnlockAndPreset.strokeRule, /#00AA00/, 'Embedded brush preset switches drawing color');

  await drawEmbedStroke(
    { x: 200, y: 234 },
    { x: 300, y: 234 },
    20,
    '#embed-feature-host #canvas',
  );
  const unlockedEmbedRgba = await page.evaluate(() => {
    const rgba = window.__embedFeatureStudio.exportRGBA();
    const offset = (234 * 480 + 250) * 4;
    return Array.from(rgba.slice(offset, offset + 4));
  });
  assert.deepEqual(unlockedEmbedRgba, [0, 170, 0, 255], 'Unlocked embedded layer paints with the selected preset color');

  const eraserProfileInfo = await page.evaluate(() => {
    const shadow = document.getElementById('embed-feature-host').shadowRoot;
    shadow.getElementById('tool-eraser').click();
    return {
      chips: [...shadow.querySelectorAll('.preset-chip')].map((chip) => ({
        tool: chip.dataset.presetTool,
        size: chip.dataset.size,
        color: chip.dataset.color,
        name: chip.querySelector('.preset-name').textContent,
      })),
      eraserPressed: shadow.getElementById('tool-eraser').getAttribute('aria-pressed'),
    };
  });
  assert.equal(eraserProfileInfo.eraserPressed, 'true');
  assert.ok(eraserProfileInfo.chips.every((chip) => chip.tool === 'eraser'));
  assert.deepEqual(eraserProfileInfo.chips.map(({ name }) => name), ['消細', '消中', '消大', '消太', '消特大']);
  assert.deepEqual(eraserProfileInfo.chips.map(({ size }) => size), ['4', '12', '20', '36', '70']);
  await page.evaluate(() => {
    const shadow = document.getElementById('embed-feature-host').shadowRoot;
    shadow.querySelectorAll('.preset-chip')[2].click();
  });
  assert.equal(
    await page.evaluate(() => document.getElementById('embed-feature-host').shadowRoot.getElementById('brush-size').value),
    '20',
    'Embedded eraser preset switches diameter',
  );

  const embeddedPresetCleanup = await page.evaluate(() => {
    window.__embedFeatureStudio.destroy();
    const host = document.getElementById('embed-feature-host');
    const children = host.shadowRoot.children.length;
    const width = host.style.width;
    host.remove();
    return { children, width };
  });
  assert.equal(embeddedPresetCleanup.children, 0, 'Destroy clears the embedded preset-profile widget');
  assert.equal(embeddedPresetCleanup.width, '', 'Destroy restores the embedded preset-profile host style');

  /* ---------- Embedded layer offsets and layer-move profile plumbing ---------- */
  const embeddedMoveSetup = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const host = document.createElement('div');
    host.id = 'embed-move-host';
    host.style.position = 'fixed';
    host.style.left = '280px';
    host.style.top = '48px';
    host.style.zIndex = '30';
    document.body.appendChild(host);

    const studio = createCanvasStudio({
      container: host,
      imageSize: { width: 480, height: 360 },
      widgetSize: { width: 800, height: 680 },
      profile: {
        layers: [
          { name: '背景', fill: '#ffffff' },
          { name: '赤', fill: '#ef4444', offsetX: 40, offsetY: -20 },
        ],
        activeLayer: 1,
        palette: ['#ef4444'],
        color: '#ef4444',
        zoom: 150,
        tool: 'layer-move',
      },
    });
    window.__embedMoveStudio = studio;

    const shadow = host.shadowRoot;
    const links = [...shadow.querySelectorAll('link[rel="stylesheet"]')];
    await Promise.all(links.map((link) => {
      if (link.sheet) return Promise.resolve();
      return new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    }));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));

    const rgba = studio.exportRGBA();
    const rgbaPixel = (x, y) => Array.from(
      rgba.slice((y * 480 + x) * 4, (y * 480 + x) * 4 + 4),
    );
    const jsonText = await studio.exportJSON();
    const json = JSON.parse(jsonText);
    const jsonLayer = json.layers[1];
    const base64 = jsonLayer.binaryBase64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    const image = new Image();
    image.src = url;
    await image.decode();
    const rasterCanvas = document.createElement('canvas');
    rasterCanvas.width = image.width;
    rasterCanvas.height = image.height;
    const rasterContext = rasterCanvas.getContext('2d');
    rasterContext.drawImage(image, 0, 0);
    const rasterData = rasterContext.getImageData(0, 0, image.width, image.height).data;
    const rasterPixel = (x, y) => Array.from(
      rasterData.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4),
    );
    URL.revokeObjectURL(url);

    return {
      profile: studio.getProfile(),
      modePressed: shadow.getElementById('layer-move-mode-btn').getAttribute('aria-pressed'),
      strokeRule: shadow.getElementById('stroke-rule').textContent,
      rgbaPixels: {
        shiftedInside: rgbaPixel(100, 100),
        shiftedLeftOutside: rgbaPixel(20, 100),
        shiftedBottomOutside: rgbaPixel(460, 340),
      },
      jsonMetadata: {
        width: json.width,
        height: json.height,
        layerCount: json.layerCount,
        offsets: json.layers.map((layer) => ({
          name: layer.name,
          offsetX: layer.offsetX,
          offsetY: layer.offsetY,
        })),
      },
      jsonRasterPixels: {
        redInside: rasterPixel(100, 100),
        transparentOutside: rasterPixel(20, 100),
      },
    };
  });

  assert.deepEqual(
    embeddedMoveSetup.profile.layers.map((layer) => ({
      name: layer.name,
      offsetX: layer.offsetX,
      offsetY: layer.offsetY,
    })),
    [
      { name: '背景', offsetX: 0, offsetY: 0 },
      { name: '赤', offsetX: 40, offsetY: -20 },
    ],
    'Embedded profile offsets are normalized and exposed by getProfile',
  );
  assert.equal(embeddedMoveSetup.profile.tool, 'layer-move', 'Embedded profile layer-move mode is normalized');
  assert.equal(embeddedMoveSetup.modePressed, 'true', 'Embedded layer-move button reflects profile tool');
  assert.match(embeddedMoveSetup.strokeRule, /レイヤー移動モード/, 'Embedded stroke rule reflects layer-move mode');
  assert.deepEqual(embeddedMoveSetup.rgbaPixels.shiftedInside, [239, 68, 68, 255], 'Offset paint layer moves within the composite');
  assert.deepEqual(embeddedMoveSetup.rgbaPixels.shiftedLeftOutside, [255, 255, 255, 255], 'Offset paint layer no longer covers its old left region');
  assert.deepEqual(embeddedMoveSetup.rgbaPixels.shiftedBottomOutside, [255, 255, 255, 255], 'Offset paint layer no longer covers its old bottom region');
  assert.deepEqual(
    embeddedMoveSetup.jsonMetadata.offsets,
    [
      { name: '背景', offsetX: 0, offsetY: 0 },
      { name: '赤', offsetX: 40, offsetY: -20 },
    ],
    'JSON export reports layer offsets',
  );
  assert.deepEqual(embeddedMoveSetup.jsonRasterPixels.redInside, [239, 68, 68, 255], 'JSON layer raster is aligned to document coordinates');
  assert.equal(embeddedMoveSetup.jsonRasterPixels.transparentOutside[3], 0, 'JSON aligned raster remains transparent outside the moved paint');

  const embeddedMoveArrows = await page.evaluate(() => {
    const shadow = document.getElementById('embed-move-host').shadowRoot;
    const studioRoot = shadow.querySelector('.studio-root') ?? shadow.host;
    studioRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    studioRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
    return {
      profile: window.__embedMoveStudio.getProfile(),
      history: shadow.getElementById('history-label').textContent,
      modePressed: shadow.getElementById('layer-move-mode-btn').getAttribute('aria-pressed'),
    };
  });
  assert.deepEqual(
    embeddedMoveArrows.profile.layers.map(({ offsetX, offsetY }) => ({ offsetX, offsetY })),
    [{ offsetX: 0, offsetY: 0 }, { offsetX: 41, offsetY: -10 }],
    'Embedded arrow keys translate the active layer offset (1px and Shift 10px)',
  );
  assert.match(embeddedMoveArrows.history, /レイヤーを移動: 赤/, 'Embedded arrow movement enters UNDO history');
  assert.equal(embeddedMoveArrows.modePressed, 'true', 'Arrow movement keeps layer-move mode active');

  await page.evaluate(() => {
    const shadow = document.getElementById('embed-move-host').shadowRoot;
    for (const windowElement of shadow.querySelectorAll('.floating-window')) {
      windowElement.style.visibility = 'hidden';
    }
  });
  try {
    await drawEmbedStroke(
      { x: 200, y: 234 },
      { x: 260, y: 234 },
      12,
      '#embed-move-host #canvas',
    );
  } finally {
    await page.evaluate(() => {
      const shadow = document.getElementById('embed-move-host').shadowRoot;
      for (const windowElement of shadow.querySelectorAll('.floating-window')) {
        windowElement.style.visibility = '';
      }
    });
  }

  const embeddedMoveDrag = await page.evaluate(() => {
    const shadow = document.getElementById('embed-move-host').shadowRoot;
    const studio = window.__embedMoveStudio;
    const rgba = studio.exportRGBA();
    const rgbaPixel = (x, y) => Array.from(
      rgba.slice((y * 480 + x) * 4, (y * 480 + x) * 4 + 4),
    );
    return {
      profile: studio.getProfile(),
      history: shadow.getElementById('history-label').textContent,
      pixels: {
        shiftedInside: rgbaPixel(150, 100),
        shiftedLeftOutside: rgbaPixel(60, 100),
        shiftedBottomStillInside: rgbaPixel(460, 340),
      },
    };
  });
  assert.deepEqual(
    embeddedMoveDrag.profile.layers.map(({ offsetX, offsetY }) => ({ offsetX, offsetY })),
    [{ offsetX: 0, offsetY: 0 }, { offsetX: 101, offsetY: -10 }],
    'Embedded pointer drag translates the active layer offset',
  );
  assert.match(embeddedMoveDrag.history, /レイヤーを移動: 赤/, 'Embedded drag enters UNDO history');
  assert.deepEqual(embeddedMoveDrag.pixels.shiftedInside, [239, 68, 68, 255], 'Dragged embedded layer covers its new position');
  assert.deepEqual(embeddedMoveDrag.pixels.shiftedLeftOutside, [255, 255, 255, 255], 'Dragged embedded layer vacates its old left position');
  assert.deepEqual(embeddedMoveDrag.pixels.shiftedBottomStillInside, [239, 68, 68, 255], 'Dragged embedded layer remains visible near the bottom');

  const embeddedMoveHistory = await page.evaluate(() => {
    const shadow = document.getElementById('embed-move-host').shadowRoot;
    const undo = shadow.getElementById('undo-btn');
    for (let step = 0; step < 3; step += 1) undo.click();
    const afterUndo = window.__embedMoveStudio.getProfile();
    const undoDisabled = undo.disabled;
    shadow.getElementById('redo-btn').click();
    const afterRedo = window.__embedMoveStudio.getProfile();
    return {
      afterUndo,
      afterRedo,
      undoDisabled,
      history: shadow.getElementById('history-label').textContent,
    };
  });
  assert.deepEqual(
    embeddedMoveHistory.afterUndo.layers.map(({ offsetX, offsetY }) => ({ offsetX, offsetY })),
    [{ offsetX: 0, offsetY: 0 }, { offsetX: 40, offsetY: -20 }],
    'Undo reverses embedded drag and arrow movement commands',
  );
  assert.equal(embeddedMoveHistory.undoDisabled, true, 'Undo exhausts the three embedded movement commands');
  assert.deepEqual(
    embeddedMoveHistory.afterRedo.layers.map(({ offsetX, offsetY }) => ({ offsetX, offsetY })),
    [{ offsetX: 0, offsetY: 0 }, { offsetX: 41, offsetY: -20 }],
    'Redo reapplies the latest embedded arrow command',
  );
  assert.match(embeddedMoveHistory.history, /レイヤーを移動: 赤/, 'Redo restores embedded movement history label');

  const embeddedMoveCleanup = await page.evaluate(() => {
    window.__embedMoveStudio.destroy();
    const host = document.getElementById('embed-move-host');
    const children = host.shadowRoot.children.length;
    host.remove();
    return { children };
  });
  assert.equal(embeddedMoveCleanup.children, 0, 'Destroy clears the embedded layer-move widget');

  const invalidOffsetErrors = await page.evaluate(async () => {
    const { createCanvasStudio } = await import('./js/widget-api.js');
    const host = document.createElement('div');
    host.id = 'embed-invalid-offset-host';
    document.body.appendChild(host);
    const errors = [];
    for (const extra of [{ offsetX: 480 }, { offsetY: -360 }, { offsetX: 1.5 }]) {
      try {
        const studio = createCanvasStudio({
          container: host,
          imageSize: { width: 480, height: 360 },
          profile: {
            layers: [{ name: 'bad', fill: '#ffffff', ...extra }],
          },
        });
        studio.destroy();
        errors.push('accepted');
      } catch (error) {
        errors.push(error.message);
      }
    }
    host.remove();
    return errors;
  });
  assert.match(invalidOffsetErrors[0], /offsetX must be an integer between -479 and 479/, 'Out-of-range offsetX is rejected');
  assert.match(invalidOffsetErrors[1], /offsetY must be an integer between -359 and 359/, 'Out-of-range offsetY is rejected');
  assert.match(invalidOffsetErrors[2], /offsetX must be an integer/, 'Fractional offsetX is rejected');

  /* ---------- OPFS image and edit-history persistence ---------- */
  await clearOpfsWorkspace();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__canvasStudio.storageReady);
  await page.waitForTimeout(80);

  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#ef4444';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await setBrush(24);
  await drawStroke({ x: 180, y: 512 }, { x: 844, y: 512 }, 18);
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Red stroke exists before OPFS persistence');

  await page.locator('#add-layer-btn').click();
  await page.waitForTimeout(100);
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Added layer exists before OPFS persistence');

  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#3b82f6';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await drawStroke({ x: 180, y: 512 }, { x: 844, y: 512 }, 18);
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Blue stroke exists before OPFS persistence');
  assert.match(await page.locator('#history-label').textContent(), /ストローク/, 'Latest edit label is visible before OPFS persistence');

  await page.evaluate(() => window.__canvasStudio.flushStorage());

  const persistedFiles = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const studio = await root.getDirectoryHandle('canvas-studio');
    const top = [];
    for await (const [name, handle] of studio.entries()) top.push({ name, kind: handle.kind });

    const imagesDir = await studio.getDirectoryHandle('images');
    const tabImagesDir = await imagesDir.getDirectoryHandle('tab-1');
    const imageFiles = [];
    for await (const [name] of tabImagesDir.entries()) imageFiles.push(name);

    const historyDir = await studio.getDirectoryHandle('history');
    const historyFiles = [];
    for await (const [name] of historyDir.entries()) historyFiles.push(name);

    const manifestFile = await (await studio.getFileHandle('workspace.json')).getFile();
    const manifest = JSON.parse(await manifestFile.text());
    const historyFile = await (await historyDir.getFileHandle('tab-1.json')).getFile();
    const history = JSON.parse(await historyFile.text());
    const settingsFile = await (await studio.getFileHandle('settings.json')).getFile();
    const settings = JSON.parse(await settingsFile.text());

    return { top, imageFiles, historyFiles, manifest, history, settings };
  });

  assert.deepEqual(
    persistedFiles.top.map((entry) => entry.name).sort(),
    ['history', 'images', 'settings.json', 'workspace.json'],
    'OPFS persistence uses the dedicated canvas-studio directory with images/history/settings/manifest',
  );
  assert.equal(persistedFiles.manifest.version, 1, 'Workspace manifest records its format version');
  assert.equal(persistedFiles.manifest.activeTabId, 'tab-1', 'Workspace manifest records the active tab');
  assert.deepEqual(persistedFiles.manifest.tabs, [{ id: 'tab-1', title: '画像 1' }], 'Workspace manifest records tab metadata');
  assert.ok(persistedFiles.imageFiles.includes('composite.png'), 'OPFS images directory stores the composite canvas image');
  assert.ok(persistedFiles.imageFiles.some((name) => /^r\d+\.png$/.test(name)), 'OPFS images directory stores layer raster PNGs');
  assert.ok(persistedFiles.historyFiles.includes('tab-1.json'), 'OPFS history directory stores tab edit history');
  assert.equal(persistedFiles.settings?.format, 'canvas-studio-settings', 'OPFS settings JSON records its format');
  assert.equal(persistedFiles.settings?.version, 1, 'OPFS settings JSON records its format version');
  assert.equal(persistedFiles.settings?.settings?.zoom, 100, 'OPFS settings JSON stores the initial view zoom');
  assert.deepEqual(
    persistedFiles.settings?.settings?.newCanvasPresetLayers?.map((layer) => layer.name),
    ['背景'],
    'OPFS settings JSON stores the current new-canvas layer preset',
  );
  assert.equal(persistedFiles.history.version, 1, 'Persisted history JSON records its format version');
  assert.equal(persistedFiles.history.tabId, 'tab-1', 'Persisted history JSON records tab identity');
  assert.equal(persistedFiles.history.width, 1024, 'Persisted history records canvas width');
  assert.equal(persistedFiles.history.height, 1024, 'Persisted history records canvas height');
  assert.equal(persistedFiles.history.historyIndex, 3, 'Persisted history records the current UNDO position');
  assert.equal(persistedFiles.history.states.length, 4, 'Persisted timeline stores initial, stroke, add-layer and blue-stroke states');
  assert.equal(persistedFiles.history.commands.length, 3, 'Persisted history labels align with timeline transitions');
  assert.match(persistedFiles.history.commands[2].label, /ストローク/, 'Persisted history stores the latest stroke label');
  assert.match(persistedFiles.history.commands[1].label, /レイヤー/, 'Persisted history stores the add-layer label');

  // Reload without clearing OPFS: image pixels, layers, labels, and undo/redo stacks restore.
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__canvasStudio.storageReady);
  await page.waitForTimeout(120);

  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Reload restores persisted layer stack');
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Reload restores persisted blue stroke pixels');
  assert.match(await page.locator('#history-label').textContent(), /ストローク/, 'Reload restores the latest edit history label');
  assert.match(
    await page.locator('#toast').textContent(),
    /OPFSから画像と編集履歴を復元しました/,
    'Reload reports OPFS image and history restoration',
  );
  assert.equal(
    await page.locator('#toast').evaluate((element) => element.classList.contains('show')),
    true,
    'OPFS restoration toast is visible after reload',
  );

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Reloaded undo keeps the added layer while removing the blue stroke');
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Reloaded undo reveals the earlier red stroke');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['背景'], 'Reloaded second undo removes the added layer');
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Reloaded second undo preserves the red stroke');

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Reloaded first redo restores the added layer');
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Reloaded first redo keeps the red stroke');

  await page.locator('#redo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Reloaded second redo restores the layer stack');
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Reloaded second redo restores the blue stroke pixels');
  assert.match(await page.locator('#history-label').textContent(), /ストローク/, 'Reloaded redo restores the latest history label');

  // Add a second tab, persist both tabs, reload, and restore the inactive tab
  // (including decoding its full persisted timeline before UNDO).
  await page.locator('#tab-add-btn').click();
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.tab-item').count(), 2, 'Second tab exists before multi-tab persistence');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 2',
    'Second tab is active before multi-tab persistence',
  );

  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#22c55e';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await drawStroke({ x: 180, y: 512 }, { x: 844, y: 512 }, 18);
  assert.deepEqual(await pixel(512, 512), [34, 197, 94, 255], 'Second tab has a green stroke before persistence');
  await page.evaluate(() => window.__canvasStudio.flushStorage());

  const multiTabManifest = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const studio = await root.getDirectoryHandle('canvas-studio');
    const manifestFile = await (await studio.getFileHandle('workspace.json')).getFile();
    const manifest = JSON.parse(await manifestFile.text());
    const historyDir = await studio.getDirectoryHandle('history');
    const historyFiles = [];
    for await (const [name] of historyDir.entries()) historyFiles.push(name);
    const imagesDir = await studio.getDirectoryHandle('images');
    const imageDirs = [];
    for await (const [name] of imagesDir.entries()) imageDirs.push(name);
    return { manifest, historyFiles, imageDirs };
  });
  assert.equal(multiTabManifest.manifest.activeTabId, 'tab-2', 'Persisted manifest records the second tab as active');
  assert.equal(multiTabManifest.manifest.tabs.length, 2, 'Persisted manifest stores both tabs');
  assert.deepEqual(
    multiTabManifest.historyFiles.sort(),
    ['tab-1.json', 'tab-2.json'],
    'OPFS history directory stores each tab edit history separately',
  );
  assert.deepEqual(
    multiTabManifest.imageDirs.sort(),
    ['tab-1', 'tab-2'],
    'OPFS images directory stores per-tab raster directories',
  );

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__canvasStudio.storageReady);
  await page.waitForTimeout(140);

  assert.equal(await page.locator('.tab-item').count(), 2, 'Reload restores both persisted tabs');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 2',
    'Reload restores the persisted active tab',
  );
  assert.deepEqual(await pixel(512, 512), [34, 197, 94, 255], 'Reload restores the active second tab image');

  await page.locator('.tab-item').nth(0).locator('.tab-select').click();
  await page.waitForTimeout(320);
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 1',
    'Selecting the restored inactive tab activates it',
  );
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Restored inactive tab keeps its layer stack');
  assert.deepEqual(await pixel(512, 512), [59, 130, 246, 255], 'Restored inactive tab keeps its blue stroke pixels');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(150);
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'UNDO on a restored inactive tab reveals its earlier red stroke');
  assert.equal(await page.locator('.tab-item').count(), 2, 'Undo preserves the second persisted tab');

  /* ---------- OPFS settings and preset persistence ---------- */
  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#112233';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await page.locator('#add-color-btn').click();
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator('.color-swatch[data-color="#112233"]').count(),
    1,
    'Custom palette color exists before settings persistence',
  );

  await page.locator('#tone-custom-open').click();
  await page.waitForTimeout(80);
  await setToneField('#tone-custom-name', '保存ドット');
  await setToneField('#tone-custom-dot-size', '6');
  await setToneField('#tone-custom-spacing', '10');
  await setToneField('#tone-custom-gradient-start', '100');
  await setToneField('#tone-custom-gradient-end', '0');
  await setToneField('#tone-custom-gradient-angle', '0');
  await page.locator('#tone-custom-add').click();
  await page.waitForTimeout(100);
  assert.match(
    await page.locator('.tone-swatch-custom').last().textContent(),
    /保存ドット/,
    'Custom tone exists before settings persistence',
  );

  await page.locator('#tool-brush').click();
  await page.waitForTimeout(60);
  await page.locator('#preset-edit-btn').click();
  await page.waitForTimeout(80);
  const persistedBrushRow = page.locator('#preset-setting-list .preset-setting-row[data-preset-index="0"]');
  await persistedBrushRow.locator('.preset-setting-name').fill('保存線');
  await setRange('#preset-setting-list .preset-setting-row[data-preset-index="0"] .preset-setting-size', 40);
  await setColorInput('#preset-setting-list .preset-setting-row[data-preset-index="0"]', '.preset-setting-color', '#ef4444');
  await page.locator('#preset-save').click();
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('#preset-dialog').evaluate((element) => element.open),
    false,
    'Edited brush preset saves before OPFS persistence',
  );

  await setRange('#brush-size', 36);
  await setRange('#zoom-slider', 200);
  await setRange('#color-boundary', 40);
  await setRange('#selection-rotation', -45);
  await page.evaluate(() => window.__canvasStudio.flushStorage());

  const persistedSettings = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const studio = await root.getDirectoryHandle('canvas-studio');
    const settingsFile = await (await studio.getFileHandle('settings.json')).getFile();
    return JSON.parse(await settingsFile.text());
  });
  assert.equal(persistedSettings.format, 'canvas-studio-settings', 'OPFS settings record format');
  assert.equal(persistedSettings.version, 1, 'OPFS settings record version');
  const settings = persistedSettings.settings;
  assert.ok(
    settings.palette.colors.some((color) => color.value === '#112233' && color.removable === true),
    'OPFS settings store custom palette color and removability',
  );
  assert.equal(settings.palette.selectedColor, '#112233', 'OPFS settings store selected palette color');
  assert.deepEqual(settings.customTones, [{
    name: '保存ドット',
    dotSize: 6,
    spacing: 10,
    gradientStart: 100,
    gradientEnd: 0,
    gradientAngle: 0,
  }], 'OPFS settings store user-defined dot tones');
  assert.deepEqual(settings.brushPresets[0], {
    name: '保存線',
    size: 40,
    color: '#ef4444',
  }, 'OPFS settings store edited brush presets');
  assert.equal(settings.eraserPresets.length, 5, 'OPFS settings store eraser presets');
  assert.equal(settings.brushSize, 36, 'OPFS settings store brush diameter');
  assert.equal(settings.currentTool, 'brush', 'OPFS settings store the selected tool');
  assert.equal(settings.zoom, 200, 'OPFS settings store view zoom');
  assert.equal(settings.colorBoundary, 40, 'OPFS settings store color-selection boundary');
  assert.equal(settings.selectionRotationAngle, -45, 'OPFS settings store selection rotation angle');
  assert.equal(settings.toneSelected, true, 'OPFS settings store tone selection');
  assert.equal(settings.tone.pattern, 'custom', 'OPFS settings store the selected custom tone');
  assert.equal(settings.tone.custom.name, '保存ドット', 'OPFS settings store the tone custom model');
  assert.deepEqual(
    settings.newCanvasPresetLayers.map((layer) => layer.name),
    ['背景'],
    'OPFS settings store new-canvas layer presets',
  );

  // Reload without clearing OPFS: palette, presets, tones, zoom, boundary and
  // rotation settings restore along with the workspace.
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__canvasStudio.storageReady);
  await page.waitForTimeout(140);

  assert.equal(await page.locator('.tab-item').count(), 2, 'Settings reload preserves persisted tabs');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 1',
    'Settings reload preserves the active tab',
  );
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Settings reload preserves layers');
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Settings reload preserves pixels');
  assert.equal(
    await page.locator('.color-swatch[data-color="#112233"]').count(),
    1,
    'Reload restores the custom palette color',
  );
  assert.equal(await page.locator('#brush-size').inputValue(), '36', 'Reload restores brush diameter');
  assert.equal(await page.locator('#zoom-slider').inputValue(), '200', 'Reload restores view zoom');
  assert.equal(await page.locator('#zoom-output').textContent(), '200%', 'Reload restores zoom output');
  assert.equal(await page.locator('#color-boundary-output').textContent(), '40段階', 'Reload restores color boundary');
  assert.equal(await page.locator('#selection-rotation-output').textContent(), '-45°', 'Reload restores selection rotation angle');
  assert.match(
    await page.locator('.tone-swatch-custom.selected .tone-swatch-label').textContent(),
    /保存ドット/,
    'Reload restores and selects the custom tone',
  );
  assert.equal(
    await page.locator('#size-presets .preset-chip[data-preset-index="0"]').getAttribute('data-size'),
    '40',
    'Reload restores the edited brush preset diameter',
  );
  assert.equal(
    await page.locator('#size-presets .preset-chip[data-preset-index="0"]').getAttribute('data-color'),
    '#ef4444',
    'Reload restores the edited brush preset color',
  );
  assert.equal(
    await page.locator('#size-presets .preset-chip[data-preset-index="0"] .preset-name').textContent(),
    '保存線',
    'Reload restores the edited brush preset name',
  );

  /* ---------- Backup file download / upload ---------- */
  const backupDownloadPromise = page.waitForEvent('download');
  await page.locator('#backup-download-btn').click();
  const backupDownload = await backupDownloadPromise;
  assert.equal(backupDownload.suggestedFilename(), 'canvas-studio-backup.json', 'Backup download filename');
  const backupPath = await backupDownload.path();
  const backupJson = JSON.parse(fs.readFileSync(backupPath, 'utf8'));

  assert.equal(backupJson.format, 'canvas-studio-backup', 'Backup JSON format');
  assert.equal(backupJson.version, 1, 'Backup JSON version');
  assert.ok(typeof backupJson.exportedAt === 'string' && backupJson.exportedAt.length > 0, 'Backup records export time');
  assert.ok(
    backupJson.settings.palette.colors.some((color) => color.value === '#112233'),
    'Backup includes saved palette settings',
  );
  assert.equal(backupJson.settings.customTones[0].name, '保存ドット', 'Backup includes custom tones');
  assert.deepEqual(backupJson.settings.brushPresets[0], {
    name: '保存線',
    size: 40,
    color: '#ef4444',
  }, 'Backup includes brush presets');
  assert.equal(backupJson.settings.zoom, 200, 'Backup includes view zoom');
  assert.equal(backupJson.settings.selectionRotationAngle, -45, 'Backup includes selection rotation angle');
  assert.deepEqual(
    backupJson.workspace.manifest.tabs.map((entry) => entry.id).sort(),
    ['tab-1', 'tab-2'],
    'Backup includes the complete tab manifest',
  );
  assert.equal(backupJson.workspace.manifest.activeTabId, 'tab-1', 'Backup manifest keeps the active tab');
  assert.deepEqual(
    backupJson.workspace.histories.map((entry) => entry.tabId).sort(),
    ['tab-1', 'tab-2'],
    'Backup includes per-tab histories',
  );
  assert.equal(backupJson.workspace.composites.length, 2, 'Backup includes both composite PNGs');
  assert.ok(
    backupJson.workspace.images.some((entry) => entry.tabId === 'tab-1'),
    'Backup includes tab-1 layer raster PNGs',
  );
  for (const image of [...backupJson.workspace.images, ...backupJson.workspace.composites]) {
    const decoded = Buffer.from(image.base64, 'base64');
    assert.equal(
      decoded.subarray(0, 8).toString('hex'),
      '89504e470d0a1a0a',
      `Backup PNG ${image.tabId}/${image.key ?? 'composite'} has the PNG signature`,
    );
  }

  // Mutate settings and tabs after downloading, then restore the backup.
  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#abcdef';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await page.locator('#add-color-btn').click();
  await page.waitForTimeout(80);
  await page.locator('#tab-add-btn').click();
  await page.waitForTimeout(220);
  assert.equal(await page.locator('.tab-item').count(), 3, 'A third tab exists after backup download');
  await page.evaluate(() => window.__canvasStudio.flushStorage());

  await page.locator('#backup-file-input').setInputFiles(backupPath);
  await page.waitForFunction(
    () => document.getElementById('toast').textContent.includes('バックアップを読み込みました'),
    undefined,
    { timeout: 5000 },
  );
  await page.waitForTimeout(120);

  assert.equal(await page.locator('.tab-item').count(), 2, 'Backup upload removes the post-backup third tab');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 1',
    'Backup upload restores the active tab',
  );
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Backup upload restores the layer stack');
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Backup upload restores the red stroke pixels');
  assert.equal(
    await page.locator('.color-swatch[data-color="#abcdef"]').count(),
    0,
    'Backup upload removes the post-backup palette color',
  );
  assert.equal(
    await page.locator('.color-swatch[data-color="#112233"]').count(),
    1,
    'Backup upload restores the backed-up palette color',
  );
  assert.equal(await page.locator('#brush-size').inputValue(), '36', 'Backup upload restores brush diameter');
  assert.equal(await page.locator('#zoom-slider').inputValue(), '200', 'Backup upload restores view zoom');
  assert.equal(
    await page.locator('#size-presets .preset-chip[data-preset-index="0"] .preset-name').textContent(),
    '保存線',
    'Backup upload restores brush preset edits',
  );
  assert.match(
    await page.locator('.tone-swatch-custom').first().textContent(),
    /保存ドット/,
    'Backup upload restores custom tones',
  );

  // Invalid backup JSON is rejected without overwriting the current workspace.
  await page.locator('#backup-file-input').setInputFiles({
    name: 'invalid-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"canvas-studio-backup","version":1,"settings":{},"workspace":{}}'),
  });
  await page.waitForFunction(
    () => document.getElementById('toast').textContent.includes('バックアップの設定情報が不正です'),
    undefined,
    { timeout: 5000 },
  );
  await page.waitForTimeout(80);
  assert.equal(await page.locator('.tab-item').count(), 2, 'Invalid backup leaves the restored tabs intact');
  assert.equal(
    await page.locator('.tab-item.active .tab-select').textContent(),
    '画像 1',
    'Invalid backup leaves the active tab intact',
  );
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Invalid backup leaves the restored pixels intact');
  assert.equal(await page.locator('#zoom-slider').inputValue(), '200', 'Invalid backup leaves settings intact');

  /* ---------- Offline mode via service-worker cache ---------- */
  await page.evaluate(async () => {
    await window.__canvasStudio.flushStorage();
    await window.__canvasStudio.offlineReady;
  });
  assert.equal(
    await page.locator('#offline-pill').evaluate((element) => element.hidden),
    true,
    'Offline indicator stays hidden while online',
  );

  await context.setOffline(true);
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__canvasStudio.storageReady);
  await page.waitForTimeout(120);

  assert.equal(
    await page.locator('#offline-pill').evaluate((element) => element.hidden),
    false,
    'Offline indicator becomes visible after an offline reload',
  );
  assert.equal(
    await page.locator('#offline-pill').textContent(),
    'オフライン動作中',
    'Offline indicator reports cached operation',
  );
  assert.deepEqual(await layerNames(), ['レイヤー 1', '背景'], 'Offline reload restores the persisted layer stack from OPFS');
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'Offline reload restores persisted pixels');
  assert.equal(await page.locator('#brush-size').inputValue(), '36', 'Offline reload restores brush settings');
  assert.equal(await page.locator('#zoom-slider').inputValue(), '200', 'Offline reload restores view zoom settings');
  assert.equal(
    await page.locator('.color-swatch[data-color="#112233"]').count(),
    1,
    'Offline reload restores custom palette settings',
  );
  assert.match(
    await page.locator('.tone-swatch-custom').first().textContent(),
    /保存ドット/,
    'Offline reload restores custom tone settings',
  );

  await page.locator('#zoom-reset-btn').click();
  await page.waitForTimeout(100);
  await page.locator('#color-picker').evaluate((element) => {
    element.value = '#22c55e';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(60);
  await setBrush(24);
  await drawStroke({ x: 180, y: 512 }, { x: 844, y: 512 }, 18);
  assert.deepEqual(await pixel(512, 512), [34, 197, 94, 255], 'Drawing works while offline');

  await page.locator('#undo-btn').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await pixel(512, 512), [239, 68, 68, 255], 'UNDO works while offline');

  const offlinePngDownload = page.waitForEvent('download');
  await page.locator('#export-btn').click();
  const offlineDownload = await offlinePngDownload;
  assert.equal(offlineDownload.suggestedFilename(), 'oekaki-1024x1024.png', 'PNG export works while offline');

  await context.setOffline(false);

  assert.deepEqual(consoleErrors, [], 'No console errors');
  console.log('ALL TESTS PASSED');
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
