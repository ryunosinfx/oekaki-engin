/**
 * Pointer tool for range selection.
 *
 * - Lasso: drag to trace a closed polygon on the active layer.
 * - Color range: click a visible pixel to flood-fill the connected region whose
 *   colors stay within the chosen boundary threshold from the clicked color.
 *
 * The tool does not paint pixels; it assigns a selection to the active layer and
 * records a history command so selection changes participate in UNDO/REDO.
 */

import {
  clampColorBoundary,
  createColorSelection,
  createLassoSelection,
  translateSelection,
} from './selection.js';

export class SelectionEngine {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   layerManager: import('./layers.js').LayerManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   history: import('./history.js').HistoryManager,
   *   getTool: () => {tool: 'brush' | 'eraser' | 'lasso' | 'color-select', colorBoundary: number},
   *   mapPointer?: (event: PointerEvent) => {x: number, y: number},
   *   onCommit?: (info: {selection: object, layerId: string}) => void,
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
    this.onCommit = options.onCommit ?? null;
    this.onMessage = options.onMessage ?? null;

    this._pointerId = null;
    this._points = [];
    this._layerId = null;
    this._offsetX = 0;
    this._offsetY = 0;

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

  /** True while a lasso drag is in progress. */
  isSelecting() {
    return this._pointerId !== null;
  }

  /** Cancel the in-progress lasso without creating a selection. */
  cancelSelection() {
    if (this._pointerId === null) return;

    this._releaseCapture();
    this._pointerId = null;
    this._points = [];
    this._layerId = null;
    this._offsetX = 0;
    this._offsetY = 0;
    this.renderer.clearSelectionPreview();
  }

  destroy() {
    this.cancelSelection();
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
    if (tool?.tool === 'color-select') {
      event.preventDefault();
      this._selectByColor(clampColorBoundary(tool.colorBoundary), this._toPoint(event));
      return;
    }

    if (tool?.tool !== 'lasso') return;

    const layerId = this.layerManager.activeLayerId;
    const layer = layerId ? this.layerManager.getLayer(layerId) : null;
    if (!layer) return;

    if (layer.editLocked) {
      this.onMessage?.(
        '編集ロック中のレイヤーでは範囲選択できません。ロックを解除してください。',
        { error: true },
      );
      return;
    }

    if (layer.kind === 'text') {
      this.onMessage?.(
        'テキストレイヤーでは範囲選択できません。描画レイヤーを選択してください。',
        { error: true },
      );
      return;
    }

    this._pointerId = event.pointerId;
    this._layerId = layer.id;
    this._offsetX = layer.offsetX;
    this._offsetY = layer.offsetY;
    const point = this._toPoint(event);
    this._points = [{ x: point.x - this._offsetX, y: point.y - this._offsetY }];

    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail for synthetic pointer events; dragging still works.
    }

    this.renderer.setSelectionPreview({ kind: 'lasso', points: this._points });
    event.preventDefault();
  }

  _handlePointerMove(event) {
    if (event.pointerId !== this._pointerId) return;

    const coalesced = typeof event.getCoalescedEvents === 'function'
      ? event.getCoalescedEvents()
      : [event];
    const samples = Array.isArray(coalesced) && coalesced.length ? coalesced : [event];
    let changed = false;

    for (const sample of samples) {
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

    if (changed) {
      this.renderer.setSelectionPreview({ kind: 'lasso', points: this._points });
    }
    event.preventDefault();
  }

  _handlePointerUp(event) {
    if (event.pointerId !== this._pointerId) return;
    event.preventDefault();
    this._finishLasso();
  }

  _handlePointerCancel(event) {
    if (event.pointerId !== this._pointerId) return;
    this.cancelSelection();
  }

  _handleWindowBlur() {
    if (this._pointerId !== null) this.cancelSelection();
  }

  _finishLasso() {
    const pointerId = this._pointerId;
    const layerId = this._layerId;
    const points = this._points;

    this._pointerId = null;
    this._layerId = null;
    this._points = [];
    this._offsetX = 0;
    this._offsetY = 0;
    this._releaseCapture(pointerId);
    this.renderer.clearSelectionPreview();

    if (!layerId) return;

    const selection = createLassoSelection(
      points,
      this.layerManager.width,
      this.layerManager.height,
    );

    if (!selection) {
      this.onMessage?.('投げ縄は3点以上で面積のある範囲を描いてください。', { error: true });
      return;
    }

    this._commitSelection(selection, layerId);
  }

  _selectByColor(threshold, seed) {
    const layerId = this.layerManager.activeLayerId;
    if (!layerId) return;

    const activeLayer = this.layerManager.getLayer(layerId);
    if (activeLayer?.editLocked) {
      this.onMessage?.(
        '編集ロック中のレイヤーでは範囲選択できません。ロックを解除してください。',
        { error: true },
      );
      return;
    }
    if (activeLayer?.kind === 'text') {
      this.onMessage?.(
        'テキストレイヤーでは範囲選択できません。描画レイヤーを選択してください。',
        { error: true },
      );
      return;
    }

    const geometry = this.canvas.getBoundingClientRect();
    if (geometry.width <= 0 || geometry.height <= 0) return;

    let image;
    try {
      image = this.renderer.getCompositeImageData();
    } catch (error) {
      console.error(error);
      this.onMessage?.(
        error?.message || '合成イメージを読み取れませんでした。',
        { error: true },
      );
      return;
    }

    const selection = createColorSelection(image, seed, threshold);
    if (!selection) {
      this.onMessage?.(
        '透明な場所は色範囲として選択できません。色の付いた場所をクリックしてください。',
        { error: true },
      );
      return;
    }

    // Composite pixels and clicks are in document coordinates; store the mask
    // in the active paint layer's local raster coordinates.
    const localSelection = translateSelection(selection, -activeLayer.offsetX, -activeLayer.offsetY);
    this._commitSelection(localSelection, layerId);
  }

  _commitSelection(selection, layerId) {
    const layer = this.layerManager.getLayer(layerId);
    if (!layer) return;

    const previous = layer.selection ?? null;
    const label = selection.kind === 'lasso'
      ? `投げ縄で範囲選択: ${layer.name}`
      : `色範囲で選択: ${layer.name} (境界線 ${selection.threshold}段階)`;

    this.history.execute({
      label,
      redo: () => {
        this.layerManager.setSelection(layerId, selection);
        this.renderer.requestComposite();
      },
      undo: () => {
        this.layerManager.setSelection(layerId, previous);
        this.renderer.requestComposite();
      },
    });

    this.onCommit?.({ selection, layerId });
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
