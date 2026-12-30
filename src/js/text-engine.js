/**
 * Pointer drag movement for SVG-equivalent text layers.
 *
 * Text layers do not accept brush strokes. While a text layer is active and the
 * brush/eraser tool is selected, dragging the canvas moves the text position.
 * The SVG model is updated live during the drag, and one UNDO/REDO command is
 * recorded when the pointer is released.
 */

export class TextMoveEngine {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   layerManager: import('./layers.js').LayerManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   history: import('./history.js').HistoryManager,
   *   getTool: () => {tool: 'brush' | 'eraser' | 'lasso' | 'color-select', colorBoundary: number},
   *   mapPointer?: (event: PointerEvent) => {x: number, y: number},
   *   onMove?: (position: {layerId: string, x: number, y: number}) => void,
   *   onCommit?: (info: {layerId: string, x: number, y: number}) => void,
   *   onMessage?: (message: string, options?: {error?: boolean}) => void
   * }} options
   */
  constructor(options) {
    this.canvas = options.canvas;
    this.layerManager = options.layerManager;
    this.renderer = options.renderer;
    this.history = options.history;
    this.getTool = options.getTool;
    this.mapPointer = options.mapPointer ?? null;
    this.onMove = options.onMove ?? null;
    this.onCommit = options.onCommit ?? null;
    this.onMessage = options.onMessage ?? null;

    this._pointerId = null;
    this._layerId = null;
    this._startPoint = null;
    this._startPosition = null;
    this._before = null;
    this._after = null;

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

  /** True while a text drag is in progress. */
  isMoving() {
    return this._pointerId !== null;
  }

  /** Cancel an in-progress drag and restore the original SVG position. */
  cancelMove() {
    if (this._pointerId === null) return;

    this._releaseCapture();
    const pointerId = this._pointerId;
    this._pointerId = null;
    const layerId = this._layerId;
    const before = this._before;
    const moveCallback = this.onMove;
    this._layerId = null;
    this._startPoint = null;
    this._startPosition = null;
    this._before = null;
    this._after = null;

    if (layerId && before && this.layerManager.getLayer(layerId)) {
      this.layerManager.setTextPosition(layerId, before.x, before.y);
      this.renderer.requestComposite();
      moveCallback?.({ layerId, x: before.x, y: before.y });
    }

    // Restore pointer capture release safely after state reset.
    try {
      if (pointerId !== null && this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore capture errors; pointer capture is already released.
    }
  }

  destroy() {
    this.cancelMove();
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

    const tool = this.getTool();
    if (tool?.tool !== 'brush' && tool?.tool !== 'eraser') return;

    const layer = this.layerManager.getActiveLayer();
    if (!layer || layer.editLocked || layer.kind !== 'text' || !layer.text) return;

    this._pointerId = event.pointerId;
    this._layerId = layer.id;
    this._startPoint = this._toPoint(event);
    this._startPosition = { x: layer.text.x, y: layer.text.y };
    this._before = layer.getTextSnapshot();

    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail for synthetic events; drag handling still works.
    }

    event.preventDefault();
  }

  _handlePointerMove(event) {
    if (event.pointerId !== this._pointerId) return;

    const layer = this.layerManager.getLayer(this._layerId);
    if (!layer) {
      this.cancelMove();
      return;
    }

    const point = this._toPoint(event);
    const width = this.layerManager.width;
    const height = this.layerManager.height;
    const nextX = clampPosition(this._startPosition.x + (point.x - this._startPoint.x), width);
    const nextY = clampPosition(this._startPosition.y + (point.y - this._startPoint.y), height);

    if (nextX === layer.text.x && nextY === layer.text.y) {
      event.preventDefault();
      return;
    }

    this.layerManager.setTextPosition(layer.id, nextX, nextY);
    this.renderer.requestComposite();
    this.onMove?.({ layerId: layer.id, x: nextX, y: nextY });
    event.preventDefault();
  }

  _handlePointerUp(event) {
    if (event.pointerId !== this._pointerId) return;
    event.preventDefault();

    const layerId = this._layerId;
    const layer = layerId ? this.layerManager.getLayer(layerId) : null;
    const before = this._before;
    const after = layer ? layer.getTextSnapshot() : null;
    const pointerId = this._pointerId;

    this._pointerId = null;
    this._layerId = null;
    this._startPoint = null;
    this._startPosition = null;
    this._before = null;
    this._after = null;
    this._releaseCapture(pointerId);

    if (!layer || !before || !after) return;

    if (before.x === after.x && before.y === after.y) return;

    this.history.execute({
      label: `テキストを移動: ${layer.name}`,
      redo: () => {
        this.layerManager.setTextPosition(layerId, after.x, after.y);
        this.renderer.requestComposite();
      },
      undo: () => {
        this.layerManager.setTextPosition(layerId, before.x, before.y);
        this.renderer.requestComposite();
      },
    });

    this.onCommit?.({ layerId, x: after.x, y: after.y });
  }

  _handlePointerCancel(event) {
    if (event.pointerId !== this._pointerId) return;
    this.cancelMove();
  }

  _handleWindowBlur() {
    if (this._pointerId !== null) this.cancelMove();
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

function clampPosition(value, maximum) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return Math.round(maximum / 2);
  return Math.round(Math.max(0, Math.min(maximum, numeric)));
}
