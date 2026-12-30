/**
 * Canvas compositor for layers, blend modes, selection overlays and live stroke
 * previews.
 *
 * `displayCanvas` is what the user sees. `previewCanvas` is a hidden working
 * canvas used while dragging: it holds a copy of the active layer plus the
 * in-progress stroke, so previews respect layer opacity, blend mode and erasing.
 */

import { SELECTION_COLOR } from './selection.js';

/**
 * Composite visible layers onto a context at native document dimensions.
 *
 * Blend modes:
 * - normal: source-over (そのまま)
 * - multiply: native Canvas multiply compositing (乗算)
 * - subtract: channel-wise `max(0, destination - source)` blended with alpha
 *   compositing (減算), calculated per pixel because Canvas 2D has no native
 *   subtract composite operation.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {ReadonlyArray<import('./layers.js').Layer>} layers
 * @param {{preview?: {layerId: string, canvas: HTMLCanvasElement} | null}} [options]
 */
export function drawComposite(ctx, layers, options = {}) {
  const preview = options.preview ?? null;
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;

  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;

  for (const layer of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;

    // Paint layers keep local raster coordinates and are positioned by their
    // offset. Text layers already return a document-space render canvas that
    // combines paint at its offset with text at the SVG model position.
    const previewCanvas = preview && preview.layerId === layer.id
      ? preview.canvas
      : null;
    const sourceCanvas = previewCanvas
      ?? (layer.kind === 'text' ? layer.getRenderCanvas() : layer.canvas);
    const offsetX = previewCanvas !== null
      ? layer.offsetX
      : layer.kind === 'text' ? 0 : layer.offsetX;
    const offsetY = previewCanvas !== null
      ? layer.offsetY
      : layer.kind === 'text' ? 0 : layer.offsetY;

    if (layer.blendMode === 'subtract') {
      drawSubtractLayer(ctx, sourceCanvas, layer.opacity, width, height, offsetX, offsetY);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      continue;
    }

    ctx.globalCompositeOperation = layer.blendMode === 'multiply'
      ? 'multiply'
      : 'source-over';
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(sourceCanvas, offsetX, offsetY);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  ctx.restore();
}

/**
 * Composite one layer with subtract blending. Both source and destination are
 * read as unpremultiplied RGBA; selected pixels are written back to the context.
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {number} opacity
 * @param {number} width
 * @param {number} height
 * @param {number} [offsetX]
 * @param {number} [offsetY]
 */
function drawSubtractLayer(ctx, sourceCanvas, opacity, width, height, offsetX = 0, offsetY = 0) {
  const sourceCtx = sourceCanvas.getContext('2d');
  if (!sourceCtx) return;

  const destination = ctx.getImageData(0, 0, width, height);
  const sourceWidth = sourceCanvas.width;
  const sourceHeight = sourceCanvas.height;
  const source = sourceCtx.getImageData(0, 0, sourceWidth, sourceHeight);
  const dst = destination.data;
  const src = source.data;

  // Source coordinates map to document coordinates through the layer offset.
  // Only the intersecting region can affect the destination.
  const sourceXStart = Math.max(0, -offsetX);
  const sourceXEnd = Math.min(sourceWidth, width - offsetX);
  const sourceYStart = Math.max(0, -offsetY);
  const sourceYEnd = Math.min(sourceHeight, height - offsetY);
  if (sourceXEnd <= sourceXStart || sourceYEnd <= sourceYStart) return;

  for (let sourceY = sourceYStart; sourceY < sourceYEnd; sourceY += 1) {
    const destinationY = sourceY + offsetY;
    for (let sourceX = sourceXStart; sourceX < sourceXEnd; sourceX += 1) {
      const destinationX = sourceX + offsetX;
      const sourceOffset = (sourceY * sourceWidth + sourceX) * 4;
      const destinationOffset = (destinationY * width + destinationX) * 4;
      const sourceAlpha = (src[sourceOffset + 3] / 255) * opacity;
      if (sourceAlpha <= 0) continue;

      const destinationAlpha = dst[destinationOffset + 3] / 255;
      const resultAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
      const remainingDestination = (1 - sourceAlpha) * destinationAlpha;

      // The blend is only applied where both layers cover the pixel. Where the
      // destination is transparent, the source keeps its own color.
      for (let channel = 0; channel < 3; channel += 1) {
        const sourceColor = src[sourceOffset + channel] / 255;
        const destinationColor = dst[destinationOffset + channel] / 255;
        const blended = Math.max(0, destinationColor - sourceColor);

        const premultiplied =
          sourceAlpha * (1 - destinationAlpha) * sourceColor
          + sourceAlpha * destinationAlpha * blended
          + remainingDestination * destinationColor;

        dst[destinationOffset + channel] = resultAlpha > 0
          ? Math.round((premultiplied / resultAlpha) * 255)
          : 0;
      }

      dst[destinationOffset + 3] = Math.round(resultAlpha * 255);
    }
  }

  ctx.putImageData(destination, 0, 0);
}

export class CanvasRenderer {
  /**
   * @param {{displayCanvas: HTMLCanvasElement, previewCanvas: HTMLCanvasElement, layerManager: import('./layers.js').LayerManager}} options
   */
  constructor({ displayCanvas, previewCanvas, layerManager, onComposite = null }) {
    this.displayCanvas = displayCanvas;
    this.previewCanvas = previewCanvas;
    this.layerManager = layerManager;
    this.onComposite = typeof onComposite === 'function' ? onComposite : null;

    /** @type {{layerId: string, canvas: HTMLCanvasElement} | null} */
    this._preview = null;
    /** @type {{kind: 'lasso', points: {x: number, y: number}[]} | null} */
    this._selectionPreview = null;
    this._rafId = null;
  }

  /** Resize the visible and preview canvases to the document dimensions. */
  resize(width, height) {
    this.displayCanvas.width = width;
    this.displayCanvas.height = height;

    this.previewCanvas.width = width;
    this.previewCanvas.height = height;

    this._preview = null;
    this._selectionPreview = null;
    this.requestComposite();
  }

  /**
   * Set (or replace) the in-progress stroke preview.
   * @param {{layerId: string, canvas: HTMLCanvasElement} | null} preview
   */
  setPreview(preview) {
    this._preview = preview;
    this.requestComposite();
  }

  clearPreview() {
    this._preview = null;
    this.requestComposite();
  }

  /**
   * Show an in-progress lasso polygon while the user drags.
   * @param {{kind: 'lasso', points: {x: number, y: number}[]} | null} preview
   */
  setSelectionPreview(preview) {
    this._selectionPreview = preview;
    this.requestComposite();
  }

  clearSelectionPreview() {
    this._selectionPreview = null;
    this.requestComposite();
  }

  /** Cancel pending animation work and detach from the current layers. */
  destroy() {
    if (this._rafId !== null) {
      if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this._rafId);
      }
      this._rafId = null;
    }
    this.layerManager = null;
    this._preview = null;
    this._selectionPreview = null;
    this.onComposite = null;
  }

  /** Schedule a composite on the next animation frame. */
  requestComposite() {
    if (!this.layerManager || this._rafId !== null) return;

    const raf = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (callback) => setTimeout(callback, 16);

    this._rafId = raf(() => {
      this._rafId = null;
      if (this.layerManager) this.compositeNow();
    });
  }

  /** Composite immediately. */
  compositeNow() {
    if (!this.layerManager) return;
    const ctx = this.displayCanvas.getContext('2d');
    if (!ctx) return;

    drawComposite(ctx, this.layerManager.layers, { preview: this._preview });

    const activeLayer = this.layerManager.getActiveLayer();
    const overlayOffsetX = activeLayer?.kind === 'text'
      ? 0
      : activeLayer?.offsetX ?? 0;
    const overlayOffsetY = activeLayer?.kind === 'text'
      ? 0
      : activeLayer?.offsetY ?? 0;

    if (activeLayer?.selection) {
      drawSelectionOverlay(ctx, activeLayer.selection, false, overlayOffsetX, overlayOffsetY);
    }

    if (this._selectionPreview) {
      drawSelectionOverlay(ctx, this._selectionPreview, true, overlayOffsetX, overlayOffsetY);
    }
    if (!this._preview) this.onComposite?.();
  }

  /**
   * Read the committed composite without selection overlays. Used as the color
   * source for color-range selection.
   * @returns {ImageData}
   */
  getCompositeImageData() {
    const { width, height } = this.layerManager;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('合成イメージを読み取るキャンバスを作成できませんでした。');

    drawComposite(ctx, this.layerManager.layers);
    return ctx.getImageData(0, 0, width, height);
  }
}

