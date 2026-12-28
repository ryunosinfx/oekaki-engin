/**
 * Application wiring. `mountStudio` builds one independent Canvas Studio
 * instance inside a Document or ShadowRoot. It is import-safe: importing this
 * module does not mount anything, which lets the widget API reuse the same app
 * wiring in multiple host containers.
 *
 * Standalone page tabs are opt-in (`tabs: true`). The library embedding API
 * leaves tabs disabled, so a host embedding gets one document and no tab bar.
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
 *   text-engine.js      drag movement for SVG-equivalent text layers
 *   exporter.js         PNG / RGBA / PSD output and per-layer base64url JSON
 *   ui.js               DOM controls scoped to a mount root
 *   selection-rotate.js selection-scoped image pixel rotation
 *   view-rotation.js    temporary, non-destructive editing-view rotation
 *   floating-windows.js movable, resizable, magnetically snapping input windows
 */

import {
  HISTORY_LIMIT,
  MAX_TAB_COUNT,
  MAX_TAB_MEMORY_BYTES,
  validateCanvasSize,
} from './config.js';
import { resolveStudioOptions } from './profile.js';
import { ColorPalette } from './palette.js';
import { LayerManager } from './layers.js';
import { HistoryManager } from './history.js';
import { CanvasRenderer } from './renderer.js';
import { StrokeEngine } from './stroke-engine.js';
import { SelectionEngine } from './selection-engine.js';
import { TextMoveEngine } from './text-engine.js';
import {
  exportJsonLayers,
  exportPng,
  exportPngBytes,
  exportPsd,
  exportPsdBytes,
  exportRgbaBytes,
} from './exporter.js';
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
 *   profile?: object,
 *   tabs?: boolean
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
 *   textEngine: TextMoveEngine,
 *   exportPNG: () => Promise<Uint8Array>,
 *   exportRGBA: () => Uint8Array,
 *   exportPSD: () => Uint8Array,
 *   exportJSON: () => Promise<string>,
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
  const enableTabs = options.tabs === true;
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

  const studioElement = root.querySelector('.studio');
  const topbarElement = root.querySelector('.topbar');
  const studioPointerEvents = studioElement?.style.pointerEvents ?? '';
  const topbarPointerEvents = topbarElement?.style.pointerEvents ?? '';

  /**
   * While an inactive tab's PNG snapshot is being decoded asynchronously, block
   * pointer edits so they cannot target a temporarily released canvas.
   */
  function setStudioPointerBlocked(blocked) {
    if (studioElement) studioElement.style.pointerEvents = blocked ? 'none' : studioPointerEvents;
    if (topbarElement) topbarElement.style.pointerEvents = blocked ? 'none' : topbarPointerEvents;
  }

  const palette = new ColorPalette(config.profile.palette);
  palette.selectColor(config.profile.color);

  /** @type {{id: string, title: string, layerManager: LayerManager, history: HistoryManager, editingRotation: number, compressed: Map<string, string> | null, compressedBytes: number}[]} */
  const tabs = [];
  let tabCounter = 0;
  let activeTab = null;
  let switchingTab = false;

  /**
   * Create one independent document state. Only the first tab receives the
   * mount profile; tabs added later start as ordinary blank documents.
   */
  function createTabState(size, applyInitialProfile, title) {
    const layerManager = new LayerManager(size);
    if (applyInitialProfile) {
      layerManager.applyProfile(config.profile.layers, config.profile.activeLayerIndex);
    }

    return {
      id: `tab-${++tabCounter}`,
      title: title ?? `画像 ${tabCounter}`,
      layerManager,
      history: new HistoryManager(HISTORY_LIMIT),
      editingRotation: 0,
      compressed: null,
      compressedBytes: 0,
    };
  }

  const initialTab = createTabState(config.imageSize, options.profile !== undefined);
  tabs.push(initialTab);
  activeTab = initialTab;

  const renderer = new CanvasRenderer({
    displayCanvas: canvas,
    previewCanvas,
    layerManager: activeTab.layerManager,
  });

  renderer.resize(config.imageSize.width, config.imageSize.height);

  const stage = canvas.closest('.stage');
  const viewRotation = stage
    ? new EditingViewRotation({ canvas, stage, layerManager: activeTab.layerManager })
    : null;

  /** @type {StudioUI | null} */
  let ui = null;

  /** @type {StrokeEngine | null} */
  let engine = null;

  /** @type {SelectionEngine | null} */
  let selectionEngine = null;

  /** @type {TextMoveEngine | null} */
  let textEngine = null;

  /**
   * UI history commands refer to `this.layerManager` dynamically. Forward all
   * manager access to the active tab so those closures remain stable across a
   * switch. Only the active tab's history executes while it is active.
   */
  const layerManagerBridge = new Proxy({}, {
    get(_target, property) {
      const manager = activeTab.layerManager;
      const value = manager[property];
      return typeof value === 'function' ? value.bind(manager) : value;
    },
    set(_target, property, value) {
      activeTab.layerManager[property] = value;
      return true;
    },
  });

  function activeRawTabBytes(tab) {
    const { width, height } = tab.layerManager;
    const pixelBytes = width * height * 4;
    let bytes = 0;

    for (const layer of tab.layerManager.layers) {
      bytes += pixelBytes;
      if (layer.kind === 'text') bytes += 2 * pixelBytes;
    }

    // The shared visible and preview canvases belong to the active tab.
    return bytes + 2 * pixelBytes;
  }

  function totalEstimatedBytes() {
    let total = 0;
    for (const tab of tabs) {
      if (tab === activeTab) {
        total += activeRawTabBytes(tab);
      } else {
        total += tab.compressed ? tab.compressedBytes : activeRawTabBytes(tab);
      }
    }
    return total;
  }

  function buildTabsInfo() {
    const estimatedBytes = totalEstimatedBytes();
    return {
      enabled: enableTabs,
      tabs: tabs.map((tab) => ({
        id: tab.id,
        title: tab.title,
        active: tab === activeTab,
      })),
      activeTabId: activeTab.id,
      maxTabs: MAX_TAB_COUNT,
      estimatedBytes,
      maxBytes: MAX_TAB_MEMORY_BYTES,
      canAdd: tabs.length < MAX_TAB_COUNT && estimatedBytes <= MAX_TAB_MEMORY_BYTES,
    };
  }

  function cancelActiveInteractions() {
    engine?.cancelStroke();
    selectionEngine?.cancelSelection();
    textEngine?.cancelMove();
  }

  /**
   * Free an inactive tab's native canvas allocations by keeping a compressed
   * PNG snapshot. Layer objects, models, selections, and history commands stay
   * alive, so switching back restores the exact current document before UNDO
   * or REDO can run.
   */
  function compressTab(tab) {
    if (tab.compressed) return;

    const compressed = new Map();
    let compressedBytes = 0;

    for (const layer of tab.layerManager.layers) {
      const dataUrl = layer.canvas.toDataURL('image/png');
      compressed.set(layer.id, dataUrl);
      compressedBytes += dataUrl.length;

      layer.canvas.width = 0;
      layer.canvas.height = 0;
      layer.ctx = null;
      layer.releaseRasterCache();
    }

    tab.compressed = compressed;
    tab.compressedBytes = compressedBytes;
  }

  async function restoreTab(tab) {
    if (!tab.compressed) return;

    const compressed = tab.compressed;
    for (const layer of tab.layerManager.layers) {
      const dataUrl = compressed.get(layer.id);
      if (!dataUrl) continue;

      const image = new Image();
      image.src = dataUrl;
      await image.decode();

      layer.canvas.width = layer.width;
      layer.canvas.height = layer.height;
      layer.ctx = layer.canvas.getContext('2d');
      if (!layer.ctx) throw new Error('画像キャッシュを復元できませんでした。');
      layer.ctx.drawImage(image, 0, 0);
    }

    compressed.clear();
    tab.compressed = null;
    tab.compressedBytes = 0;
  }

  function discardTabStorage(tab) {
    if (tab.compressed) tab.compressed.clear();

    for (const layer of tab.layerManager.layers) {
      layer.canvas.width = 0;
      layer.canvas.height = 0;
      layer.ctx = null;
      layer.releaseRasterCache();
    }

    tab.compressed = null;
    tab.compressedBytes = 0;
  }

  /** Point the shared renderer, engines, UI, and temporary view at a tab. */
  function applyActiveTab(tab) {
    activeTab = tab;

    renderer.layerManager = tab.layerManager;
    renderer.resize(tab.layerManager.width, tab.layerManager.height);

    engine.layerManager = tab.layerManager;
    engine.history = tab.history;
    selectionEngine.layerManager = tab.layerManager;
    selectionEngine.history = tab.history;
    textEngine.layerManager = tab.layerManager;
    textEngine.history = tab.history;

    if (viewRotation) viewRotation.layerManager = tab.layerManager;
    viewRotation?.setAngle(tab.editingRotation);

    ui.history = tab.history;
    ui.editingRotation = tab.editingRotation;
    ui.resetTransientState();
    ui.refreshAll();
    renderer.requestComposite();
  }

  function undo() {
    if (switchingTab) return;
    if (engine?.isDrawing() || selectionEngine?.isSelecting() || textEngine?.isMoving()) {
      ui?.showToast('描画・範囲選択・テキスト移動中は元に戻せません。操作を終えてから実行してください。');
      return;
    }

    const command = activeTab.history.undo();
    if (!command) return;

    renderer.requestComposite();
    ui?.refreshHistory();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  function redo() {
    if (switchingTab) return;
    if (engine?.isDrawing() || selectionEngine?.isSelecting() || textEngine?.isMoving()) {
      ui?.showToast('描画・範囲選択・テキスト移動中はやり直せません。操作を終えてから実行してください。');
      return;
    }

    const command = activeTab.history.redo();
    if (!command) return;

    renderer.requestComposite();
    ui?.refreshHistory();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  /**
   * Replace the active tab's document with a new blank canvas. Other tabs are
   * untouched. History, strokes, and layers of this tab reset together.
   */
  function createDocument(size) {
    if (switchingTab) return;
    cancelActiveInteractions();

    activeTab.layerManager.width = size.width;
    activeTab.layerManager.height = size.height;
    activeTab.layerManager.reset();
    activeTab.history.clear();
    activeTab.editingRotation = 0;

    renderer.layerManager = activeTab.layerManager;
    renderer.resize(size.width, size.height);
    viewRotation?.reset();
    ui?.setEditingRotation(0);
    ui?.resetTransientState();
    ui?.refreshAll();
    renderer.requestComposite();
  }

  function requestedTabSize() {
    const width = ui.elements.canvasWidth.value;
    const height = ui.elements.canvasHeight.value;
    const validation = validateCanvasSize(width, height);

    if (!validation.valid) {
      ui.showToast(validation.error, { error: true });
      return null;
    }

    return { width: validation.width, height: validation.height };
  }

  async function addTab() {
    if (!enableTabs || switchingTab) return;

    if (tabs.length >= MAX_TAB_COUNT) {
      ui?.showToast(`タブは最大 ${MAX_TAB_COUNT} 個までです。`, { error: true });
      return;
    }

    const size = requestedTabSize();
    if (!size) return;

    cancelActiveInteractions();
    switchingTab = true;
    setStudioPointerBlocked(true);
    ui.resetTransientState();

    try {
      // Compressing the current tab before choosing the new one makes the
      // projected memory estimate exact for already-open tabs.
      compressTab(activeTab);
      const compressedTotal = tabs.reduce((sum, tab) => sum + tab.compressedBytes, 0);
      const newTabBytes = 3 * size.width * size.height * 4;
      const projected = compressedTotal + newTabBytes;

      if (projected > MAX_TAB_MEMORY_BYTES) {
        try {
          await restoreTab(activeTab);
        } catch {
          ui.showToast('画像キャッシュを復元できませんでした。', { error: true });
        }
        renderer.requestComposite();
        ui.refreshAll();
        ui.showToast(
          'タブ追加は画像キャッシュの上限目安を超えるため実行できません。',
          { error: true },
        );
        return;
      }

      const newTab = createTabState(size, false);
      tabs.push(newTab);
      applyActiveTab(newTab);
    } finally {
      switchingTab = false;
      setStudioPointerBlocked(false);
    }
  }

  async function selectTab(id) {
    if (!enableTabs || switchingTab) return;

    const target = tabs.find((tab) => tab.id === id);
    if (!target || target === activeTab) return;

    cancelActiveInteractions();
    switchingTab = true;
    setStudioPointerBlocked(true);
    ui.resetTransientState();

    try {
      compressTab(activeTab);
      await restoreTab(target);
      applyActiveTab(target);
    } catch {
      ui.showToast('タブの画像を復元できませんでした。もう一度お試しください。', { error: true });
      try {
        await restoreTab(activeTab);
      } catch {
        // Keep the remaining UI usable even if an own-canvas snapshot failed.
      }
      renderer.requestComposite();
      ui.refreshAll();
    } finally {
      switchingTab = false;
      setStudioPointerBlocked(false);
    }
  }

  async function closeTab(id) {
    if (!enableTabs || switchingTab) return;

    if (tabs.length <= 1) {
      ui?.showToast('最後のタブは閉じられません。', { error: true });
      return;
    }

    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const target = tabs[index];

    if (target !== activeTab) {
      discardTabStorage(target);
      tabs.splice(index, 1);
      ui.refreshAll();
      return;
    }

    cancelActiveInteractions();
    switchingTab = true;
    setStudioPointerBlocked(true);
    ui.resetTransientState();
    discardTabStorage(target);
    tabs.splice(index, 1);

    const next = tabs[Math.min(index, tabs.length - 1)];
    try {
      await restoreTab(next);
      applyActiveTab(next);
    } catch {
      ui.showToast('タブの画像を復元できませんでした。', { error: true });
      // Fall back to whichever tab can still be restored.
      for (const candidate of tabs) {
        if (candidate === activeTab) continue;
        try {
          await restoreTab(candidate);
          applyActiveTab(candidate);
          break;
        } catch {
          // Try the next candidate.
        }
      }
      ui.refreshAll();
    } finally {
      switchingTab = false;
      setStudioPointerBlocked(false);
    }
  }

  ui = new StudioUI({
    root,
    palette,
    layerManager: layerManagerBridge,
    history: activeTab.history,
    renderer,
    callbacks: {
      undo,
      redo,
      exportPng: () => {
        if (switchingTab) {
          return Promise.reject(new Error('タブを切り替えています。操作が完了してから保存してください。'));
        }
        return exportPng(activeTab.layerManager);
      },
      exportPsd: () => {
        if (switchingTab) {
          return Promise.reject(new Error('タブを切り替えています。操作が完了してから保存してください。'));
        }
        return exportPsd(activeTab.layerManager);
      },
      newCanvas: createDocument,
      setEditingRotation: (angle) => {
        activeTab.editingRotation = angle;
        viewRotation?.setAngle(angle);
      },
      getTabsInfo: buildTabsInfo,
      tabSelect: (id) => {
        selectTab(id);
      },
      tabAdd: () => {
        addTab();
      },
      tabClose: (id) => {
        closeTab(id);
      },
    },
  });

  const floatingLayer = root.getElementById?.('floating-layer') ?? root.querySelector('#floating-layer');
  const floatingWindows = floatingLayer
    ? new FloatingWindowManager({ layer: floatingLayer })
    : null;

  ui.setTool(config.profile.tool);
  ui.setBrushSize(config.profile.brushSize);
  ui.setColorBoundary(config.profile.colorBoundary);
  ui.refreshAll();

  engine = new StrokeEngine({
    canvas,
    previewCanvas,
    layerManager: activeTab.layerManager,
    renderer,
    history: activeTab.history,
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
    layerManager: activeTab.layerManager,
    renderer,
    history: activeTab.history,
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

  textEngine = new TextMoveEngine({
    canvas,
    layerManager: activeTab.layerManager,
    renderer,
    history: activeTab.history,
    getTool: () => ui.getTool(),
    mapPointer: viewRotation
      ? (event) => viewRotation.toDocumentPoint(event)
      : undefined,
    onMove: (position) => ui?.updateTextPositionFields(position),
    onCommit: () => {
      ui?.refreshHistory();
      ui?.refreshLayers();
    },
    onMessage: (message, options) => ui?.showToast(message, options),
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
    const manager = activeTab.layerManager;
    const activeIndex = manager.getActiveIndex();
    return {
      imageSize: { width: manager.width, height: manager.height },
      layers: manager.layers.map((layer) => ({
        name: layer.name,
        kind: layer.kind,
        blendMode: layer.blendMode,
        strokeColorLocked: layer.strokeColorLocked,
        fixedColor: layer.fixedColor,
        opacity: layer.opacity,
        visible: layer.visible,
        ...(layer.kind === 'text'
          ? { text: layer.getTextSnapshot(), svg: layer.getSvgMarkup() }
          : {}),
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
    engine?.cancelStroke();
    selectionEngine?.cancelSelection();
    textEngine?.cancelMove();

    setStudioPointerBlocked(false);
    for (const tab of tabs) discardTabStorage(tab);
    tabs.length = 0;

    viewRotation?.destroy();
    floatingWindows?.destroy();
    ui.destroy();
  }

  return {
    imageSize: { width: initialTab.layerManager.width, height: initialTab.layerManager.height },
    layerManager: initialTab.layerManager,
    history: initialTab.history,
    palette,
    renderer,
    ui,
    viewRotation,
    floatingWindows,
    engine,
    selectionEngine,
    textEngine,
    exportPNG: () => {
      if (switchingTab) {
        return Promise.reject(new Error('タブを切り替えています。操作が完了してから保存してください。'));
      }
      return exportPngBytes(activeTab.layerManager);
    },
    exportRGBA: () => {
      if (switchingTab) {
        throw new Error('タブを切り替えています。操作が完了してから保存してください。');
      }
      return exportRgbaBytes(activeTab.layerManager);
    },
    exportPSD: () => {
      if (switchingTab) {
        throw new Error('タブを切り替えています。操作が完了してから保存してください。');
      }
      return exportPsdBytes(activeTab.layerManager);
    },
    exportJSON: () => {
      if (switchingTab) {
        return Promise.reject(new Error('タブを切り替えています。操作が完了してから保存してください。'));
      }
      return exportJsonLayers(activeTab.layerManager);
    },
    getProfile: getProfileSnapshot,
    destroy,
  };
}
