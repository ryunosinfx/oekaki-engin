/**
 * Image file decoding and document placement helpers.
 *
 * Imported images and the optional initial images of new-canvas presets are
 * decoded to an HTMLImageElement and placed in the document without enlarging
 * them: the aspect ratio is preserved, the image is centered, and it is scaled
 * down only when it does not fit inside the document.
 */

/**
 * Decode a Blob/File into a loaded image. Rejects with a descriptive message
 * for a missing file or an image the browser cannot decode.
 *
 * @param {Blob} file
 * @param {{ label?: string }} [options]
 * @returns {Promise<HTMLImageElement>}
 */
export function decodeImageFile(file, { label = '画像ファイル' } = {}) {
  return new Promise((resolve, reject) => {
    if (!(file instanceof Blob)) {
      reject(new Error(`${label}が指定されていません。`));
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`${label}を読み込めませんでした。`));
      image.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error(`${label}を読み込めませんでした。`));
    reader.readAsDataURL(file);
  });
}

/**
 * Calculate an aspect-preserving, centered placement inside the document.
 * Scaling is capped at 1, so small images keep their native pixel size.
 *
 * The returned local `x` / `y` account for the layer's position offset: source
 * pixels are drawn in layer-local coordinates whose rendered document position
 * is offsetX / offsetY plus the local coordinate.
 *
 * @param {{ width: number, height: number }} documentSize
 * @param {number} naturalWidth
 * @param {number} naturalHeight
 * @param {{ offsetX?: number, offsetY?: number }} [layerPosition]
 * @returns {{ x: number, y: number, documentX: number, documentY: number, drawWidth: number, drawHeight: number, scale: number } | null}
 */
export function calculateImagePlacement(
  documentSize,
  naturalWidth,
  naturalHeight,
  layerPosition = {},
) {
  const width = documentSize?.width;
  const height = documentSize?.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || naturalWidth <= 0 || naturalHeight <= 0) {
    return null;
  }

  const scale = Math.min(1, width / naturalWidth, height / naturalHeight);
  const drawWidth = Math.max(1, Math.round(naturalWidth * scale));
  const drawHeight = Math.max(1, Math.round(naturalHeight * scale));
  const documentX = Math.floor((width - drawWidth) / 2);
  const documentY = Math.floor((height - drawHeight) / 2);
  const offsetX = Number.isFinite(Number(layerPosition.offsetX)) ? Number(layerPosition.offsetX) : 0;
  const offsetY = Number.isFinite(Number(layerPosition.offsetY)) ? Number(layerPosition.offsetY) : 0;

  return {
    x: documentX - offsetX,
    y: documentY - offsetY,
    documentX,
    documentY,
    drawWidth,
    drawHeight,
    scale,
  };
}

/**
 * Draw the decoded image into a paint layer's local canvas using document-based
 * centered placement. The layer's canvas remains the document-sized raster;
 * pixels outside that raster are clipped naturally by drawImage().
 *
 * @param {import('./layers.js').Layer} layer
 * @param {HTMLImageElement} image
 * @returns {{ x: number, y: number, documentX: number, documentY: number, drawWidth: number, drawHeight: number, scale: number } | null}
 */
export function drawImageOnLayer(layer, image) {
  if (!image || layer.kind !== 'paint') return null;

  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;
  const placement = calculateImagePlacement(
    { width: layer.width, height: layer.height },
    naturalWidth,
    naturalHeight,
    { offsetX: layer.offsetX, offsetY: layer.offsetY },
  );
  if (!placement) return null;

  layer.ctx.save();
  layer.ctx.globalCompositeOperation = 'source-over';
  layer.ctx.globalAlpha = 1;
  layer.ctx.drawImage(
    image,
    placement.x,
    placement.y,
    placement.drawWidth,
    placement.drawHeight,
  );
  layer.ctx.restore();
  layer.markRasterChanged();
  return placement;
}

/**
 * Derive a layer name from an imported filename. The extension is removed,
 * surrounding whitespace is trimmed, and the UI's 40-character limit is applied.
 *
 * @param {string} filename
 * @returns {string}
 */
export function layerNameFromFilename(filename) {
  const raw = String(filename ?? '').trim();
  const withoutExtension = raw.replace(/\.[^.]+$/, '').trim();
  const candidate = withoutExtension || raw || '画像';
  const limited = candidate.slice(0, 40);
  return limited || '画像';
}
