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
import { ERASER_MODE, Stroke, StrokeRenderer } from './stroke.js';

export class StrokeEngine {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   previewCanvas: HTMLCanvasElement,
   *   layerManager: import('./layers.js').LayerManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   history: import('./history.js').HistoryManager,
   *   getStyle: () => {color: string, width: number, tool: 'brush' | 'eraser'},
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
    this.onCommit = options.onCommit ?? null;

    this.previewCtx = this.previewCanvas.getContext('2d');
    if (!this.previewCtx) {
      throw new Error('2D canvas context is not available for stroke previews.');
    }

    this._pointerId = null;
    this._points = [];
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

    const requested = this.getStyle();
    const width = Math.max(
      1,
      Math.min(MAX_BRUSH_SIZE, Number(requested?.width) || 1),
    );

    this._pointerId = event.pointerId;
    this._activeLayerId = layer.id;
    this._points = [this._toPoint(event)];
    this._style = {
      color: normalizeHexColor(requested?.color, '#111827'),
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
      const point = this._toPoint(sample);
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
    this._releaseCapture(pointerId);

    this.renderer.clearPreview();

    if (!layerId || !style || !points.length) return;

    const layer = this.layerManager.getLayer(layerId);
    if (!layer) return;

    const stroke = new Stroke(points, {
      color: style.color,
      width: style.width,
      mode: style.mode,
    });

    // The patch is captured before the final stroke is applied. Undo restores
    // exactly these pixels; redo redraws the same vector stroke.
    const patch = StrokeRenderer.capturePatch(
      layer.ctx,
      stroke,
      this.layerManager.width,
      this.layerManager.height,
    );

    if (!patch) return;

    const label = stroke.isEraser
      ? `消しゴム (${stroke.width}px)`
      : `ストローク (${stroke.width}px)`;

    const command = {
      label,
      redo: () => {
        StrokeRenderer.draw(layer.ctx, stroke);
        this.renderer.clearPreview();
        this.renderer.requestComposite();
      },
      undo: () => {
        layer.ctx.putImageData(patch.imageData, patch.x, patch.y);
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
    StrokeRenderer.draw(this.previewCtx, stroke);

    this.renderer.setPreview({
      layerId: this._activeLayerId,
      canvas: this.previewCanvas,
    });
  }

  _toPoint(event) {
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
