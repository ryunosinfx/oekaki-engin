/**
 * DOM controller for Canvas Studio.
 *
 * The UI owns palette rendering, tool settings, layer-panel rendering, history
 * button state, the new-canvas dialog, and toasts. It does not own the stroke
 * pointer logic; that lives in StrokeEngine.
 */

import {
  DEFAULT_BRUSH_SIZE,
  MAX_BRUSH_SIZE,
  MIN_BRUSH_SIZE,
  validateCanvasSize,
} from './config.js';
import { ColorPalette } from './palette.js';
import { LayerManager } from './layers.js';

const EYE_VISIBLE_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>`;

const EYE_HIDDEN_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/>
    <circle cx="12" cy="12" r="3"/>
    <path d="m3 3 18 18"/>
  </svg>`;

const TRASH_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 6h18"/>
    <path d="M8 6V4h8v2"/>
    <path d="M19 6l-1 14H6L5 6"/>
    <path d="M10 11v5"/>
    <path d="M14 11v5"/>
  </svg>`;

export class StudioUI {
  /**
   * @param {{
   *   palette: ColorPalette,
   *   layerManager: LayerManager,
   *   history: import('./history.js').HistoryManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   callbacks: {
   *     undo: () => void,
   *     redo: () => void,
   *     exportPng: () => Promise<{filename?: string}>,
   *     newCanvas: (size: {width: number, height: number}) => void
   *   }
   * }} options
   */
  constructor(options) {
    this.palette = options.palette;
    this.layerManager = options.layerManager;
    this.history = options.history;
    this.renderer = options.renderer;
    this.callbacks = options.callbacks;

    this.currentTool = 'brush';
    this.brushSize = DEFAULT_BRUSH_SIZE;

    this._pendingCanvas = null;
    this._opacityBefore = new Map();
    this._toastTimer = null;

    this.elements = {
      canvasWidth: byId('canvas-width'),
      canvasHeight: byId('canvas-height'),
      newCanvasBtn: byId('new-canvas-btn'),
      exportBtn: byId('export-btn'),
      docSizePill: byId('doc-size-pill'),
      activeLayerPill: byId('active-layer-pill'),
      undoBtn: byId('undo-btn'),
      redoBtn: byId('redo-btn'),
      historyLabel: byId('history-label'),
      paletteGrid: byId('palette-grid'),
      currentColorChip: byId('current-color-chip'),
      currentColorLabel: byId('current-color-label'),
      colorPicker: byId('color-picker'),
      addColorBtn: byId('add-color-btn'),
      toolBrush: byId('tool-brush'),
      toolEraser: byId('tool-eraser'),
      brushSizeInput: byId('brush-size'),
      brushSizeOutput: byId('brush-size-output'),
      sizePresets: byId('size-presets'),
      layerCount: byId('layer-count'),
      addLayerBtn: byId('add-layer-btn'),
      clearLayerBtn: byId('clear-layer-btn'),
      layerList: byId('layer-list'),
      toast: byId('toast'),
      dialog: byId('new-canvas-dialog'),
      dialogDescription: byId('dialog-description'),
      dialogCancel: byId('dialog-cancel'),
      dialogConfirm: byId('dialog-confirm'),
    };

    this._bindEvents();
    this.refreshAll();
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  /** Style object consumed by StrokeEngine for each new stroke. */
  getStyle() {
    return {
      color: this.palette.selectedColor,
      width: this.brushSize,
      tool: this.currentTool,
    };
  }

  refreshAll() {
    this.refreshDocumentMeta();
    this.refreshPalette();
    this.refreshTools();
    this.refreshLayers();
    this.refreshHistory();
  }

  refreshHistory() {
    const canUndo = this.history.canUndo();
    const canRedo = this.history.canRedo();

    this.elements.undoBtn.disabled = !canUndo;
    this.elements.redoBtn.disabled = !canRedo;

    this.elements.undoBtn.title = canUndo
      ? `元に戻す: ${this.history.undoLabel}`
      : '元に戻す (履歴なし)';
    this.elements.redoBtn.title = canRedo
      ? `やり直す: ${this.history.redoLabel}`
      : 'やり直す (履歴なし)';

    if (canUndo) {
      this.elements.historyLabel.textContent = `最後: ${this.history.undoLabel}`;
    } else if (canRedo) {
      this.elements.historyLabel.textContent = `やり直し可: ${this.history.redoLabel}`;
    } else {
      this.elements.historyLabel.textContent = '履歴なし';
    }
  }

  refreshDocumentMeta() {
    const { width, height } = this.layerManager;
    this.elements.docSizePill.textContent = `${width} × ${height} px`;
    this.elements.canvasWidth.value = String(width);
    this.elements.canvasHeight.value = String(height);

    const activeLayer = this.layerManager.getActiveLayer();
    this.elements.activeLayerPill.textContent = activeLayer?.name ?? '—';
    this.elements.layerCount.textContent = String(this.layerManager.layers.length);
  }

  refreshPalette() {
    const grid = this.elements.paletteGrid;
    const selected = this.palette.selectedColor;
    grid.replaceChildren();

    for (const color of this.palette.colors) {
      const wrap = document.createElement('div');
      wrap.className = 'swatch-wrap';

      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'color-swatch';
      swatch.style.setProperty('--swatch-color', color.value);
      swatch.dataset.color = color.value;
      swatch.title = color.name;
      swatch.setAttribute('aria-label', color.name);
      const isSelected = selected === color.value;
      swatch.classList.toggle('selected', isSelected);
      swatch.setAttribute('aria-pressed', String(isSelected));

      swatch.addEventListener('click', () => {
        this.palette.selectColor(color.value);
        this.refreshPalette();
      });

      wrap.append(swatch);

      if (color.removable) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'swatch-remove';
        remove.textContent = '×';
        remove.title = 'パレットから削除';
        remove.setAttribute('aria-label', `${color.name} をパレットから削除`);

        remove.addEventListener('click', (event) => {
          event.stopPropagation();
          if (this.palette.removeColor(color.value)) {
            this.refreshPalette();
            this.showToast(`${color.name} をパレットから削除しました`);
          }
        });

        wrap.append(remove);
      }

      grid.append(wrap);
    }

    this.elements.currentColorChip.style.background = selected;
    this.elements.currentColorLabel.textContent = selected.toUpperCase();
    this.elements.colorPicker.value = selected;

    const alreadyInPalette = this.palette.hasColor(selected);
    this.elements.addColorBtn.disabled = alreadyInPalette;
    this.elements.addColorBtn.textContent = alreadyInPalette
      ? '追加済み'
      : 'パレットへ追加';
  }

  refreshTools() {
    this.elements.toolBrush.setAttribute(
      'aria-pressed',
      String(this.currentTool === 'brush'),
    );
    this.elements.toolEraser.setAttribute(
      'aria-pressed',
      String(this.currentTool === 'eraser'),
    );

    this.elements.brushSizeInput.value = String(this.brushSize);
    this.elements.brushSizeOutput.textContent = `${this.brushSize} px`;

    for (const chip of this.elements.sizePresets.querySelectorAll('.chip-btn')) {
      chip.setAttribute(
        'aria-pressed',
        String(Number(chip.dataset.size) === this.brushSize),
      );
    }
  }

  refreshLayers() {
    const list = this.elements.layerList;
    list.replaceChildren();

    // Show the topmost layer first, which matches the visual stacking order.
    const layers = [...this.layerManager.layers].reverse();
    const activeId = this.layerManager.activeLayerId;
    const onlyOneLayer = layers.length === 1;

    for (const layer of layers) {
      const row = document.createElement('div');
      row.className = 'layer-row';
      row.dataset.layerId = layer.id;
      if (layer.id === activeId) row.classList.add('active');

      // Visibility toggle
      const visibilityBtn = document.createElement('button');
      visibilityBtn.type = 'button';
      visibilityBtn.className = 'visibility-btn';
      visibilityBtn.dataset.layerAction = 'visibility';
      visibilityBtn.dataset.layerId = layer.id;
      visibilityBtn.title = layer.visible ? '非表示にする' : '表示する';
      visibilityBtn.setAttribute(
        'aria-label',
        layer.visible ? `${layer.name} を非表示にする` : `${layer.name} を表示する`,
      );
      visibilityBtn.innerHTML = layer.visible ? EYE_VISIBLE_SVG : EYE_HIDDEN_SVG;
      row.append(visibilityBtn);

      // Thumbnail
      const thumbnail = document.createElement('canvas');
      thumbnail.className = 'layer-thumb';
      thumbnail.width = 46;
      thumbnail.height = 46;
      thumbnail.title = `${layer.name} のプレビュー`;
      thumbnail.setAttribute('aria-hidden', 'true');
      LayerManager.drawThumbnail(layer, thumbnail);
      row.append(thumbnail);

      // Name + opacity
      const info = document.createElement('div');
      info.className = 'layer-info';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'layer-name';
      nameInput.value = layer.name;
      nameInput.maxLength = 40;
      nameInput.dataset.layerId = layer.id;
      nameInput.setAttribute('aria-label', 'レイヤー名');
      nameInput.title = 'クリックして名前を編集';
      info.append(nameInput);

      const opacityRow = document.createElement('div');
      opacityRow.className = 'layer-opacity-row';

      const opacitySlider = document.createElement('input');
      opacitySlider.type = 'range';
      opacitySlider.className = 'range layer-opacity';
      opacitySlider.min = 0;
      opacitySlider.max = 100;
      opacitySlider.step = 1;
      opacitySlider.value = String(Math.round(layer.opacity * 100));
      opacitySlider.dataset.layerId = layer.id;
      opacitySlider.setAttribute('aria-label', `${layer.name} の不透明度`);

      const opacityValue = document.createElement('span');
      opacityValue.className = 'opacity-value';
      opacityValue.textContent = `${Math.round(layer.opacity * 100)}%`;

      opacityRow.append(opacitySlider, opacityValue);
      info.append(opacityRow);
      row.append(info);

      // Delete
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'delete-btn';
      deleteBtn.dataset.layerAction = 'delete';
      deleteBtn.dataset.layerId = layer.id;
      deleteBtn.disabled = onlyOneLayer;
      deleteBtn.title = onlyOneLayer
        ? '最後のレイヤーは削除できません'
        : 'レイヤーを削除';
      deleteBtn.setAttribute(
        'aria-label',
        onlyOneLayer ? '最後のレイヤーは削除できません' : `${layer.name} を削除`,
      );
      deleteBtn.innerHTML = TRASH_SVG;
      row.append(deleteBtn);

      list.append(row);
    }

    this.elements.layerCount.textContent = String(layers.length);
    const activeLayer = this.layerManager.getActiveLayer();
    this.elements.activeLayerPill.textContent = activeLayer?.name ?? '—';
  }

  showToast(message, { error = false } = {}) {
    const toast = this.elements.toast;
    toast.textContent = message;
    toast.classList.toggle('error', Boolean(error));
    toast.classList.add('show');

    if (this._toastTimer !== null) clearTimeout(this._toastTimer);
    this._toastTimer = window.setTimeout(() => {
      this._toastTimer = null;
      toast.classList.remove('show');
    }, 2600);
  }

  /* ------------------------------------------------------------------ */
  /* Event wiring                                                        */
  /* ------------------------------------------------------------------ */

  _bindEvents() {
    const e = this.elements;

    // Header: canvas size and export
    e.newCanvasBtn.addEventListener('click', () => this.requestNewCanvas());

    for (const input of [e.canvasWidth, e.canvasHeight]) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          this.requestNewCanvas();
        }
      });
    }

    e.exportBtn.addEventListener('click', async () => {
      e.exportBtn.disabled = true;
      e.exportBtn.setAttribute('aria-busy', 'true');

      try {
        const result = await this.callbacks.exportPng();
        this.showToast(
          result?.filename
            ? `${result.filename} を保存しました`
            : 'PNGを保存しました',
        );
      } catch (error) {
        console.error(error);
        this.showToast(
          error?.message || 'PNGの保存に失敗しました。',
          { error: true },
        );
      } finally {
        e.exportBtn.disabled = false;
        e.exportBtn.removeAttribute('aria-busy');
      }
    });

    // Undo / redo buttons are routed through the app so drawing can be guarded.
    e.undoBtn.addEventListener('click', () => this.callbacks.undo());
    e.redoBtn.addEventListener('click', () => this.callbacks.redo());

    // Palette
    e.colorPicker.addEventListener('input', () => {
      this.palette.selectColor(e.colorPicker.value);
      this.refreshPalette();
    });

    e.addColorBtn.addEventListener('click', () => {
      const added = this.palette.addColor(this.palette.selectedColor);
      if (!added) return;

      this.refreshPalette();
      this.showToast(`${added.name} をパレットへ追加しました`);
    });

    // Tools
    e.toolBrush.addEventListener('click', () => {
      this.currentTool = 'brush';
      this.refreshTools();
    });

    e.toolEraser.addEventListener('click', () => {
      this.currentTool = 'eraser';
      this.refreshTools();
    });

    e.brushSizeInput.addEventListener('input', () => {
      const numeric = Number(e.brushSizeInput.value);
      this.brushSize = clampBrushSize(numeric);
      this.refreshTools();
    });

    for (const chip of e.sizePresets.querySelectorAll('.chip-btn')) {
      chip.addEventListener('click', () => {
        const numeric = Number(chip.dataset.size);
        if (!Number.isFinite(numeric)) return;
        this.brushSize = clampBrushSize(numeric);
        this.refreshTools();
      });
    }

    // Layers
    e.addLayerBtn.addEventListener('click', () => this._addLayer());
    e.clearLayerBtn.addEventListener('click', () => this._clearActiveLayer());

    e.layerList.addEventListener('click', (event) => this._handleLayerClick(event));
    e.layerList.addEventListener('focusin', (event) => this._handleLayerFocus(event));
    e.layerList.addEventListener('pointerdown', (event) => this._handleLayerPointerDown(event));
    e.layerList.addEventListener('input', (event) => this._handleLayerInput(event));
    e.layerList.addEventListener('change', (event) => this._handleLayerChange(event));

    // New-canvas dialog
    e.dialogCancel.addEventListener('click', () => this.elements.dialog.close());
    e.dialogConfirm.addEventListener('click', () => this._confirmNewCanvas());
    e.dialog.addEventListener('close', () => {
      this._pendingCanvas = null;
    });
    e.dialog.addEventListener('click', (event) => {
      if (event.target === e.dialog) e.dialog.close();
    });
  }

  /* ------------------------------------------------------------------ */
  /* New canvas                                                          */
  /* ------------------------------------------------------------------ */

  requestNewCanvas() {
    const validated = validateCanvasSize(
      this.elements.canvasWidth.value,
      this.elements.canvasHeight.value,
    );

    if (!validated.valid) {
      this.showToast(validated.error, { error: true });
      return;
    }

    this._pendingCanvas = {
      width: validated.width,
      height: validated.height,
    };

    this.elements.dialogDescription.textContent =
      `${validated.width} × ${validated.height} px の新しいキャンバスを作成します。` +
      '現在の絵と履歴はリセットされます。';

    if (typeof this.elements.dialog.showModal === 'function') {
      this.elements.dialog.showModal();
    } else if (window.confirm(
      `${validated.width} × ${validated.height} px の新しいキャンバスを作成します。現在の絵と履歴はリセットされます。`,
    )) {
      this._confirmNewCanvas();
    }
  }

  _confirmNewCanvas() {
    const pending = this._pendingCanvas;
    this._pendingCanvas = null;
    if (this.elements.dialog.open) this.elements.dialog.close();

    if (!pending) return;

    try {
      this.callbacks.newCanvas(pending);
      this.refreshAll();
      this.showToast(`${pending.width} × ${pending.height} px のキャンバスを作成しました`);
    } catch (error) {
      console.error(error);
      this.showToast(
        error?.message || '新しいキャンバスの作成に失敗しました。',
        { error: true },
      );
    }
  }

  /* ------------------------------------------------------------------ */
  /* Layer operations                                                    */
  /* ------------------------------------------------------------------ */

  _applyCommand(command) {
    this.history.execute(command);
    this.renderer.requestComposite();
    this.refreshHistory();
    this.refreshLayers();
  }

  _selectLayer(id) {
    if (!this.layerManager.selectLayer(id)) return;

    const activeId = this.layerManager.activeLayerId;
    for (const row of this.elements.layerList.children) {
      if (row.classList.contains('layer-row')) {
        row.classList.toggle('active', row.dataset.layerId === activeId);
      }
    }

    const active = this.layerManager.getActiveLayer();
    this.elements.activeLayerPill.textContent = active?.name ?? '—';
    this.renderer.requestComposite();
  }

  _handleLayerClick(event) {
    const action = event.target.closest('[data-layer-action]');
    if (action) {
      const id = action.dataset.layerId;
      const actionName = action.dataset.layerAction;
      const layer = this.layerManager.getLayer(id);
      if (!layer) return;

      if (actionName === 'visibility') {
        if (action.disabled) return;

        const nextVisible = !layer.visible;
        this._applyCommand({
          label: nextVisible ? `表示: ${layer.name}` : `非表示: ${layer.name}`,
          redo: () => this.layerManager.setVisibility(id, nextVisible),
          undo: () => this.layerManager.setVisibility(id, !nextVisible),
        });
        return;
      }

      if (actionName === 'delete') {
        if (action.disabled) return;
        this._deleteLayer(id);
        return;
      }

      return;
    }

    if (event.target.closest('input, button')) return;

    const row = event.target.closest('.layer-row');
    if (row) this._selectLayer(row.dataset.layerId);
  }

  _handleLayerFocus(event) {
    if (!event.target.matches('input')) return;

    const row = event.target.closest('.layer-row');
    if (!row) return;

    const id = row.dataset.layerId;
    this._selectLayer(id);

    if (event.target.matches('.layer-opacity')) {
      const layer = this.layerManager.getLayer(id);
      if (layer) this._opacityBefore.set(id, layer.opacity);
    }
  }

  _handleLayerPointerDown(event) {
    const slider = event.target.closest('.layer-opacity');
    if (!slider) return;

    const id = slider.dataset.layerId;
    const layer = this.layerManager.getLayer(id);
    if (layer) this._opacityBefore.set(id, layer.opacity);
  }

  _handleLayerInput(event) {
    const slider = event.target.closest('.layer-opacity');
    if (!slider) return;

    const id = slider.dataset.layerId;
    const layer = this.layerManager.getLayer(id);
    if (!layer) return;

    const opacity = clampOpacityPercent(Number(slider.value));
    this.layerManager.setOpacity(id, opacity);

    const valueLabel = slider.closest('.layer-row')?.querySelector('.opacity-value');
    if (valueLabel) valueLabel.textContent = `${Math.round(opacity * 100)}%`;

    this.renderer.requestComposite();
  }

  _handleLayerChange(event) {
    const nameInput = event.target.closest('.layer-name');
    if (nameInput) {
      this._commitLayerName(nameInput);
      return;
    }

    const slider = event.target.closest('.layer-opacity');
    if (!slider) return;

    const id = slider.dataset.layerId;
    const layer = this.layerManager.getLayer(id);
    if (!layer) return;

    const before = this._opacityBefore.get(id) ?? layer.opacity;
    const newOpacity = layer.opacity;
    this._opacityBefore.delete(id);

    if (Math.abs(before - newOpacity) < 1e-6) return;

    this._applyCommand({
      label: `不透明度を変更: ${layer.name}`,
      redo: () => this.layerManager.setOpacity(id, newOpacity),
      undo: () => this.layerManager.setOpacity(id, before),
    });
  }

  _commitLayerName(nameInput) {
    const id = nameInput.dataset.layerId;
    const layer = this.layerManager.getLayer(id);
    if (!layer) return;

    const original = layer.name;
    const next = nameInput.value.trim();

    if (!next) {
      nameInput.value = original;
      return;
    }

    if (next === original) {
      nameInput.value = original;
      return;
    }

    this._applyCommand({
      label: `名前を変更: ${original} → ${next}`,
      redo: () => this.layerManager.setName(id, next),
      undo: () => this.layerManager.setName(id, original),
    });
  }

  _addLayer() {
    const activeBefore = this.layerManager.activeLayerId;
    const activeIndex = this.layerManager.getActiveIndex();
    const insertIndex = activeIndex >= 0
      ? activeIndex + 1
      : this.layerManager.layers.length;

    // Create once so redo() reinserts the same layer object and name.
    const layer = this.layerManager.createLayer();

    this._applyCommand({
      label: `レイヤーを追加: ${layer.name}`,
      redo: () => {
        this.layerManager.insertLayer(layer, insertIndex);
        this.layerManager.selectLayer(layer.id);
      },
      undo: () => {
        this.layerManager.removeLayer(layer.id);
        if (activeBefore && this.layerManager.getLayer(activeBefore)) {
          this.layerManager.selectLayer(activeBefore);
        }
      },
    });
  }

  _deleteLayer(id) {
    const layer = this.layerManager.getLayer(id);
    if (!layer || this.layerManager.layers.length <= 1) return;

    const index = this.layerManager.getLayerIndex(id);
    const activeBefore = this.layerManager.activeLayerId;

    this._applyCommand({
      label: `レイヤーを削除: ${layer.name}`,
      redo: () => this.layerManager.removeLayer(id),
      undo: () => {
        this.layerManager.insertLayer(layer, index);
        if (activeBefore && this.layerManager.getLayer(activeBefore)) {
          this.layerManager.selectLayer(activeBefore);
        }
      },
    });
  }

  _clearActiveLayer() {
    const layer = this.layerManager.getActiveLayer();
    if (!layer) return;

    const snapshot = layer.ctx.getImageData(
      0,
      0,
      this.layerManager.width,
      this.layerManager.height,
    );

    this._applyCommand({
      label: `レイヤーを消去: ${layer.name}`,
      redo: () => this.layerManager.clearLayer(layer.id),
      undo: () => layer.ctx.putImageData(snapshot, 0, 0),
    });
  }
}

function byId(id) {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Required UI element #${id} is missing.`);
  }
  return element;
}

function clampBrushSize(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_BRUSH_SIZE;
  return Math.max(
    MIN_BRUSH_SIZE,
    Math.min(MAX_BRUSH_SIZE, Math.round(numeric)),
  );
}

function clampOpacityPercent(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return Math.max(0, Math.min(1, numeric / 100));
}