function drawSelectionOverlay(ctx, selection, temporary, offsetX = 0, offsetY = 0) {
  if (!selection) return;

  ctx.save();
  // Selections are stored in layer-local coordinates so they move with the
  // layer and rotate against its local raster.
  ctx.translate(offsetX, offsetY);

  if (selection.kind === 'lasso') {
    const points = selection.points;
    if (!points.length) {
      ctx.restore();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }
    if (points.length >= 3) ctx.closePath();

    if (points.length >= 3) {
      ctx.fillStyle = 'rgba(255, 122, 89, 0.12)';
      ctx.fill();
    }

    ctx.strokeStyle = temporary ? '#ffb09d' : SELECTION_COLOR;
    ctx.lineWidth = temporary ? 3 : 2.5;
    ctx.setLineDash(temporary ? [14, 8] : [9, 6]);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (selection.kind === 'color') {
    ctx.globalAlpha = temporary ? 0.12 : 0.16;
    ctx.fillStyle = SELECTION_COLOR;
    const spans = selection.spans;
    for (let index = 0; index < spans.length; index += 3) {
      const y = spans[index];
      const xStart = spans[index + 1];
      const xEnd = spans[index + 2];
      ctx.fillRect(xStart, y, xEnd - xStart + 1, 1);
    }
  }

  ctx.restore();
}
