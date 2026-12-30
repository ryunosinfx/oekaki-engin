/**
 * Layer-unit movement mode.
 *
 * Pointer dragging and arrow keys translate the active layer as a unit. Paint
 * layers move by their document-space offset without rewriting local raster
 * pixels; text layers translate the SVG position and any paint raster together.
 * Each completed drag or arrow step records one undoable history command.
 */

export class LayerMoveEngine {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   layerManager: import('./layers.js').LayerManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   history: import('./history.js').HistoryManager,
   *   getTool: () => {tool: 'brush' | 'eraser' | 'lasso' | 'color-select' | 'layer-move', colorBoundary: number},
   *   mapPointer?: (event: PointerEvent) => {x: number, y: number},
   *   onMove?: (info: {layerId: string, offsetX: number, offsetY: number, x: number | null, y: number | null}) => void,
   *   onCommit?: (info: {layerId: string, label: string}) => void,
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
    this._startState = null;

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

  /** True while a layer drag is in progress. */
  isMoving() {
    return this._pointerId !== null;
  }

  /** Cancel an in-progress drag without adding a history command. */
  cancelMove() {
    if (this._pointerId === null) return;

    const layerId = this._layerId;
    const before = this._startState;
    const moveCallback = this.onMove;
    const pointerId = this._pointerId;

    this._pointerId = null;
    this._layerId = null;
    this._startPoint = null;
    this._startState = null;

    if (layerId && before && this.layerManager.getLayer(layerId)) {
      this._applyState(layerId, before);
      moveCallback?.({
        layerId,
        offsetX: before.offsetX,
        offsetY: before.offsetY,
        x: before.text?.x ?? null,
        y: before.text?.y ?? null,
      });
    }

    this._releaseCapture(pointerId);
  }

