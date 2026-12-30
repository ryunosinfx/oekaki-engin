/**
 * Rotate the pixels of the active range selection without moving the selection
 * boundary. Both lasso polygons and color-range row spans are supported:
 * selected pixels are extracted, rotated around the selection's center and
 * composited back only inside the original selection. Pixels outside the
 * selection stay untouched and vacated pixels inside it become transparent.
 *
 * Rotation itself is a pixel transformation, so callers capture a patch first
 * and register the operation as an undoable history command.
 */

import { SELECTION_COLOR, selectionBounds } from './selection.js';

export const MIN_SELECTION_ROTATION = -180;
export const MAX_SELECTION_ROTATION = 180;

/** Clamp a rotation angle to an integer in [-180, 180]. */
export function clampSelectionRotation(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(
    MIN_SELECTION_ROTATION,
    Math.min(MAX_SELECTION_ROTATION, Math.round(numeric)),
  );
}

/** Capture the original pixels in the selection's bounding box for UNDO. */
export function captureSelectionRotationPatch(layer, selection) {
  const bounds = selectionBounds(selection, layer.width, layer.height);
  if (!bounds) return null;

  return {
    bounds,
    x: bounds.x,
    y: bounds.y,
    imageData: layer.ctx.getImageData(bounds.x, bounds.y, bounds.width, bounds.height),
  };
}

/**
 * Apply a rotation to the pixels inside `selection`. `bounds` must describe
 * the same selection as the captured patch; omitted bounds are recomputed.
 * @param {import('./layers.js').Layer} layer
 * @param {object} selection
 * @param {number} rawAngle
 * @param {object | null} [bounds]
 * @returns {boolean} true when pixels were rotated
 */
export function rotateSelectionContent(layer, selection, rawAngle, bounds = null) {
  const angle = clampSelectionRotation(rawAngle);
  if (angle === 0) return false;

  const rect = bounds ?? selectionBounds(selection, layer.width, layer.height);
  if (!rect) return false;

  const patchWidth = rect.width;
  const patchHeight = rect.height;
  const document = layer.canvas.ownerDocument;
  const maskCanvas = document.createElement('canvas');
  const sourceCanvas = document.createElement('canvas');
  const rotatedCanvas = document.createElement('canvas');

  for (const canvas of [maskCanvas, sourceCanvas, rotatedCanvas]) {
    canvas.width = patchWidth;
    canvas.height = patchHeight;
  }

  const maskCtx = maskCanvas.getContext('2d');
  const sourceCtx = sourceCanvas.getContext('2d');
  const rotatedCtx = rotatedCanvas.getContext('2d');
  if (!maskCtx || !sourceCtx || !rotatedCtx) {
    throw new Error('2D canvas context is not available for selection rotation.');
  }

  // A raster mask keeps the destination clipped to the original selection.
  maskCtx.fillStyle = SELECTION_COLOR;

  if (selection.kind === 'lasso') {
    const points = selection.points;
    maskCtx.beginPath();
    maskCtx.moveTo(points[0].x - rect.x, points[0].y - rect.y);
    for (let index = 1; index < points.length; index += 1) {
      maskCtx.lineTo(points[index].x - rect.x, points[index].y - rect.y);
    }
    maskCtx.closePath();
    maskCtx.fill();
  } else if (selection.kind === 'color') {
    const spans = selection.spans;
    for (let index = 0; index < spans.length; index += 3) {
      const y = spans[index];
      if (y < rect.y || y >= rect.y + rect.height) continue;

      const spanStart = spans[index + 1];
      const spanEnd = spans[index + 2];
      const clippedStart = Math.max(rect.x, spanStart);
      const clippedEnd = Math.min(rect.x + rect.width - 1, spanEnd);
      if (clippedEnd < clippedStart) continue;

      maskCtx.fillRect(
        clippedStart - rect.x,
        y - rect.y,
        clippedEnd - clippedStart + 1,
        1,
      );
    }
  } else {
    return false;
  }

  // Extract only the selected pixels from the layer patch.
  sourceCtx.drawImage(
    layer.canvas,
    rect.x,
    rect.y,
    patchWidth,
    patchHeight,
    0,
    0,
    patchWidth,
    patchHeight,
  );
  sourceCtx.save();
  sourceCtx.globalCompositeOperation = 'destination-in';
  sourceCtx.drawImage(maskCanvas, 0, 0);
  sourceCtx.restore();

  // Rotate around the selection center in patch-local coordinates.
  const localCenterX = rect.centerX - rect.x;
  const localCenterY = rect.centerY - rect.y;
  rotatedCtx.save();
  rotatedCtx.translate(localCenterX, localCenterY);
  rotatedCtx.rotate((angle * Math.PI) / 180);
  rotatedCtx.translate(-localCenterX, -localCenterY);
  rotatedCtx.drawImage(sourceCanvas, 0, 0);
  rotatedCtx.restore();

  // The rotated pixels may only land inside the original selection.
  rotatedCtx.save();
  rotatedCtx.globalCompositeOperation = 'destination-in';
  rotatedCtx.drawImage(maskCanvas, 0, 0);
  rotatedCtx.restore();

  // Clear selected pixels, then put the rotated selection pixels in place.
  layer.ctx.save();
  layer.ctx.globalCompositeOperation = 'destination-out';
  layer.ctx.drawImage(maskCanvas, rect.x, rect.y);
  layer.ctx.restore();

  layer.ctx.save();
  layer.ctx.globalCompositeOperation = 'source-over';
  layer.ctx.globalAlpha = 1;
  layer.ctx.drawImage(rotatedCanvas, rect.x, rect.y);
  layer.ctx.restore();
  layer.markRasterChanged();

  return true;
}
