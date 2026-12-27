/**
 * Application wiring. `mountStudio` builds one independent Canvas Studio
 * instance inside a Document or ShadowRoot. It is import-safe: importing this
 * module does not mount anything, which lets the widget API reuse the same app
 * wiring in multiple host containers.
 *
 * Reusable modules:
 *
 *   config.js           defaults / validation
 *   profile.js          host profile validation and normalization
 *   palette.js          color palette model
 *   stroke.js           vector strokes and their rendering
 *   layers.js           layer canvases, blend modes, fixed colors, stack management
 *   selection.js        lasso and color-range selection models
 *   history.js          generic UNDO/REDO stack
 *   renderer.js         layer blend compositor, selection overlays, previews
 *   stroke-engine.js    pointer drag handling and selection clipping
 *   selection-engine.js lasso/color-range pointer tool
 *   exporter.js         PNG / RGBA output
 *   ui.js               DOM controls scoped to a mount root
 *   selection-rotate.js selection-scoped image pixel rotation
 *   view-rotation.js    temporary, non-destructive editing-view rotation
 *   floating-windows.js movable, resizable, magnetically snapping input windows
 */

import { HISTORY_LIMIT } from './config.js';
import { resolveStudioOptions } from './profile.js';
import { ColorPalette } from './palette.js';
import { LayerManager } from './layers.js';
import { HistoryManager } from './history.js';
import { CanvasRenderer } from './renderer.js';
import { StrokeEngine } from './stroke-engine.js';
import { SelectionEngine } from './selection-engine.js';
import { exportPng, exportPngBytes, exportRgbaBytes } from './exporter.js';
import { StudioUI } from './ui.js';
import { EditingViewRotation } from './view-rotation.js';
import { FloatingWindowManager } from './floating-windows.js';

/**
 * Mount one independent studio instance.
 *
 * @param {{
 *   root?: Document | ShadowRoot,
 *   host?: HTMLElement | Document,
 *   keydownTarget?: EventTarget,
 *   imageSize?: {width?: number, height?: number},
 *   profile?: object
 * }} [options]
 * @returns {{
 *   imageSize: {width: number, height: number},
 *   layerManager: LayerManager,
 *   history: HistoryManager,
 *   palette: ColorPalette,
 *   renderer: CanvasRenderer,
 *   ui: StudioUI,
 *   viewRotation: EditingViewRotation | null,
 *   engine: StrokeEngine,
 *   selectionEngine: SelectionEngine,
 *   exportPNG: () => Promise<Uint8Array>,
 *   exportRGBA: () => Uint8Array,
 *   getProfile: () => object,
 *   destroy: () => void
 * }}
 */
