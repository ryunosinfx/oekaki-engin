/**
 * PNG export helper. Composites the visible layers into a fresh canvas at the
 * document's native pixel dimensions and triggers a browser download.
 */

import { drawComposite } from './renderer.js';

/**
 * @param {import('./layers.js').LayerManager} layerManager
 * @param {string} [filename]
 * @returns {Promise<{filename: string, blob: Blob, width: number, height: number}>}
 */
export async function exportPng(layerManager, filename = null) {
  const { width, height } = layerManager;
  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = width;
  outputCanvas.height = height;

  const ctx = outputCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('PNGの書き出しに必要なキャンバスを作成できませんでした。');
  }

  // The displayed canvas may show a preview, but exports always use only
  // committed pixels from visible layers.
  drawComposite(ctx, layerManager.layers);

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
