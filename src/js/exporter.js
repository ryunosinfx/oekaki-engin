/**
 * Image export helpers. Exports always composite only committed pixels from
 * visible layers at the document's native pixel dimensions. Selection overlays
 * and in-progress previews are not included.
 */

import { drawComposite } from './renderer.js';

/**
 * @param {import('./layers.js').LayerManager} layerManager
 * @returns {HTMLCanvasElement}
 */
export function createCompositeCanvas(layerManager) {
  const { width, height } = layerManager;
  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = width;
  outputCanvas.height = height;

  const ctx = outputCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('書き出しに必要なキャンバスを作成できませんでした。');
  }

  drawComposite(ctx, layerManager.layers);
  return outputCanvas;
}

/**
 * Return encoded PNG bytes. canvas.toBlob() is asynchronous, so this API
 * returns a Promise.
 *
 * @param {import('./layers.js').LayerManager} layerManager
 * @returns {Promise<Uint8Array>}
 */
export async function exportPngBytes(layerManager) {
  const blob = await canvasToBlob(createCompositeCanvas(layerManager));
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Return raw RGBA pixels synchronously. Bytes are row-major from the top-left
 * pixel, four bytes per pixel in R, G, B, A order.
 *
 * @param {import('./layers.js').LayerManager} layerManager
 * @returns {Uint8Array}
 */
export function exportRgbaBytes(layerManager) {
  const canvas = createCompositeCanvas(layerManager);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('合成イメージを読み取るキャンバスを作成できませんでした。');
  }

  const pixels = ctx.getImageData(0, 0, layerManager.width, layerManager.height);
  return new Uint8Array(pixels.data);
}

/**
 * Download a PNG file from the browser.
 *
 * @param {import('./layers.js').LayerManager} layerManager
 * @param {string} [filename]
 * @returns {Promise<{filename: string, blob: Blob, width: number, height: number}>}
 */
export async function exportPng(layerManager, filename = null) {
  const { width, height } = layerManager;
  const outputCanvas = createCompositeCanvas(layerManager);
  const blob = await canvasToBlob(outputCanvas);
  const resolvedName = filename ?? `oekaki-${width}x${height}.png`;
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = resolvedName;
  link.rel = 'noopener';
  link.style.display = 'none';

  document.body.appendChild(link);
  link.click();
  link.remove();

  // Give the browser enough time to start the download before freeing the URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);

  return { filename: resolvedName, blob, width, height };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<Blob>}
 */
function canvasToBlob(canvas) {
  if (typeof canvas.toBlob !== 'function') {
    throw new Error('このブラウザはPNGの書き出しに対応していません。');
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('PNGデータを作成できませんでした。'));
      }
    }, 'image/png');
  });
}
