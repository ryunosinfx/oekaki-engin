/**
 * Image export helpers. Exports always composite only committed pixels from
 * visible layers at the document's native pixel dimensions. Selection overlays
 * and in-progress previews are not included.
 */

import { drawComposite } from './renderer.js';
import { encodePsd } from './psd.js';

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
 * Return encoded Photoshop PSD bytes synchronously. Visible and hidden layers
 * are retained with their names, stack order, visibility, opacity, blend mode
 * and rasterized text content. The flattened composite is included as well.
 *
 * @param {import('./layers.js').LayerManager} layerManager
 * @returns {Uint8Array}
 */
export function exportPsdBytes(layerManager) {
  const compositeCanvas = createCompositeCanvas(layerManager);
  const layers = layerManager.layers.map((layer) => ({
    name: layer.name,
    canvas: layer.getAlignedRenderCanvas(),
    visible: layer.visible,
    opacity: layer.opacity,
    blendMode: layer.blendMode,
  }));

  return encodePsd({
    width: layerManager.width,
    height: layerManager.height,
    layers,
    compositeCanvas,
  });
}

/**
 * Encode a per-layer RGBA canvas as PNG bytes.
 *
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<Uint8Array>}
 */
async function layerCanvasPngBytes(canvas) {
  const blob = await canvasToBlob(canvas);
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Encode bytes as unpadded base64url (RFC 4648 §5): `+`→`-`, `/`→`_`,
 * trailing `=` removed.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64Url(bytes) {
  let binary = '';
  const chunkSize = 8192;
  for (let position = 0; position < bytes.length; position += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(position, position + chunkSize));
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Return a JSON string for API consumers. Each entry in `layers` is a native
 * layer raster encoded as PNG and carries its `format` plus an unpadded
 * base64url binary string. Layers are listed bottom-to-top, matching the
 * profile and getProfile() order. Layer metadata (visibility, opacity, blend
 * mode and kind) is separate from the raster bytes; text layers use the same
 * rasterized render canvas as the compositor.
 *
 * PNG encoding is asynchronous, so this method returns a Promise<string>.
 *
 * @param {import('./layers.js').LayerManager} layerManager
 * @returns {Promise<string>}
 */
export async function exportJsonLayers(layerManager) {
  const layers = [];

  for (let index = 0; index < layerManager.layers.length; index += 1) {
    const layer = layerManager.layers[index];
    const pngBytes = await layerCanvasPngBytes(layer.getAlignedRenderCanvas());
    layers.push({
      index,
      name: layer.name,
      kind: layer.kind,
      blendMode: layer.blendMode,
      opacity: layer.opacity,
      visible: layer.visible,
      offsetX: layer.offsetX,
      offsetY: layer.offsetY,
      format: 'png',
      binaryBase64Url: bytesToBase64Url(pngBytes),
    });
  }

  return JSON.stringify({
    width: layerManager.width,
    height: layerManager.height,
    layerCount: layers.length,
    layerOrder: 'bottom-to-top',
    binaryEncoding: 'base64url',
    layers,
  });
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
  downloadBlob(blob, resolvedName);

  return { filename: resolvedName, blob, width, height };
}

/**
 * Download a layered Photoshop PSD file from the browser.
 *
 * @param {import('./layers.js').LayerManager} layerManager
 * @param {string} [filename]
 * @returns {Promise<{filename: string, blob: Blob, bytes: Uint8Array, width: number, height: number}>}
 */
export async function exportPsd(layerManager, filename = null) {
  const { width, height } = layerManager;
  const bytes = exportPsdBytes(layerManager);
  const blob = new Blob([bytes], { type: 'image/vnd.adobe.photoshop' });
  const resolvedName = filename ?? `oekaki-${width}x${height}.psd`;
  downloadBlob(blob, resolvedName);

  return { filename: resolvedName, blob, bytes, width, height };
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';

  document.body.appendChild(link);
  link.click();
  link.remove();

  // Give the browser enough time to start the download before freeing the URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