export function mountStudio(options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('mountStudio options must be an object.');
  }

  const root = options.root ?? document;
  const host = options.host ?? root;
  const config = resolveStudioOptions({
    imageSize: options.imageSize,
    profile: options.profile,
  });

  const canvas = typeof root.getElementById === 'function'
    ? root.getElementById('canvas')
    : root.querySelector('#canvas');
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error('描画キャンバス #canvas が見つかりません。');
  }

  // The preview canvas is never shown; it holds active-layer + in-progress stroke.
  const previewCanvas = document.createElement('canvas');

  const layerManager = new LayerManager(config.imageSize);
  if (options.profile !== undefined) {
    layerManager.applyProfile(config.profile.layers, config.profile.activeLayerIndex);
  }

  const history = new HistoryManager(HISTORY_LIMIT);
  const palette = new ColorPalette(config.profile.palette);
  palette.selectColor(config.profile.color);

  const renderer = new CanvasRenderer({
    displayCanvas: canvas,
    previewCanvas,
    layerManager,
  });

  renderer.resize(config.imageSize.width, config.imageSize.height);

  const stage = canvas.closest('.stage');
  const viewRotation = stage
    ? new EditingViewRotation({ canvas, stage, layerManager })
    : null;

  /** @type {StudioUI | null} */
  let ui = null;

  /** @type {StrokeEngine | null} */
  let engine = null;

  /** @type {SelectionEngine | null} */
  let selectionEngine = null;

  function undo() {
    if (engine?.isDrawing() || selectionEngine?.isSelecting()) {
      ui?.showToast('描画・範囲選択中は元に戻せません。操作を終えてから実行してください。');
      return;
    }

    const command = history.undo();
    if (!command) return;

    renderer.requestComposite();
    ui?.refreshHistory();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  function redo() {
    if (engine?.isDrawing() || selectionEngine?.isSelecting()) {
      ui?.showToast('描画・範囲選択中はやり直せません。操作を終えてから実行してください。');
      return;
    }

    const command = history.redo();
    if (!command) return;

    renderer.requestComposite();
    ui?.refreshHistory();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  /**
   * Replace the document with a new blank canvas. History, strokes, and layers
   * are reset together. A host profile applies at mount time only; a newly
   * created document keeps the editor's normal single-background reset.
   */
  function createDocument(size) {
    engine?.cancelStroke();
    selectionEngine?.cancelSelection();

    layerManager.width = size.width;
    layerManager.height = size.height;
    layerManager.reset();
    history.clear();

    renderer.resize(size.width, size.height);
    renderer.requestComposite();
    viewRotation?.reset();
    ui?.setEditingRotation(0);
    ui?.refreshDocumentMeta();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  ui = new StudioUI({
    root,
    palette,
    layerManager,
    history,
    renderer,
    callbacks: {
      undo,
      redo,
      exportPng: () => exportPng(layerManager),
      newCanvas: createDocument,
      setEditingRotation: (angle) => viewRotation?.setAngle(angle),
    },
  });

  const floatingLayer = root.getElementById?.('floating-layer') ?? root.querySelector('#floating-layer');
  const floatingWindows = floatingLayer
    ? new FloatingWindowManager({ layer: floatingLayer })
    : null;

  ui.setTool(config.profile.tool);
  ui.setBrushSize(config.profile.brushSize);
  ui.setColorBoundary(config.profile.colorBoundary);

  engine = new StrokeEngine({
    canvas,
    previewCanvas,
    layerManager,
    renderer,
    history,
    getStyle: () => ui.getStyle(),
    mapPointer: viewRotation
      ? (event) => viewRotation.toDocumentPoint(event)
      : undefined,
    onCommit: () => {
      ui?.refreshHistory();
      ui?.refreshLayers();
    },
  });

  selectionEngine = new SelectionEngine({
    canvas,
    layerManager,
    renderer,
    history,
    getTool: () => ui.getTool(),
    mapPointer: viewRotation
      ? (event) => viewRotation.toDocumentPoint(event)
      : undefined,
    onMessage: (message, options) => ui?.showToast(message, options),
    onCommit: () => {
      ui?.refreshHistory();
      ui?.refreshLayers();
      // After a selection is created, switch to the brush so strokes can be
      // restricted to the new region immediately.
      ui?.setTool('brush');
    },
  });

  function isTextEditingTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target instanceof HTMLInputElement) {
      const textTypes = new Set(['text', 'search', 'email', 'number', 'password', 'tel', 'url']);
      if (textTypes.has(target.type)) return true;
    }
    if (target instanceof HTMLTextAreaElement || target.isContentEditable) return true;
    return Boolean(target.closest('[contenteditable="true"]'));
  }

  // In an embedded instance the listener sits inside the shadow tree, so it
  // sees the real input target and only responds to this widget's shortcuts.
  const keydownTarget = options.keydownTarget
    ?? (root instanceof ShadowRoot ? root.querySelector('.studio-root') ?? host : host);

  const keydownHandler = (event) => {
    const modifier = event.metaKey || event.ctrlKey;
    if (!modifier || event.altKey) return;

    // Let native text-edit undo/redo work inside input fields.
    if (isTextEditingTarget(event.target)) return;

    // Do not run document history commands while a modal dialog is open.
    if (ui?.elements.dialog?.open) return;

    const key = event.key.toLowerCase();

    if (key === 'z') {
      event.preventDefault();
      if (event.shiftKey) {
        redo();
      } else {
        undo();
      }
      return;
    }

    if (key === 'y' && !event.shiftKey) {
      event.preventDefault();
      redo();
    }
  };

  keydownTarget.addEventListener('keydown', keydownHandler);

  function getProfileSnapshot() {
    const activeIndex = layerManager.getActiveIndex();
    return {
      imageSize: { width: layerManager.width, height: layerManager.height },
      layers: layerManager.layers.map((layer) => ({
        name: layer.name,
        blendMode: layer.blendMode,
        strokeColorLocked: layer.strokeColorLocked,
        fixedColor: layer.fixedColor,
        opacity: layer.opacity,
        visible: layer.visible,
      })),
      activeLayer: activeIndex,
      palette: palette.colors.map((color) => ({
        color: color.value,
        name: color.name,
        removable: color.removable,
      })),
      color: palette.selectedColor,
      brushSize: ui.brushSize,
      colorBoundary: ui.colorBoundary,
      tool: ui.currentTool,
    };
  }

  function destroy() {
    keydownTarget.removeEventListener('keydown', keydownHandler);
    engine.cancelStroke();
    selectionEngine.cancelSelection();
    viewRotation?.destroy();
    floatingWindows?.destroy();
    ui.destroy();
  }

  return {
    imageSize: { width: layerManager.width, height: layerManager.height },
    layerManager,
    history,
    palette,
    renderer,
    ui,
    viewRotation,
    floatingWindows,
    engine,
    selectionEngine,
    exportPNG: () => exportPngBytes(layerManager),
    exportRGBA: () => exportRgbaBytes(layerManager),
    getProfile: getProfileSnapshot,
    destroy,
  };
}
