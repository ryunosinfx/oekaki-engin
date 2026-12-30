/**
 * Pointer-driven stroke engine.
 *
 * Responsibilities:
 * - convert mouse/touch/pen drags into stroke points;
 * - render a live preview without mutating the layer;
 * - on release, snapshot the affected pixels and commit an UNDO/REDO command.
 *
 * The engine is deliberately independent from the UI except for the supplied
 * callbacks and the `getStyle` function.
 */

import { MAX_BRUSH_SIZE, normalizeHexColor } from './config.js';
import { BRUSH_MODE, ERASER_MODE, Stroke, StrokeRenderer } from './stroke.js';
import { SELECTION_COLOR, forEachSpanInRows } from './selection.js';
import { normalizeTone, toneMaskPixel } from './tone.js';

export class StrokeEngine {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   previewCanvas: HTMLCanvasElement,
   *   layerManager: import('./layers.js').LayerManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   history: import('./history.js').HistoryManager,
   *   getStyle: () => {
   *     color: string,
   *     tone?: {pattern?: string, density?: number, foreground?: string, background?: string} | null,
   *     width: number,
   *     tool: 'brush' | 'eraser'
   *   },
   *   mapPointer?: (event: PointerEvent) => {x: number, y: number},
   *   onCommit?: (info: {stroke: Stroke, layerId: string}) => void
   * }} options
   */
  constructor(options) {
    this.canvas = options.canvas;
    this.previewCanvas = options.previewCanvas;
    this.layerManager = options.layerManager;
    this.renderer = options.renderer;
    this.history = options.history;
    this.getStyle = options.getStyle;
    this.mapPointer = options.mapPointer ?? null;
    this.onCommit = options.onCommit ?? null;

    this.previewCtx = this.previewCanvas.getContext('2d');
    if (!this.previewCtx) {
      throw new Error('2D canvas context is not available for stroke previews.');
    }

    // Patch-sized scratch canvases used only when a stroke must be clipped to a
    // color-range mask. They keep per-stroke work proportional to the stroke's
    // bounding rectangle instead of allocating a full document-sized canvas.
    this._strokeScratch = document.createElement('canvas');
    this._strokeScratchCtx = this._strokeScratch.getContext('2d');
    this._maskScratch = document.createElement('canvas');
    this._maskScratchCtx = this._maskScratch.getContext('2d');
    if (!this._strokeScratchCtx || !this._maskScratchCtx) {
      throw new Error('2D canvas context is not available for selection scratch canvases.');
    }

    this._pointerId = null;
    this._points = [];
    this._offsetX = 0;
    this._offsetY = 0;
    this._activeLayerId = null;
    this._style = null;

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onPointerCancel = this._handlePointerCancel.bind(this);
    this._onWindowBlur = this._handleWindowBlur.bind(this);

    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerCancel);
    window.addEventListener('blur', this._onWindowBlur);
  }

  /** True while a pointer drag is in progress. */
  isDrawing() {
    return this._pointerId !== null;
  }

  /**
   * Cancel the in-progress stroke without committing it.
   */
  cancelStroke() {
    if (this._pointerId === null) return;

    this._releaseCapture();
    this._pointerId = null;
    this._points = [];
    this._offsetX = 0;
    this._offsetY = 0;
    this._style = null;
    this._activeLayerId = null;
    this.renderer.clearPreview();
  }

  /** Remove listeners so the engine can be discarded safely. */
  destroy() {
    this.cancelStroke();
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerCancel);
    window.removeEventListener('blur', this._onWindowBlur);
  }

  _handlePointerDown(event) {
    if (this._pointerId !== null) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.isPrimary === false) return;

    const layerId = this.layerManager.activeLayerId;
    const layer = layerId ? this.layerManager.getLayer(layerId) : null;
    if (!layer) return;

    // Edit-locked layers and text layers do not accept brush strokes.
    if (layer.editLocked) return;
    if (layer.kind === 'text') return;

    const requested = this.getStyle();
    if (
      requested?.tool !== 'brush'
      && requested?.tool !== 'eraser'
    ) {
      return;
    }

    const width = Math.max(
      1,
      Math.min(MAX_BRUSH_SIZE, Number(requested?.width) || 1),
    );

    this._pointerId = event.pointerId;
    this._activeLayerId = layer.id;
    this._offsetX = layer.offsetX;
    this._offsetY = layer.offsetY;
    const documentPoint = this._toPoint(event);
    this._points = [{
      x: documentPoint.x - this._offsetX,
      y: documentPoint.y - this._offsetY,
    }];
    const tone = requested?.tool === 'eraser' || !requested?.tone
      ? null
      : normalizeTone(requested.tone);
    this._style = {
      color: tone ? tone.foreground : normalizeHexColor(requested?.color, '#111827'),
      tone,
      width,
      mode: requested?.tool === 'eraser' ? ERASER_MODE : 'source-over',
    };

    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail for synthetic pointer events; drawing still works.
    }

    this._renderPreview();
    event.preventDefault();
  }

  _handlePointerMove(event) {
    if (event.pointerId !== this._pointerId) return;

    const coalesced = typeof event.getCoalescedEvents === 'function'
      ? event.getCoalescedEvents()
      : [event];

    const events = Array.isArray(coalesced) && coalesced.length ? coalesced : [event];
    let changed = false;

    for (const sample of events) {
      const documentPoint = this._toPoint(sample);
      const point = {
        x: documentPoint.x - this._offsetX,
        y: documentPoint.y - this._offsetY,
      };
      const last = this._points[this._points.length - 1];
      if (last && Math.abs(point.x - last.x) < 0.01 && Math.abs(point.y - last.y) < 0.01) {
        continue;
      }
      this._points.push(point);
      changed = true;
    }

    if (changed) this._renderPreview();
    event.preventDefault();
  }

  _handlePointerUp(event) {
    if (event.pointerId !== this._pointerId) return;
    event.preventDefault();
    this._finishStroke();
  }

  _handlePointerCancel(event) {
    if (event.pointerId !== this._pointerId) return;
    this.cancelStroke();
  }

  _handleWindowBlur() {
    if (this._pointerId !== null) this.cancelStroke();
  }

  _finishStroke() {
    const pointerId = this._pointerId;
    const layerId = this._activeLayerId;
    const style = this._style;
    const points = this._points;

    this._pointerId = null;
    this._activeLayerId = null;
    this._style = null;
    this._points = [];
    this._offsetX = 0;
    this._offsetY = 0;
    this._releaseCapture(pointerId);

    this.renderer.clearPreview();

    if (!layerId || !style || !points.length) return;

    const layer = this.layerManager.getLayer(layerId);
    if (!layer) return;

    const stroke = new Stroke(points, {
      color: style.color,
      tone: style.tone,
      width: style.width,
      mode: style.mode,
    });

    // Capture the selection in effect at commit time. UNDO/REDO ordering keeps
    // selection commands ahead of this stroke, so redo must clip the same region.
    const selectionAtCommit = layer.selection ?? null;

    // The patch is captured before the final stroke is applied. Undo restores
    // exactly these pixels; redo redraws the same vector stroke.
    const patch = StrokeRenderer.capturePatch(
      layer.ctx,
      stroke,
      this.layerManager.width,
      this.layerManager.height,
    );

    if (!patch) return;

    const baseLabel = stroke.isEraser
      ? `消しゴム (${stroke.width}px)`
      : `ストローク (${stroke.width}px)`;
    const label = selectionAtCommit ? `${baseLabel} / 選択範囲内` : baseLabel;

    const command = {
      label,
      redo: () => {
        this._applyStroke(layer.ctx, stroke, selectionAtCommit);
        layer.markRasterChanged();
        this.renderer.clearPreview();
        this.renderer.requestComposite();
      },
      undo: () => {
        layer.ctx.putImageData(patch.imageData, patch.x, patch.y);
        layer.markRasterChanged();
        this.renderer.clearPreview();
        this.renderer.requestComposite();
      },
    };

    this.history.execute(command);
    this.renderer.clearPreview();

    if (this.onCommit) {
      this.onCommit({ stroke, layerId });
    }
  }

  _renderPreview() {
    if (!this._activeLayerId || !this._style || !this._points.length) return;

    const layer = this.layerManager.getLayer(this._activeLayerId);
    if (!layer || !this.previewCtx) return;

    // Copy the committed active layer, then draw the in-progress stroke on top.
    // This is the same result the layer would have after the stroke is committed,
    // and it respects layer opacity and destination-out erasing in the preview.
    this.previewCtx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    this.previewCtx.drawImage(layer.canvas, 0, 0);

    const stroke = new Stroke(this._points, this._style);
    this._applyStroke(this.previewCtx, stroke, layer.selection ?? null);

    this.renderer.setPreview({
      layerId: this._activeLayerId,
      canvas: this.previewCanvas,
    });
  }

  /**
   * Draw a stroke directly or clip it to a layer's selection. Lasso selections
   * use a polygon clip; color selections rasterize a patch-sized mask from their
   * row spans and apply it with `destination-in` before compositing the stroke.
   * @param {CanvasRenderingContext2D} ctx
   * @param {Stroke} stroke
   * @param {object | null} selection
   */
  _applyStroke(ctx, stroke, selection) {
    if (stroke.tone) {
      this._applyToneStroke(ctx, stroke, selection);
      return;
    }

    if (!selection) {
      StrokeRenderer.draw(ctx, stroke);
      return;
    }

    if (selection.kind === 'lasso') {
      ctx.save();
      this._clipPolygon(ctx, selection.points);
      StrokeRenderer.draw(ctx, stroke);
      ctx.restore();
      return;
    }

    if (selection.kind === 'color') {
      const rect = StrokeRenderer.getPatchRect(
        stroke,
        this.layerManager.width,
        this.layerManager.height,
      );
      if (!rect) return;

      this._ensureScratch(rect.width, rect.height);

      const strokeCtx = this._strokeScratchCtx;
      const maskCtx = this._maskScratchCtx;

      strokeCtx.clearRect(0, 0, rect.width, rect.height);
      strokeCtx.save();
      strokeCtx.translate(-rect.x, -rect.y);
      StrokeRenderer.draw(strokeCtx, stroke, BRUSH_MODE);
      strokeCtx.restore();

      maskCtx.clearRect(0, 0, rect.width, rect.height);
      maskCtx.fillStyle = SELECTION_COLOR;
      forEachSpanInRows(
        selection,
        rect.y,
        rect.y + rect.height,
        (y, spanStart, spanEnd) => {
          const clippedStart = Math.max(rect.x, spanStart);
          const clippedEnd = Math.min(rect.x + rect.width - 1, spanEnd);
          if (clippedEnd < clippedStart) return;
          maskCtx.fillRect(
            clippedStart - rect.x,
            y - rect.y,
            clippedEnd - clippedStart + 1,
            1,
          );
        },
      );

      strokeCtx.save();
      strokeCtx.globalCompositeOperation = 'destination-in';
      strokeCtx.drawImage(this._maskScratch, 0, 0);
      strokeCtx.restore();

      ctx.save();
      ctx.globalCompositeOperation = stroke.mode;
      ctx.drawImage(this._strokeScratch, rect.x, rect.y);
      ctx.restore();
    }
  }

  /**
   * Rasterize a tone stroke in its patch. First draw the smooth stroke path as
   * an alpha mask, intersect it with lasso/color-range selections through the
   * mask scratch canvas, then replace masked pixels with the two tone colors
   * using document coordinates. Erasing uses the same shape mask so choosing a
   * tone does not change the eraser's transparentization.
   * @param {CanvasRenderingContext2D} ctx
   * @param {Stroke} stroke
   * @param {object | null} selection
   */
  _applyToneStroke(ctx, stroke, selection) {
    if (!stroke.tone) return;

    const rect = StrokeRenderer.getPatchRect(
      stroke,
      this.layerManager.width,
      this.layerManager.height,
    );
    if (!rect) return;

    this._ensureScratch(rect.width, rect.height);

    const shapeCtx = this._strokeScratchCtx;
    const maskCtx = this._maskScratchCtx;

    shapeCtx.clearRect(0, 0, rect.width, rect.height);
    shapeCtx.save();
    shapeCtx.translate(-rect.x, -rect.y);
    StrokeRenderer.draw(shapeCtx, stroke, BRUSH_MODE);
    shapeCtx.restore();

    if (selection) {
      maskCtx.clearRect(0, 0, rect.width, rect.height);
      maskCtx.fillStyle = '#000000';

      if (selection.kind === 'lasso') {
        maskCtx.save();
        maskCtx.translate(-rect.x, -rect.y);
        maskCtx.beginPath();
        maskCtx.moveTo(selection.points[0].x, selection.points[0].y);
        for (let index = 1; index < selection.points.length; index += 1) {
          maskCtx.lineTo(selection.points[index].x, selection.points[index].y);
        }
        maskCtx.closePath();
        maskCtx.fill();
        maskCtx.restore();
      } else if (selection.kind === 'color') {
        forEachSpanInRows(
          selection,
          rect.y,
          rect.y + rect.height,
          (y, spanStart, spanEnd) => {
            const clippedStart = Math.max(rect.x, spanStart);
            const clippedEnd = Math.min(rect.x + rect.width - 1, spanEnd);
            if (clippedEnd < clippedStart) return;
            maskCtx.fillRect(
              clippedStart - rect.x,
              y - rect.y,
              clippedEnd - clippedStart + 1,
              1,
            );
          },
        );
      }

      shapeCtx.save();
      shapeCtx.globalCompositeOperation = 'destination-in';
      shapeCtx.drawImage(this._maskScratch, 0, 0);
      shapeCtx.restore();
    }

    if (stroke.mode === ERASER_MODE) {
      ctx.save();
      ctx.globalCompositeOperation = ERASER_MODE;
      ctx.drawImage(this._strokeScratch, rect.x, rect.y);
      ctx.restore();
      return;
    }

    const imageData = shapeCtx.getImageData(0, 0, rect.width, rect.height);
    const foreground = toneHexToRgb(stroke.tone.foreground);
    const background = toneHexToRgb(stroke.tone.background);
    const documentSize = {
      width: this.layerManager.width,
      height: this.layerManager.height,
    };

    for (let localY = 0; localY < rect.height; localY += 1) {
      const documentY = rect.y + localY;
      for (let localX = 0; localX < rect.width; localX += 1) {
        const offset = (localY * rect.width + localX) * 4;
        const color = toneMaskPixel(rect.x + localX, documentY, stroke.tone, documentSize)
          ? foreground
          : background;
        imageData.data[offset] = color[0];
        imageData.data[offset + 1] = color[1];
        imageData.data[offset + 2] = color[2];
        // Preserve the stroke shape's alpha (including selection and edge AA).
      }
    }

    shapeCtx.putImageData(imageData, 0, 0);

    ctx.save();
    ctx.globalCompositeOperation = BRUSH_MODE;
    ctx.drawImage(this._strokeScratch, rect.x, rect.y);
    ctx.restore();
  }

  _clipPolygon(ctx, points) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }
    ctx.closePath();
    ctx.clip();
  }

  _ensureScratch(width, height) {
    if (this._strokeScratch.width !== width || this._strokeScratch.height !== height) {
      this._strokeScratch.width = width;
      this._strokeScratch.height = height;
    }
    if (this._maskScratch.width !== width || this._maskScratch.height !== height) {
      this._maskScratch.width = width;
      this._maskScratch.height = height;
    }
  }

  _toPoint(event) {
    if (this.mapPointer) return this.mapPointer(event);

    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);

    return {
      x: (event.clientX - rect.left) * (this.layerManager.width / width),
      y: (event.clientY - rect.top) * (this.layerManager.height / height),
    };
  }

  _releaseCapture(pointerId = this._pointerId) {
    if (pointerId === null) return;
    try {
      if (this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore capture errors; the pointer has already been released.
    }
  }
}

function toneHexToRgb(value) {
  const normalized = normalizeHexColor(value, '#000000');
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}