  destroy() {
    this.cancelMove();
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerCancel);
    window.removeEventListener('blur', this._onWindowBlur);
  }

  /**
   * Move the active layer by a document-space integer delta. Used by arrow-key
   * shortcuts while the layer-move mode is active.
   * @param {number} deltaX
   * @param {number} deltaY
   * @returns {boolean} true when the layer changed
   */
  moveActiveLayerBy(deltaX, deltaY) {
    if (this._pointerId !== null) return false;
    if (this.getTool()?.tool !== 'layer-move') return false;

    const layer = this.layerManager.getActiveLayer();
    if (!layer) return false;

    if (layer.editLocked) {
      this.onMessage?.(
        '編集ロック中のレイヤーでは移動できません。ロックを解除してください。',
        { error: true },
      );
      return false;
    }

    const before = this._captureState(layer);
    const movement = this._translateFrom(layer, before, deltaX, deltaY);
    if (!movement.moved) return false;

    const after = this._captureState(layer);
    const label = `レイヤーを移動: ${layer.name}`;

    this.history.execute({
      label,
      redo: () => this._applyState(layer.id, after),
      undo: () => this._applyState(layer.id, before),
    });

    this.onCommit?.({ layerId: layer.id, label });
    return true;
  }

  _handlePointerDown(event) {
    if (this._pointerId !== null) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.isPrimary === false) return;
    if (this.getTool()?.tool !== 'layer-move') return;

    const layer = this.layerManager.getActiveLayer();
    if (!layer) return;

    if (layer.editLocked) {
      this.onMessage?.(
        '編集ロック中のレイヤーでは移動できません。ロックを解除してください。',
        { error: true },
      );
      return;
    }

    this._pointerId = event.pointerId;
    this._layerId = layer.id;
    this._startPoint = this._toPoint(event);
    this._startState = this._captureState(layer);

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
    if (!layer || !this._startState || !this._startPoint) return;

    const point = this._toPoint(event);
    const desiredX = Math.round(point.x - this._startPoint.x);
    const desiredY = Math.round(point.y - this._startPoint.y);
    const movement = this._translateFrom(
      layer,
      this._startState,
      desiredX,
      desiredY,
    );

    if (movement.moved) {
      this.renderer.requestComposite();
      this.onMove?.({
        layerId: layer.id,
        offsetX: layer.offsetX,
        offsetY: layer.offsetY,
        x: layer.kind === 'text' ? layer.text?.x ?? null : null,
        y: layer.kind === 'text' ? layer.text?.y ?? null : null,
      });
    }

    event.preventDefault();
  }

  _handlePointerUp(event) {
    if (event.pointerId !== this._pointerId) return;
    event.preventDefault();

    const pointerId = this._pointerId;
    const layerId = this._layerId;
    const before = this._startState;

    this._pointerId = null;
    this._layerId = null;
    this._startPoint = null;
    this._startState = null;
    this._releaseCapture(pointerId);

    if (!layerId || !before) return;
    const layer = this.layerManager.getLayer(layerId);
    if (!layer) return;

    const after = this._captureState(layer);
    if (this._statesEqual(before, after)) return;

    const label = `レイヤーを移動: ${layer.name}`;
    this.history.execute({
      label,
      redo: () => this._applyState(layerId, after),
      undo: () => this._applyState(layerId, before),
    });

    this.onCommit?.({ layerId, label });
  }

  _handlePointerCancel(event) {
    if (event.pointerId !== this._pointerId) return;
    this.cancelMove();
  }

  _handleWindowBlur() {
    if (this._pointerId !== null) this.cancelMove();
  }

  _captureState(layer) {
    return {
      offsetX: layer.offsetX,
      offsetY: layer.offsetY,
      text: layer.kind === 'text' ? layer.getTextSnapshot() : null,
    };
  }

  _applyState(layerId, state) {
    const layer = this.layerManager.getLayer(layerId);
    if (!layer) return;

    this.layerManager.setOffset(layerId, state.offsetX, state.offsetY);
    if (layer.kind === 'text' && state.text) {
      this.layerManager.setText(layerId, state.text);
    }

    this.renderer.requestComposite();
  }

  _statesEqual(left, right) {
    if (left.offsetX !== right.offsetX || left.offsetY !== right.offsetY) return false;
    if (!left.text || !right.text) return true;
    return JSON.stringify(left.text) === JSON.stringify(right.text);
  }

  /**
   * Translate a layer relative to a captured base state, clamping so at least
   * one content pixel remains inside the document and text stays in canvas
   * coordinates.
   */
  _translateFrom(layer, baseState, desiredDx, desiredDy) {
    const limitX = Math.max(0, layer.width - 1);
    const limitY = Math.max(0, layer.height - 1);

    let minDx = -limitX - baseState.offsetX;
    let maxDx = limitX - baseState.offsetX;
    let minDy = -limitY - baseState.offsetY;
    let maxDy = limitY - baseState.offsetY;

    if (layer.kind === 'text' && baseState.text) {
      minDx = Math.max(minDx, -baseState.text.x);
      maxDx = Math.min(maxDx, layer.width - baseState.text.x);
      minDy = Math.max(minDy, -baseState.text.y);
      maxDy = Math.min(maxDy, layer.height - baseState.text.y);
    }

    const dx = clampDelta(desiredDx, minDx, maxDx);
    const dy = clampDelta(desiredDy, minDy, maxDy);
    const moved = dx !== 0 || dy !== 0;

    if (moved) {
      const nextOffsetX = baseState.offsetX + dx;
      const nextOffsetY = baseState.offsetY + dy;
      this.layerManager.setOffset(layer.id, nextOffsetX, nextOffsetY);

      if (layer.kind === 'text' && baseState.text) {
        this.layerManager.setTextPosition(
          layer.id,
          Math.round(baseState.text.x + dx),
          Math.round(baseState.text.y + dy),
        );
      }
    }

    return { moved, dx, dy };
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

function clampDelta(value, minimum, maximum) {
  const numeric = Math.round(Number(value) || 0);
  if (maximum < minimum) return 0;
  return Math.max(minimum, Math.min(maximum, numeric));
}
