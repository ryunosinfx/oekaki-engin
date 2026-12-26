/**
 * Entry point. Wires together the reusable modules:
 *
 *   config.js       defaults / validation
 *   palette.js      color palette model
 *   stroke.js       vector strokes and their rendering
 *   layers.js       layer canvases, blend modes, fixed colors, stack management
 *   selection.js    lasso and color-range selection models
 *   history.js      generic UNDO/REDO stack
 *   renderer.js     layer blend compositor, selection overlays, previews
 *   stroke-engine.js pointer drag handling and selection clipping
 *   selection-engine.js lasso/color-range pointer tool
 *   exporter.js     PNG output
 *   ui.js           DOM controls
 */

import { DEFAULT_CANVAS_SIZE, HISTORY_LIMIT } from './config.js';
import { ColorPalette } from './palette.js';
import { LayerManager } from './layers.js';
import { HistoryManager } from './history.js';
import { CanvasRenderer } from './renderer.js';
import { StrokeEngine } from './stroke-engine.js';
import { SelectionEngine } from './selection-engine.js';
import { exportPng } from './exporter.js';
import { StudioUI } from './ui.js';

const canvas = document.getElementById('canvas');
if (!(canvas instanceof HTMLCanvasElement)) {
  throw new Error('描画キャンバス #canvas が見つかりません。');
}

// The preview canvas is never shown; it holds active-layer + in-progress stroke.
const previewCanvas = document.createElement('canvas');

const layerManager = new LayerManager(DEFAULT_CANVAS_SIZE);
const history = new HistoryManager(HISTORY_LIMIT);
const palette = new ColorPalette();

const renderer = new CanvasRenderer({
  displayCanvas: canvas,
  previewCanvas,
  layerManager,
});

renderer.resize(layerManager.width, layerManager.height);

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
 * are reset together.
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
}

ui = new StudioUI({
  palette,
  layerManager,
  history,
  renderer,
  callbacks: {
    undo,
    redo,
    exportPng: () => exportPng(layerManager),
    newCanvas: createDocument,
  },
});

engine = new StrokeEngine({
  canvas,
  previewCanvas,
  layerManager,
  renderer,
  history,
  getStyle: () => ui.getStyle(),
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

document.addEventListener('keydown', (event) => {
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
});
