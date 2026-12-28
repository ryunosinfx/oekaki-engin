/**
 * DOM controller for Canvas Studio.
 *
 * The UI owns palette rendering, tool settings, layer-panel rendering, history
 * button state, the new-canvas dialog, and toasts. It does not own the stroke
 * pointer logic; that lives in StrokeEngine.
 */

import {
  DEFAULT_BRUSH_SIZE,
  DEFAULT_COLOR_BOUNDARY,
  LAYER_BLEND_MODES,
  MAX_BRUSH_SIZE,
  MIN_BRUSH_SIZE,
  normalizeHexColor,
  validateCanvasSize,
} from './config.js';
import { ColorPalette } from './palette.js';
import { LayerManager } from './layers.js';
import {
  clampColorBoundary,
  selectionSummary,
} from './selection.js';
import {
  clampSelectionRotation,
  captureSelectionRotationPatch,
  rotateSelectionContent,
} from './selection-rotate.js';
import {
  clampEditingRotation,
} from './view-rotation.js';
import {
  DEFAULT_TEXT_STYLE,
  MAX_TEXT_CONTENT_LENGTH,
  normalizeTextStyle,
  MIN_TEXT_FONT_SIZE,
  MAX_TEXT_FONT_SIZE,
  MIN_TEXT_STROKE_WIDTH,
  MAX_TEXT_STROKE_WIDTH,
  MIN_TEXT_LETTER_SPACING,
  MAX_TEXT_LETTER_SPACING,
  MIN_TEXT_LINE_HEIGHT,
  MAX_TEXT_LINE_HEIGHT,
} from './svg-text.js';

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
   *   root?: Document | ShadowRoot,
   *   palette: ColorPalette,
   *   layerManager: LayerManager,
   *   history: import('./history.js').HistoryManager,
   *   renderer: import('./renderer.js').CanvasRenderer,
   *   callbacks: {
   *     undo: () => void,
   *     redo: () => void,
   *     exportPng: () => Promise<{filename?: string}>,
   *     exportPsd: () => Promise<{filename?: string}>,
   *     newCanvas: (size: {width: number, height: number}) => void
   *   }
   * }} options
   */
  constructor(options) {
    this.root = options.root ?? document;
    this.palette = options.palette;
    this.layerManager = options.layerManager;
    this.history = options.history;
    this.renderer = options.renderer;
    this.callbacks = options.callbacks;

    this.currentTool = 'brush';
    this.brushSize = DEFAULT_BRUSH_SIZE;
    this.colorBoundary = DEFAULT_COLOR_BOUNDARY;
    this.selectionRotationAngle = 90;
    this.editingRotation = 0;

    this._pendingCanvas = null;
    this._opacityBefore = new Map();
    this._fixedColorBefore = new Map();
    this._textBefore = null;
    this._toastTimer = null;

    this.elements = {
      canvasWidth: byId(this.root, 'canvas-width'),
      canvasHeight: byId(this.root, 'canvas-height'),
      newCanvasBtn: byId(this.root, 'new-canvas-btn'),
      exportBtn: byId(this.root, 'export-btn'),
      exportPsdBtn: byId(this.root, 'export-psd-btn'),
      docSizePill: byId(this.root, 'doc-size-pill'),
      activeLayerPill: byId(this.root, 'active-layer-pill'),
      undoBtn: byId(this.root, 'undo-btn'),
      redoBtn: byId(this.root, 'redo-btn'),
      historyLabel: byId(this.root, 'history-label'),
      paletteGrid: byId(this.root, 'palette-grid'),
      currentColorChip: byId(this.root, 'current-color-chip'),
      currentColorLabel: byId(this.root, 'current-color-label'),
      colorPicker: byId(this.root, 'color-picker'),
      addColorBtn: byId(this.root, 'add-color-btn'),
      strokeRule: byId(this.root, 'stroke-rule'),
      toolBrush: byId(this.root, 'tool-brush'),
      toolEraser: byId(this.root, 'tool-eraser'),
      toolLasso: byId(this.root, 'tool-lasso'),
      toolColorSelect: byId(this.root, 'tool-color-select'),
      brushSizeInput: byId(this.root, 'brush-size'),
      brushSizeOutput: byId(this.root, 'brush-size-output'),
      sizePresets: byId(this.root, 'size-presets'),
      colorBoundaryRow: byId(this.root, 'color-boundary-row'),
      colorBoundaryInput: byId(this.root, 'color-boundary'),
      colorBoundaryOutput: byId(this.root, 'color-boundary-output'),
      selectionStatus: byId(this.root, 'selection-status'),
      clearSelectionBtn: byId(this.root, 'clear-selection-btn'),
      selectionRotationInput: byId(this.root, 'selection-rotation'),
      selectionRotationOutput: byId(this.root, 'selection-rotation-output'),
      rotateSelectionBtn: byId(this.root, 'rotate-selection-btn'),
      editingRotationInput: byId(this.root, 'editing-rotation'),
      editingRotationOutput: byId(this.root, 'editing-rotation-output'),
      resetEditingRotationBtn: byId(this.root, 'reset-editing-rotation-btn'),
      layerCount: byId(this.root, 'layer-count'),
      addLayerBtn: byId(this.root, 'add-layer-btn'),
      addTextLayerBtn: byId(this.root, 'add-text-layer-btn'),
      clearLayerBtn: byId(this.root, 'clear-layer-btn'),
      layerList: byId(this.root, 'layer-list'),
      textControls: byId(this.root, 'text-controls'),
      textActiveName: byId(this.root, 'text-active-name'),
      textContent: byId(this.root, 'text-content'),
      textX: byId(this.root, 'text-x'),
      textY: byId(this.root, 'text-y'),
      textFontFamily: byId(this.root, 'text-font-family'),
      textFontSize: byId(this.root, 'text-font-size'),
      textFontWeight: byId(this.root, 'text-font-weight'),
      textFontStyle: byId(this.root, 'text-font-style'),
      textFill: byId(this.root, 'text-fill'),
      textStrokeEnabled: byId(this.root, 'text-stroke-enabled'),
      textStroke: byId(this.root, 'text-stroke'),
      textStrokeWidth: byId(this.root, 'text-stroke-width'),
      textStrokeLineJoin: byId(this.root, 'text-stroke-linejoin'),
      textStrokeLineCap: byId(this.root, 'text-stroke-linecap'),
      textLetterSpacing: byId(this.root, 'text-letter-spacing'),
      textLineHeight: byId(this.root, 'text-line-height'),
      textDecoration: byId(this.root, 'text-decoration'),
      textAnchor: byId(this.root, 'text-anchor'),
      textBaseline: byId(this.root, 'text-baseline'),
      textOpacity: byId(this.root, 'text-opacity'),
      textOpacityOutput: byId(this.root, 'text-opacity-output'),
      tabBar: byId(this.root, 'tab-bar'),
      tabList: byId(this.root, 'tab-list'),
      tabAddBtn: byId(this.root, 'tab-add-btn'),
      tabMemory: byId(this.root, 'tab-memory'),
      toast: byId(this.root, 'toast'),
      dialog: byId(this.root, 'new-canvas-dialog'),
      dialogDescription: byId(this.root, 'dialog-description'),
      dialogCancel: byId(this.root, 'dialog-cancel'),
      dialogConfirm: byId(this.root, 'dialog-confirm'),
    };

    this._bindEvents();
    this.refreshAll();
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  /** Style object consumed by StrokeEngine for each new stroke. */
  getStyle() {
    const activeLayer = this.layerManager.getActiveLayer();
    const color = activeLayer?.strokeColorLocked
      ? activeLayer.fixedColor
      : this.palette.selectedColor;

    return {
      color,
      width: this.brushSize,
      tool: this.currentTool,
    };
  }

  /** Tool configuration consumed by SelectionEngine on pointer down. */
  getTool() {
    return {
      tool: this.currentTool,
      colorBoundary: this.colorBoundary,
    };
  }

  /** Activate a drawing or selection tool. */
  setTool(tool) {
    if (tool !== 'brush' && tool !== 'eraser' && tool !== 'lasso' && tool !== 'color-select') {
      return;
    }
    this.currentTool = tool;
    this.refreshTools();
  }

  /** Programmatically set the brush diameter in pixels. */
  setBrushSize(value) {
    this.brushSize = clampBrushSize(value);
    this.refreshTools();
  }

  /** Programmatically set the color-selection boundary threshold. */
  setColorBoundary(value) {
    this.colorBoundary = clampColorBoundary(value);
    this.refreshTools();
  }

  /** Apply a temporary editing-view rotation angle (non-destructive). */
  setEditingRotation(value) {
    this.editingRotation = clampEditingRotation(value);
    this.callbacks.setEditingRotation?.(this.editingRotation);
    this.refreshRotationControls();
  }

  /** Return the editing view to the native orientation. */
  resetEditingRotation() {
    this.setEditingRotation(0);
  }

  /**
   * Rotate only the pixels inside the active selection by an angle in
   * [-180, 180]. The selection boundary stays fixed and the operation is
   * recorded as one UNDO/REDO command.
   * @param {number} rawAngle
   * @returns {boolean}
   */
  rotateSelection(rawAngle) {
    const angle = clampSelectionRotation(rawAngle);
    this.selectionRotationAngle = angle;
    this.refreshRotationControls();

    const layer = this.layerManager.getActiveLayer();
    const selection = layer?.selection ?? null;
    if (!layer || !selection) {
      this.showToast('選択範囲を作成してから画像を回転してください。', { error: true });
      return false;
    }
    if (angle === 0) {
      this.showToast('回転角度は0以外を指定してください。', { error: true });
      return false;
    }

    const captured = captureSelectionRotationPatch(layer, selection);
    if (!captured) {
      this.showToast('選択範囲の画素を取得できませんでした。', { error: true });
      return false;
    }

    this._applyCommand({
      label: `選択範囲の画像を回転: ${layer.name} (${angle}°)`,
      redo: () => rotateSelectionContent(layer, selection, angle, captured.bounds),
      undo: () => {
        layer.ctx.putImageData(captured.imageData, captured.x, captured.y);
      },
    });

    this.showToast(`選択範囲の画像を ${angle}° 回転しました`);
    return true;
  }

  /** Release timers owned by the UI; DOM nodes remain owned by the mount root. */
  destroy() {
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
  }

  refreshAll() {
    this.refreshDocumentMeta();
    this.refreshTabs();
    this.refreshPalette();
    this.refreshTools();
    this.refreshLayers();
    this.refreshHistory();
  }

  /** Clear per-document transient snapshots when active tab/layer IDs change. */
  resetTransientState() {
    this._opacityBefore.clear();
    this._fixedColorBefore.clear();
    this._textBefore = null;
    this._pendingCanvas = null;
  }

  /**
   * Render the standalone tab strip. The bar stays hidden for library embeddings,
   * where tabs are intentionally ignored.
   */
  refreshTabs() {
    const info = this.callbacks.getTabsInfo?.();
    const e = this.elements;

    if (!info?.enabled || info.tabs.length === 0) {
      e.tabBar.hidden = true;
      e.tabList.replaceChildren();
      e.tabMemory.textContent = '';
      e.tabAddBtn.disabled = true;
      return;
    }

    e.tabBar.hidden = false;
    e.tabList.replaceChildren();

    const fragment = document.createDocumentFragment();
    const closeDisabled = info.tabs.length <= 1;

    for (const tab of info.tabs) {
      const item = document.createElement('div');
      item.className = 'tab-item';
      item.dataset.tabId = tab.id;
      item.classList.toggle('active', tab.active);

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'tab-select';
      select.setAttribute('role', 'tab');
      select.setAttribute('aria-selected', tab.active ? 'true' : 'false');
      select.textContent = tab.title;
      select.title = tab.title;

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'tab-close';
      close.dataset.tabClose = tab.id;
      close.setAttribute('aria-label', `${tab.title} を閉じる`);
      close.title = 'タブを閉じる';
      close.textContent = '×';
      close.disabled = closeDisabled;

      item.append(select, close);
      fragment.append(item);
    }

    e.tabList.append(fragment);

    const mb = info.estimatedBytes / (1024 * 1024);
    e.tabMemory.textContent =
      `${info.tabs.length}/${info.maxTabs} タブ・画像キャッシュ目安 ${mb.toFixed(1)} MB`;
    e.tabMemory.classList.toggle('over', info.estimatedBytes > info.maxBytes);
    e.tabMemory.title = `上限目安 ${info.maxBytes / (1024 * 1024)} MB`;
    e.tabAddBtn.disabled =
      info.tabs.length >= info.maxTabs || info.estimatedBytes > info.maxBytes;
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
    this.refreshStrokeRule();
  }

  refreshTools() {
    const toolButtons = [
      [this.elements.toolBrush, 'brush'],
      [this.elements.toolEraser, 'eraser'],
      [this.elements.toolLasso, 'lasso'],
      [this.elements.toolColorSelect, 'color-select'],
    ];
    for (const [button, tool] of toolButtons) {
      button.setAttribute('aria-pressed', String(this.currentTool === tool));
    }

    this.elements.brushSizeInput.value = String(this.brushSize);
    this.elements.brushSizeOutput.textContent = `${this.brushSize} px`;

    for (const chip of this.elements.sizePresets.querySelectorAll('.chip-btn')) {
      chip.setAttribute(
        'aria-pressed',
        String(Number(chip.dataset.size) === this.brushSize),
      );
    }

    this.elements.colorBoundaryInput.value = String(this.colorBoundary);
    this.elements.colorBoundaryOutput.textContent = `${this.colorBoundary}段階`;
    this.elements.colorBoundaryRow.hidden = this.currentTool !== 'color-select';

    const activeLayer = this.layerManager.getActiveLayer();
    const selection = activeLayer?.selection ?? null;
    this.elements.selectionStatus.textContent = selection
      ? `選択範囲 (${activeLayer.name}): ${selectionSummary(selection)}`
      : '選択範囲なし';
    this.elements.selectionStatus.classList.toggle('active', Boolean(selection));
    this.elements.clearSelectionBtn.disabled = !selection;
    this.refreshRotationControls();
    this.refreshStrokeRule();
  }

  refreshRotationControls() {
    const e = this.elements;
    const selection = this.layerManager.getActiveLayer()?.selection ?? null;

    e.selectionRotationInput.value = String(this.selectionRotationAngle);
    e.selectionRotationOutput.textContent = `${this.selectionRotationAngle}°`;
    e.rotateSelectionBtn.disabled = !selection;

    e.editingRotationInput.value = String(this.editingRotation);
    e.editingRotationOutput.textContent = `${this.editingRotation}°`;
    e.resetEditingRotationBtn.disabled = this.editingRotation === 0;
  }

  refreshStrokeRule() {
    const activeLayer = this.layerManager.getActiveLayer();
    const rule = this.elements.strokeRule;

    if (activeLayer?.kind === 'text') {
      rule.textContent =
        'テキストレイヤー: キャンバスをドラッグして文字を移動（ブラシ/消しゴム描画と範囲選択は不可）';
      rule.classList.remove('locked');
      return;
    }

    if (activeLayer?.strokeColorLocked) {
      rule.textContent =
        `描画色: ${activeLayer.name} の固定色 ${activeLayer.fixedColor.toUpperCase()}`;
      rule.classList.add('locked');
    } else {
      rule.textContent =
        `描画色: パレットの選択色 ${this.palette.selectedColor.toUpperCase()}`;
      rule.classList.remove('locked');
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

      const opaquePercent = Math.round(layer.opacity * 100);
      const transparentPercent = 100 - opaquePercent;

      // Thumbnail: opacity is applied so transparency shows through the checkerboard.
      const thumbnail = document.createElement('canvas');
      thumbnail.className = 'layer-thumb';
      thumbnail.width = 46;
      thumbnail.height = 46;
      thumbnail.title = `${layer.name} のプレビュー（不透明度 ${opaquePercent}% / 透明度 ${transparentPercent}%）`;
      thumbnail.setAttribute('aria-hidden', 'true');
      LayerManager.drawThumbnail(layer, thumbnail);
      row.append(thumbnail);

      // Name, fixed stroke-color controls, opacity, and blend mode
      const info = document.createElement('div');
      info.className = 'layer-info';

      const nameRow = document.createElement('div');
      nameRow.className = 'layer-name-row';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'layer-name';
      nameInput.value = layer.name;
      nameInput.maxLength = 40;
      nameInput.dataset.layerId = layer.id;
      nameInput.setAttribute('aria-label', 'レイヤー名');
      nameInput.title = 'クリックして名前を編集';
      nameRow.append(nameInput);

      if (layer.kind === 'text') {
        const kindBadge = document.createElement('span');
        kindBadge.className = 'layer-kind-badge';
        kindBadge.textContent = 'テキスト';
        kindBadge.title = 'SVGモデルを保持するテキストレイヤー';
        nameRow.append(kindBadge);
      }

      const layerIndex = this.layerManager.getLayerIndex(layer.id);
      const orderControls = document.createElement('div');
      orderControls.className = 'layer-order-controls';
      const moveUpBtn = document.createElement('button');
      moveUpBtn.type = 'button';
      moveUpBtn.className = 'layer-order-btn';
      moveUpBtn.dataset.layerAction = 'move-up';
      moveUpBtn.dataset.layerId = layer.id;
      moveUpBtn.textContent = '↑';
      moveUpBtn.disabled = layerIndex >= layers.length - 1;
      moveUpBtn.title = '上へ移動（前面へ）';
      moveUpBtn.setAttribute(
        'aria-label',
        moveUpBtn.disabled ? `${layer.name} は最前面です` : `${layer.name} を上へ移動`,
      );
      const moveDownBtn = document.createElement('button');
      moveDownBtn.type = 'button';
      moveDownBtn.className = 'layer-order-btn';
      moveDownBtn.dataset.layerAction = 'move-down';
      moveDownBtn.dataset.layerId = layer.id;
      moveDownBtn.textContent = '↓';
      moveDownBtn.disabled = layerIndex <= 0;
      moveDownBtn.title = '下へ移動（背面へ）';
      moveDownBtn.setAttribute(
        'aria-label',
        moveDownBtn.disabled ? `${layer.name} は最背面です` : `${layer.name} を下へ移動`,
      );
      orderControls.append(moveUpBtn, moveDownBtn);
      nameRow.append(orderControls);

      if (layer.kind === 'paint') {
        const colorLockLabel = document.createElement('label');
      colorLockLabel.className = 'layer-color-lock';
      if (layer.strokeColorLocked) colorLockLabel.classList.add('locked');
      colorLockLabel.title = 'このレイヤーのストローク色を固定色にする';
      const colorLockInput = document.createElement('input');
      colorLockInput.type = 'checkbox';
      colorLockInput.className = 'layer-lock-color';
      colorLockInput.dataset.layerId = layer.id;
      colorLockInput.checked = layer.strokeColorLocked;
      colorLockInput.setAttribute('aria-label', `${layer.name} のストローク色を固定する`);
      colorLockLabel.append(colorLockInput, document.createElement('span'));
      colorLockLabel.lastElementChild.textContent = '固定';
      nameRow.append(colorLockLabel);

      const fixedColorInput = document.createElement('input');
      fixedColorInput.type = 'color';
      fixedColorInput.className = 'layer-fixed-color';
      fixedColorInput.dataset.layerId = layer.id;
      fixedColorInput.value = layer.fixedColor;
      fixedColorInput.title = `${layer.name} の固定色`;
      fixedColorInput.setAttribute('aria-label', `${layer.name} の固定色`);
      nameRow.append(fixedColorInput);
      }
      info.append(nameRow);

      const opacityRow = document.createElement('div');
      opacityRow.className = 'layer-opacity-row';

      const opacitySlider = document.createElement('input');
      opacitySlider.type = 'range';
      opacitySlider.className = 'range layer-opacity';
      opacitySlider.min = 0;
      opacitySlider.max = 100;
      opacitySlider.step = 1;
      opacitySlider.value = String(opaquePercent);
      opacitySlider.dataset.layerId = layer.id;
      opacitySlider.title = `不透明度 ${opaquePercent}% / 透明度 ${transparentPercent}%`;
      opacitySlider.setAttribute(
        'aria-label',
        `${layer.name} の不透明度（透明 ${transparentPercent}%）`,
      );

      const opacityValue = document.createElement('span');
      opacityValue.className = 'opacity-value';
      opacityValue.title = '不透明度';
      opacityValue.textContent = `${opaquePercent}%`;

      const transparencyValue = document.createElement('span');
      transparencyValue.className = 'transparency-value';
      transparencyValue.title = '透明度（100% − 不透明度）';
      transparencyValue.textContent = `透明 ${transparentPercent}%`;

      const blendSelect = document.createElement('select');
      blendSelect.className = 'layer-blend';
      blendSelect.dataset.layerId = layer.id;
      blendSelect.title = 'レイヤーの合成モード';
      blendSelect.setAttribute('aria-label', `${layer.name} の合成モード`);

      for (const mode of LAYER_BLEND_MODES) {
        const option = document.createElement('option');
        option.value = mode.value;
        option.textContent = mode.label;
        blendSelect.append(option);
      }
      blendSelect.value = layer.blendMode;

      opacityRow.append(opacitySlider, opacityValue, transparencyValue, blendSelect);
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
    this.refreshTextControls();
  }

  /**
   * Populate and show the SVG-equivalent text controls only when a text layer
   * is active. Paint layers keep the controls hidden.
   */
  refreshTextControls() {
    const e = this.elements;
    const active = this.layerManager.getActiveLayer();
    const isText = active?.kind === 'text';
    e.textControls.hidden = !isText;
    if (!isText) {
      this._textBefore = null;
      return;
    }

    const model = active.text ?? {
      content: '',
      x: Math.round(this.layerManager.width / 2),
      y: Math.round(this.layerManager.height / 2),
      style: { ...DEFAULT_TEXT_STYLE },
    };
    const style = model.style ?? { ...DEFAULT_TEXT_STYLE };
    const width = this.layerManager.width;
    const height = this.layerManager.height;

    e.textActiveName.textContent = active.name;
    e.textContent.value = model.content ?? '';
    e.textX.min = '0';
    e.textX.max = String(width);
    e.textX.value = String(model.x ?? Math.round(width / 2));
    e.textY.min = '0';
    e.textY.max = String(height);
    e.textY.value = String(model.y ?? Math.round(height / 2));

    e.textFontFamily.value = style.fontFamily ?? DEFAULT_TEXT_STYLE.fontFamily;
    e.textFontSize.max = String(MAX_TEXT_FONT_SIZE);
    e.textFontSize.value = String(style.fontSize ?? DEFAULT_TEXT_STYLE.fontSize);
    e.textFontWeight.value = String(style.fontWeight ?? DEFAULT_TEXT_STYLE.fontWeight);
    e.textFontStyle.value = style.fontStyle === 'italic' ? 'italic' : 'normal';
    e.textFill.value = style.fill ?? DEFAULT_TEXT_STYLE.fill;

    e.textStrokeEnabled.checked = Boolean(style.stroke);
    e.textStroke.value = style.stroke ?? '#111827';
    e.textStrokeWidth.max = String(MAX_TEXT_STROKE_WIDTH);
    e.textStrokeWidth.value = String(style.strokeWidth ?? DEFAULT_TEXT_STYLE.strokeWidth);
    e.textStrokeLineJoin.value = style.strokeLineJoin ?? 'miter';
    e.textStrokeLineCap.value = style.strokeLineCap ?? 'butt';

    e.textLetterSpacing.min = String(MIN_TEXT_LETTER_SPACING);
    e.textLetterSpacing.max = String(MAX_TEXT_LETTER_SPACING);
    e.textLetterSpacing.value = String(style.letterSpacing ?? 0);
    e.textLineHeight.min = String(MIN_TEXT_LINE_HEIGHT);
    e.textLineHeight.max = String(MAX_TEXT_LINE_HEIGHT);
    e.textLineHeight.value = String(style.lineHeight ?? DEFAULT_TEXT_STYLE.lineHeight);

    e.textDecoration.value = style.textDecoration ?? 'none';
    e.textAnchor.value = anchorToUiValue(style.textAnchor ?? 'middle');
    e.textBaseline.value = style.dominantBaseline ?? 'alphabetic';

    const opacityPercent = Math.round((style.opacity ?? 1) * 100);
    e.textOpacity.value = String(opacityPercent);
    e.textOpacityOutput.textContent = `${opacityPercent}%`;
  }

  _ensureTextSnapshot(layer) {
    if (!this._textBefore || this._textBefore.layerId !== layer.id) {
      this._textBefore = {
        layerId: layer.id,
        snapshot: layer.getTextSnapshot(),
      };
    }
  }

  _readTextStyleFromControls(layer) {
    const e = this.elements;
    const currentStyle = layer.text?.style ?? { ...DEFAULT_TEXT_STYLE };
    return normalizeTextStyle({
      fontFamily: e.textFontFamily.value,
      fontSize: e.textFontSize.value,
      fontWeight: e.textFontWeight.value,
      fontStyle: e.textFontStyle.value,
      fill: e.textFill.value,
      stroke: e.textStrokeEnabled.checked ? e.textStroke.value : null,
      strokeWidth: e.textStrokeWidth.value,
      strokeLineJoin: e.textStrokeLineJoin.value,
      strokeLineCap: e.textStrokeLineCap.value,
      letterSpacing: e.textLetterSpacing.value,
      lineHeight: e.textLineHeight.value,
      opacity: Number(e.textOpacity.value) / 100,
      textDecoration: e.textDecoration.value,
      textAnchor: anchorToSvgValue(e.textAnchor.value),
      dominantBaseline: e.textBaseline.value,
    }, currentStyle);
  }

  _handleTextInput(event) {
    const layer = this.layerManager.getActiveLayer();
    if (!layer || layer.kind !== 'text') return;

    const target = event.target;
    if (!target || target.nodeType !== 1) return;

    this._ensureTextSnapshot(layer);
    const e = this.elements;

    if (target === e.textContent) {
      this.layerManager.setTextContent(
        layer.id,
        target.value.slice(0, MAX_TEXT_CONTENT_LENGTH),
      );
      if (target.value.length > MAX_TEXT_CONTENT_LENGTH) {
        target.value = target.value.slice(0, MAX_TEXT_CONTENT_LENGTH);
      }
    } else if (target === e.textX) {
      const nextX = clampTextPosition(target.value, this.layerManager.width, layer.text?.x ?? 0);
      this.layerManager.setTextPosition(layer.id, nextX, layer.text?.y ?? 0);
    } else if (target === e.textY) {
      const nextY = clampTextPosition(target.value, this.layerManager.height, layer.text?.y ?? 0);
      this.layerManager.setTextPosition(layer.id, layer.text?.x ?? 0, nextY);
    } else {
      const style = this._readTextStyleFromControls(layer);
      this.layerManager.setTextStyle(layer.id, style);
      if (target === e.textOpacity) {
        e.textOpacityOutput.textContent = `${Math.round(Number(target.value))}%`;
      }
    }

    this.renderer.requestComposite();
    this._refreshActiveThumbnail(layer);
  }

  _handleTextChange(event) {
    const layer = this.layerManager.getActiveLayer();
    if (!layer || layer.kind !== 'text') return;

    // Some controls (checkbox/select/color) may emit change without input;
    // applying live first ensures the SVG model reflects the final value.
    this._handleTextInput(event);

    const before = this._textBefore?.snapshot ?? null;
    const after = layer.getTextSnapshot();
    this._textBefore = null;
    if (!before || JSON.stringify(before) === JSON.stringify(after)) return;

    this._applyCommand({
      label: `テキストを変更: ${layer.name}`,
      redo: () => {
        this.layerManager.setText(layer.id, after);
        this.renderer.requestComposite();
      },
      undo: () => {
        this.layerManager.setText(layer.id, before);
        this.renderer.requestComposite();
      },
    });
  }

  _refreshActiveThumbnail(layer) {
    const thumbnail = this.elements.layerList.querySelector('.layer-row.active .layer-thumb');
    if (thumbnail) LayerManager.drawThumbnail(layer, thumbnail);
  }

  /** Update X/Y fields live while a text drag is in progress. */
  updateTextPositionFields(position) {
    const layer = this.layerManager.getLayer(position.layerId);
    if (!layer || layer.kind !== 'text') return;
    if (position.layerId !== this.layerManager.activeLayerId) return;

    const e = this.elements;
    e.textX.value = String(position.x);
    e.textY.value = String(position.y);
    this._refreshActiveThumbnail(layer);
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

    // Standalone image tabs. The bar is hidden by refreshTabs in embeddings.
    e.tabAddBtn.addEventListener('click', () => this.callbacks.tabAdd?.());
    e.tabList.addEventListener('click', (event) => {
      const item = event.target.closest('.tab-item');
      if (!item) return;

      const close = event.target.closest('.tab-close');
      if (close) {
        if (close.disabled) return;
        this.callbacks.tabClose?.(item.dataset.tabId);
        return;
      }

      const select = event.target.closest('.tab-select');
      if (select) this.callbacks.tabSelect?.(item.dataset.tabId);
    });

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

    e.exportPsdBtn.addEventListener('click', async () => {
      e.exportPsdBtn.disabled = true;
      e.exportPsdBtn.setAttribute('aria-busy', 'true');

      try {
        const result = await this.callbacks.exportPsd();
        this.showToast(
          result?.filename
            ? `${result.filename} を保存しました`
            : 'PSDを保存しました',
        );
      } catch (error) {
        console.error(error);
        this.showToast(
          error?.message || 'PSDの保存に失敗しました。',
          { error: true },
        );
      } finally {
        e.exportPsdBtn.disabled = false;
        e.exportPsdBtn.removeAttribute('aria-busy');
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
    const toolButtons = [
      [e.toolBrush, 'brush'],
      [e.toolEraser, 'eraser'],
      [e.toolLasso, 'lasso'],
      [e.toolColorSelect, 'color-select'],
    ];
    for (const [button, tool] of toolButtons) {
      button.addEventListener('click', () => this.setTool(tool));
    }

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

    e.colorBoundaryInput.addEventListener('input', () => {
      this.colorBoundary = clampColorBoundary(e.colorBoundaryInput.value);
      this.refreshTools();
    });

    e.clearSelectionBtn.addEventListener('click', () => this._clearSelection());

    // Rotation controls
    e.selectionRotationInput.addEventListener('input', () => {
      const numeric = Number(e.selectionRotationInput.value);
      if (!Number.isFinite(numeric)) return;
      this.selectionRotationAngle = clampSelectionRotation(numeric);
      this.refreshRotationControls();
    });
    e.rotateSelectionBtn.addEventListener('click', () => {
      this.rotateSelection(e.selectionRotationInput.value);
    });

    e.editingRotationInput.addEventListener('input', () => {
      const numeric = Number(e.editingRotationInput.value);
      if (!Number.isFinite(numeric)) return;
      this.setEditingRotation(numeric);
    });
    e.resetEditingRotationBtn.addEventListener('click', () => {
      this.resetEditingRotation();
    });

    // Layers
    e.addLayerBtn.addEventListener('click', () => this._addLayer());
    e.addTextLayerBtn.addEventListener('click', () => this._addTextLayer());
    e.clearLayerBtn.addEventListener('click', () => this._clearActiveLayer());

    e.layerList.addEventListener('click', (event) => this._handleLayerClick(event));
    e.layerList.addEventListener('focusin', (event) => this._handleLayerFocus(event));
    e.layerList.addEventListener('pointerdown', (event) => this._handleLayerPointerDown(event));
    e.layerList.addEventListener('input', (event) => this._handleLayerInput(event));
    e.layerList.addEventListener('change', (event) => this._handleLayerChange(event));

    // Text layer controls: input updates the SVG model live; change commits
    // one history command for the edit so UNDO/REDO restores the full text state.
    e.textControls.addEventListener('input', (event) => this._handleTextInput(event));
    e.textControls.addEventListener('change', (event) => this._handleTextChange(event));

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
    this.refreshTools();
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
    this.refreshTools();
    this.refreshTextControls();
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

      if (actionName === 'move-up' || actionName === 'move-down') {
        if (action.disabled) return;
        const fromIndex = this.layerManager.getLayerIndex(id);
        if (fromIndex < 0) return;
        const targetIndex = actionName === 'move-up' ? fromIndex + 1 : fromIndex - 1;
        if (targetIndex < 0 || targetIndex >= this.layerManager.layers.length) return;

        this._applyCommand({
          label: `レイヤーを${actionName === 'move-up' ? '上' : '下'}へ移動: ${layer.name}`,
          redo: () => this.layerManager.moveLayerToIndex(id, targetIndex),
          undo: () => this.layerManager.moveLayerToIndex(id, fromIndex),
        });
        return;
      }

      return;
    }

    if (event.target.closest('input, button')) return;

    const row = event.target.closest('.layer-row');
    if (row) this._selectLayer(row.dataset.layerId);
  }

  _handleLayerFocus(event) {
    if (!event.target.matches('input, select')) return;

    const row = event.target.closest('.layer-row');
    if (!row) return;

    const id = row.dataset.layerId;
    this._selectLayer(id);
    const layer = this.layerManager.getLayer(id);
    if (!layer) return;

    if (event.target.matches('.layer-opacity')) {
      this._opacityBefore.set(id, layer.opacity);
    }
    if (event.target.matches('.layer-fixed-color')) {
      this._fixedColorBefore.set(id, layer.fixedColor);
    }
  }

  _handleLayerPointerDown(event) {
    const slider = event.target.closest('.layer-opacity');
    if (slider) {
      const id = slider.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (layer) this._opacityBefore.set(id, layer.opacity);
    }

    const colorInput = event.target.closest('.layer-fixed-color');
    if (colorInput) {
      const id = colorInput.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (layer) this._fixedColorBefore.set(id, layer.fixedColor);
    }
  }

  _handleLayerInput(event) {
    const slider = event.target.closest('.layer-opacity');
    if (slider) {
      const id = slider.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (!layer) return;

      const opacity = clampOpacityPercent(Number(slider.value));
      this.layerManager.setOpacity(id, opacity);

      const opaquePercent = Math.round(opacity * 100);
      const transparentPercent = 100 - opaquePercent;
      const row = slider.closest('.layer-row');
      const valueLabel = row?.querySelector('.opacity-value');
      const transparencyLabel = row?.querySelector('.transparency-value');
      if (valueLabel) valueLabel.textContent = `${opaquePercent}%`;
      if (transparencyLabel) transparencyLabel.textContent = `透明 ${transparentPercent}%`;
      slider.title = `不透明度 ${opaquePercent}% / 透明度 ${transparentPercent}%`;

      // Live thumbnail alpha as well as the composite reflect the opacity.
      const thumbnail = row?.querySelector('.layer-thumb');
      if (thumbnail) {
        LayerManager.drawThumbnail(layer, thumbnail);
        thumbnail.title = `${layer.name} のプレビュー（不透明度 ${opaquePercent}% / 透明度 ${transparentPercent}%）`;
      }

      this.renderer.requestComposite();
      return;
    }

    const colorInput = event.target.closest('.layer-fixed-color');
    if (colorInput) {
      const id = colorInput.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (!layer) return;

      const next = normalizeHexColor(colorInput.value, layer.fixedColor);
      if (next === layer.fixedColor) return;

      if (!this._fixedColorBefore.has(id)) {
        this._fixedColorBefore.set(id, layer.fixedColor);
      }
      this.layerManager.setFixedColor(id, next);
      if (id === this.layerManager.activeLayerId) this.refreshStrokeRule();
    }
  }

  _handleLayerChange(event) {
    const nameInput = event.target.closest('.layer-name');
    if (nameInput) {
      this._commitLayerName(nameInput);
      return;
    }

    const lockCheckbox = event.target.closest('.layer-lock-color');
    if (lockCheckbox) {
      const id = lockCheckbox.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (!layer) return;

      this._selectLayer(id);
      const nextLocked = Boolean(lockCheckbox.checked);
      if (nextLocked === layer.strokeColorLocked) return;

      lockCheckbox.closest('.layer-color-lock')?.classList.toggle('locked', nextLocked);
      this._applyCommand({
        label: nextLocked
          ? `ストローク色を固定: ${layer.name}`
          : `ストローク色の固定を解除: ${layer.name}`,
        redo: () => this.layerManager.setStrokeColorLocked(id, nextLocked),
        undo: () => this.layerManager.setStrokeColorLocked(id, !nextLocked),
      });
      return;
    }

    const blendSelect = event.target.closest('.layer-blend');
    if (blendSelect) {
      const id = blendSelect.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (!layer) return;

      this._selectLayer(id);
      const previousMode = layer.blendMode;
      const nextMode = blendSelect.value;
      if (nextMode === previousMode) return;

      this._applyCommand({
        label: `合成モードを変更: ${layer.name} → ${LAYER_BLEND_MODES.find((mode) => mode.value === nextMode)?.label ?? nextMode}`,
        redo: () => this.layerManager.setBlendMode(id, nextMode),
        undo: () => this.layerManager.setBlendMode(id, previousMode),
      });
      return;
    }

    const colorInput = event.target.closest('.layer-fixed-color');
    if (colorInput) {
      const id = colorInput.dataset.layerId;
      const layer = this.layerManager.getLayer(id);
      if (!layer) return;

      const before = this._fixedColorBefore.get(id) ?? layer.fixedColor;
      this._fixedColorBefore.delete(id);
      const after = normalizeHexColor(colorInput.value, layer.fixedColor);
      if (before === after) return;

      this.layerManager.setFixedColor(id, after);
      this._applyCommand({
        label: `固定色を変更: ${layer.name}`,
        redo: () => this.layerManager.setFixedColor(id, after),
        undo: () => this.layerManager.setFixedColor(id, before),
      });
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

  _addTextLayer() {
    const activeBefore = this.layerManager.activeLayerId;
    const activeIndex = this.layerManager.getActiveIndex();
    const insertIndex = activeIndex >= 0
      ? activeIndex + 1
      : this.layerManager.layers.length;

    const layer = this.layerManager.createTextLayer();

    this._applyCommand({
      label: `テキストレイヤーを追加: ${layer.name}`,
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

  _clearSelection() {
    const layer = this.layerManager.getActiveLayer();
    if (!layer || !layer.selection) return;

    const previous = layer.selection;
    this._applyCommand({
      label: `範囲選択を解除: ${layer.name}`,
      redo: () => this.layerManager.setSelection(layer.id, null),
      undo: () => this.layerManager.setSelection(layer.id, previous),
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
    const textSnapshot = layer.kind === 'text' ? layer.getTextSnapshot() : null;

    this._applyCommand({
      label: layer.kind === 'text'
        ? `テキストレイヤーを消去: ${layer.name}`
        : `レイヤーを消去: ${layer.name}`,
      redo: () => this.layerManager.clearLayer(layer.id),
      undo: () => {
        layer.ctx.putImageData(snapshot, 0, 0);
        if (textSnapshot) this.layerManager.setText(layer.id, textSnapshot);
      },
    });
  }
}

function byId(root, id) {
  const element = typeof root.getElementById === 'function'
    ? root.getElementById(id)
    : root.querySelector(`#${id}`);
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

function clampTextPosition(value, maximum, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.round(Math.max(0, Math.min(maximum, numeric)));
}

function anchorToUiValue(svgAnchor) {
  if (svgAnchor === 'start') return 'left';
  if (svgAnchor === 'end') return 'right';
  return 'center';
}

function anchorToSvgValue(uiAnchor) {
  if (uiAnchor === 'left') return 'start';
  if (uiAnchor === 'right') return 'end';
  return 'middle';
}

function clampOpacityPercent(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return Math.max(0, Math.min(1, numeric / 100));
}
