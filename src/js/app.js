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
 *   tone.js             two-color screen-tone pattern model and preview rendering
 *   stroke.js           vector strokes and their rendering
 *   layers.js           layer canvases, blend modes, fixed colors, stack management
 *   selection.js        lasso and color-range selection models
 *   history.js          generic UNDO/REDO stack
 *   renderer.js         layer blend compositor, selection overlays, previews
 *   stroke-engine.js    pointer drag handling and selection clipping
 *   selection-engine.js lasso/color-range pointer tool
 *   image.js            image-file decoding and aspect-preserving document placement
 *   text-engine.js      drag movement for SVG-equivalent text layers
  layer-move-engine.js drag and arrow-key movement of an entire layer
 *   exporter.js         PNG / RGBA / PSD output and per-layer base64url JSON
 *   ui.js               DOM controls scoped to a mount root
 *   selection-rotate.js selection-scoped image pixel rotation
 *   view-rotation.js    temporary, non-destructive editing-view rotation
 *   floating-windows.js movable, resizable, magnetically snapping input windows
 */

import {
  DEFAULT_LAYER_FIXED_COLOR,
  DEFAULT_LAYER_NAME,
  HISTORY_LIMIT,
  MAX_TAB_COUNT,
  MAX_TAB_MEMORY_BYTES,
  validateCanvasSize,
} from './config.js';
import { resolveStudioOptions } from './profile.js';
import { ColorPalette } from './palette.js';
import { Layer, LayerManager } from './layers.js';
import { HistoryManager } from './history.js';
import { CanvasRenderer } from './renderer.js';
import { StrokeEngine } from './stroke-engine.js';
import { SelectionEngine } from './selection-engine.js';
import { TextMoveEngine } from './text-engine.js';
import { LayerMoveEngine } from './layer-move-engine.js';
import { calculateImagePlacement, decodeImageFile, drawImageOnLayer, layerNameFromFilename } from './image.js';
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
import { DEFAULT_STORAGE_DIRECTORY, OpfsWorkspaceStore } from './opfs-store.js';
import { FloatingWindowManager } from './floating-windows.js';
import { base64ToBytes, bytesToBase64 } from './encoding.js';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  buildSettingsRecord,
  normalizeSettings,
  validateSettingsRecord,
} from './settings.js';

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
 *   layerMoveEngine: LayerMoveEngine,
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
  const persistenceEnabled = options.persistence === true;
  const storageDirectory = options.storageDirectory ?? DEFAULT_STORAGE_DIRECTORY;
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

  // OPFS persistence is opt-in. Standalone bootstrap enables it; the library
  // embedding API keeps it off by default so hosts remain independent.
  let store = null;
  let persistenceReady = false;
  let saveTimer = null;
  let saveChain = Promise.resolve();
  // Initial settings are saved alongside the first manifest. Settings edits
  // use a revision counter so a save started before another edit does not
  // clear the newer dirty flag.
  let settingsDirty = true;
  let settingsRevision = 1;
  let suppressSettingsNotifications = false;

  /**
   * Create one independent document state. Only the first tab receives the
   * mount profile; tabs added later start as ordinary blank documents.
   */
  function createTabState(size, applyInitialProfile, title) {
    const layerManager = new LayerManager(size);
    if (applyInitialProfile) {
      layerManager.applyProfile(config.profile.layers, config.profile.activeLayerIndex);
    }

    const tab = {
      id: `tab-${++tabCounter}`,
      title: title ?? `画像 ${tabCounter}`,
      layerManager,
      history: new HistoryManager(HISTORY_LIMIT),
      editingRotation: 0,
      compressed: null,
      compressedBytes: 0,
      rasterCache: new Map(),
      rasterCounter: 0,
      stateTimeline: [],
      stateCommands: [],
      timelineIndex: 0,
      dirtyRasterKeys: new Set(),
      historyDirty: false,
      historyRevision: 0,
    };

    if (persistenceEnabled) initializeTabPersistence(tab);
    return tab;
  }

  const initialTab = createTabState(config.imageSize, options.profile !== undefined);
  tabs.push(initialTab);
  activeTab = initialTab;

  const renderer = new CanvasRenderer({
    displayCanvas: canvas,
    previewCanvas,
    layerManager: activeTab.layerManager,
    onComposite: () => ui?.refreshMinimap(),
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

  /** @type {LayerMoveEngine | null} */
  let layerMoveEngine = null;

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
    layerMoveEngine?.cancelMove();
    layerMoveEngine?.cancelMove();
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
      layer.markRasterChanged();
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

  /* ------------------------------------------------------------------ */
  /* OPFS persistence: serializable timeline snapshots and raster files. */

  function rasterKeysForStates(states) {
    const keys = new Set();
    for (const state of states) {
      for (const layerSpec of state.layers) {
        if (typeof layerSpec.rasterKey === 'string') keys.add(layerSpec.rasterKey);
      }
    }
    return [...keys];
  }

  function currentSnapshot(tab) {
    return tab.stateTimeline[tab.timelineIndex] ?? null;
  }

  /**
   * Capture the current document as a plain serializable snapshot. Paint
   * rasters are referenced by stable per-tab keys; unchanged layers reuse the
   * key from the previous capture, while markRasterChanged() forces a new PNG.
   */
  function captureTabSnapshot(tab) {
    const manager = tab.layerManager;
    const layerSpecs = manager.layers.map((layer) => {
      let rasterKey = layer.currentRasterKey;
      if (!rasterKey || !tab.rasterCache.has(rasterKey)) {
        if (!rasterKey) {
          rasterKey = `r${tab.rasterCounter + 1}`;
          tab.rasterCounter += 1;
          while (tab.rasterCache.has(rasterKey)) {
            rasterKey = `r${tab.rasterCounter + 1}`;
            tab.rasterCounter += 1;
          }
        }
        const dataUrl = layer.canvas.toDataURL('image/png');
        tab.rasterCache.set(rasterKey, { key: rasterKey, dataUrl, saved: false });
        layer.currentRasterKey = rasterKey;
        tab.dirtyRasterKeys.add(rasterKey);
      }

      return {
        id: layer.id,
        name: layer.name,
        kind: layer.kind,
        blendMode: layer.blendMode,
        strokeColorLocked: layer.strokeColorLocked,
        editLocked: layer.editLocked,
        fixedColor: layer.fixedColor,
        opacity: layer.opacity,
        visible: layer.visible,
        offsetX: layer.offsetX,
        offsetY: layer.offsetY,
        selection: layer.selection ? JSON.parse(JSON.stringify(layer.selection)) : null,
        text: layer.kind === 'text' ? layer.getTextSnapshot() : null,
        rasterKey,
      };
    });

    return {
      activeLayerIndex: manager.getActiveIndex(),
      layers: layerSpecs,
    };
  }

  function rebuildManagerFromSnapshot(tab, snapshot) {
    const manager = tab.layerManager;
    const layers = [];

    for (const spec of snapshot.layers) {
      const entry = tab.rasterCache.get(spec.rasterKey);
      if (!entry?.image) {
        throw new Error('保存された画像ラスターを復元できませんでした。');
      }

      const layer = new Layer({
        id: spec.id,
        name: spec.name,
        width: manager.width,
        height: manager.height,
        kind: spec.kind,
        blendMode: spec.blendMode,
        strokeColorLocked: spec.strokeColorLocked,
        editLocked: spec.editLocked,
        fixedColor: spec.fixedColor,
        opacity: spec.opacity,
        visible: spec.visible,
        offsetX: spec.offsetX,
        offsetY: spec.offsetY,
        selection: spec.selection ? JSON.parse(JSON.stringify(spec.selection)) : null,
        text: spec.kind === 'text' ? spec.text : undefined,
        fill: null,
      });
      layer.ctx.save();
      layer.ctx.drawImage(entry.image, 0, 0);
      layer.ctx.restore();
      layer.currentRasterKey = spec.rasterKey;
      layers.push(layer);
    }

    if (layers.length === 0) {
      throw new Error('保存されたレイヤー構成が空です。');
    }

    manager.layers = layers;
    manager.activeLayerId = layers[Math.max(0, Math.min(snapshot.activeLayerIndex, layers.length - 1))].id;

    let maxLayerId = 0;
    for (const layer of layers) {
      const match = /^layer-(\d+)$/.exec(layer.id);
      if (match) maxLayerId = Math.max(maxLayerId, Number(match[1]));
    }
    manager._idCounter = maxLayerId;
    manager._nextLayerNumber = layers.length + 1;
    manager._nextTextNumber = layers.filter((layer) => layer.kind === 'text').length + 1;
  }

  function createTransitionCommand(tab, fromSnapshot, toSnapshot, label) {
    return {
      label: label ?? '操作',
      redo: () => rebuildManagerFromSnapshot(tab, toSnapshot),
      undo: () => rebuildManagerFromSnapshot(tab, fromSnapshot),
    };
  }

  function markHistoryDirty(tab) {
    tab.historyDirty = true;
    tab.historyRevision += 1;
    schedulePersistenceSave();
  }

  function resetTabTimeline(tab) {
    tab.stateTimeline = [captureTabSnapshot(tab)];
    tab.stateCommands = [];
    tab.timelineIndex = 0;
    markHistoryDirty(tab);
  }

  function captureHistoryAfterExecute(tab, executedCommand) {
    const currentIndex = tab.timelineIndex;

    // Executing after UNDO discards the old redo branch.
    if (currentIndex + 1 < tab.stateTimeline.length) {
      tab.stateTimeline.length = currentIndex + 1;
      tab.stateCommands.length = currentIndex;
    }

    tab.stateTimeline.push(captureTabSnapshot(tab));
    tab.stateCommands.push({ label: executedCommand?.label ?? '操作' });
    tab.timelineIndex = currentIndex + 1;

    // HistoryManager trims commands once the undo stack reaches HISTORY_LIMIT.
    // Keep the timeline aligned to that same chronological window.
    const desiredLength = tab.history.undoCount + tab.history.redoCount + 1;
    if (tab.stateTimeline.length > desiredLength) {
      const drop = tab.stateTimeline.length - desiredLength;
      tab.stateTimeline.splice(0, drop);
      tab.stateCommands.splice(0, drop);
    }
    tab.timelineIndex = tab.history.undoCount;
    markHistoryDirty(tab);
  }

  function installHistoryPersistenceHooks(tab) {
    const history = tab.history;
    const originalExecute = history.execute.bind(history);
    history.execute = (command) => {
      const executed = originalExecute(command);
      captureHistoryAfterExecute(tab, executed);
      return executed;
    };

    const originalClear = history.clear.bind(history);
    history.clear = () => {
      originalClear();
      resetTabTimeline(tab);
    };
  }

  function initializeTabPersistence(tab) {
    installHistoryPersistenceHooks(tab);
    resetTabTimeline(tab);
  }

  function afterHistoryStackChange(tab) {
    if (!persistenceEnabled || !tab.stateTimeline.length) return;
    tab.timelineIndex = tab.history.undoCount;
    markHistoryDirty(tab);
  }

  function serializeTabHistory(tab) {
    return {
      version: 1,
      tabId: tab.id,
      title: tab.title,
      width: tab.layerManager.width,
      height: tab.layerManager.height,
      editingRotation: tab.editingRotation,
      historyIndex: tab.timelineIndex,
      states: tab.stateTimeline,
      commands: tab.stateCommands.map((command) => ({ label: command.label })),
    };
  }

  function dataUrlToBytes(dataUrl) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('PNG画像データの形式が不正です。');
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }

  function pendingTabSavePayload(tab) {
    const historyRevision = tab.historyRevision;
    const historyPayload = serializeTabHistory(tab);
    const rasterPayloads = [];

    for (const key of tab.dirtyRasterKeys) {
      const entry = tab.rasterCache.get(key);
      if (!entry?.dataUrl) continue;
      rasterPayloads.push({
        key,
        entry,
        bytes: dataUrlToBytes(entry.dataUrl),
      });
    }

    return {
      tab,
      historyRevision,
      historyPayload,
      rasterPayloads,
      shouldWriteHistory: tab.historyDirty || rasterPayloads.length > 0,
    };
  }

  function schedulePersistenceSave() {
    if (!persistenceEnabled || !store || !persistenceReady) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flushStorage();
    }, 140);
  }

  function flushStorage() {
    if (!persistenceEnabled || !store || !persistenceReady) return Promise.resolve();
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }

    const job = async () => {
      try {
        const capturedSettingsRevision = settingsRevision;
        const settingsPayload = settingsDirty && ui
          ? buildSettingsRecord(await ui.captureSettingsSnapshot())
          : null;
        const tabJobs = tabs.map(pendingTabSavePayload);
        const compositeTab = activeTab;
        const compositePayload = compositeTab && tabJobs.find((job) => job.tab === compositeTab);
        const wantsComposite = compositePayload
          && (compositePayload.shouldWriteHistory || compositePayload.rasterPayloads.length > 0);
        let compositeBytes = null;
        if (wantsComposite) {
          compositeBytes = await exportPngBytes(compositeTab.layerManager);
        }

        for (const tabJob of tabJobs) {
          for (const raster of tabJob.rasterPayloads) {
            await store.writeTabImage(tabJob.tab.id, raster.key, raster.bytes);
            tabJob.tab.dirtyRasterKeys.delete(raster.key);
            raster.entry.saved = true;
            raster.entry.dataUrl = null;
          }

          if (tabJob.shouldWriteHistory) {
            await store.writeTabHistory(tabJob.tab.id, tabJob.historyPayload);
            if (tabJob.tab.historyRevision === tabJob.historyRevision) {
              tabJob.tab.historyDirty = false;
            }
          }
        }

        if (compositeBytes) {
          await store.writeTabComposite(compositeTab.id, compositeBytes);
        }

        if (settingsPayload) {
          await store.writeSettings(settingsPayload);
        }

        const manifest = {
          version: 1,
          savedAt: new Date().toISOString(),
          activeTabId: activeTab.id,
          tabs: tabs.map((tab) => ({ id: tab.id, title: tab.title })),
        };
        await store.writeManifest(manifest);
        if (settingsPayload && settingsRevision === capturedSettingsRevision) {
          settingsDirty = false;
        }
      } catch (error) {
        ui?.showToast(
          `OPFSへの保存に失敗しました。保存先「${storageDirectory}」を確認してください。`,
          { error: true },
        );
      }
    };

    saveChain = saveChain.then(job, job);
    return saveChain;
  }

  async function decodeRasterKeys(tabId, keys) {
    const images = new Map();
    await Promise.all(keys.map(async (key) => {
      const bytes = await store.readTabImage(tabId, key);
      const image = await decodeImageFile(
        new Blob([bytes], { type: 'image/png' }),
        { label: `保存画像 ${key}` },
      );
      images.set(key, image);
    }));
    return images;
  }

  async function ensureTabTimelineImages(tab) {
    const keys = rasterKeysForStates(tab.stateTimeline);
    const missing = keys.filter((key) => !tab.rasterCache.get(key)?.image);
    if (missing.length === 0) return;
    const images = await decodeRasterKeys(tab.id, missing);
    for (const [key, image] of images) {
      tab.rasterCache.set(key, { key, image, saved: true });
    }
  }

  function validateSavedHistory(saved, expectedTabId) {
    if (!saved || typeof saved !== 'object' || saved.version !== 1) {
      throw new Error('保存された編集履歴の形式が不正です。');
    }
    if (saved.tabId !== expectedTabId) {
      throw new Error('保存された編集履歴のタブIDが一致しません。');
    }

    const sizeValidation = validateCanvasSize(saved.width, saved.height);
    if (!sizeValidation.valid) {
      throw new Error(sizeValidation.error);
    }
    if (!Number.isFinite(saved.editingRotation)
      || saved.editingRotation < -180
      || saved.editingRotation > 180) {
      throw new Error('保存された編集領域の回転角度が不正です。');
    }

    if (!Array.isArray(saved.states)
      || saved.states.length < 1
      || saved.states.length > HISTORY_LIMIT + 1) {
      throw new Error('保存された履歴状態の件数が不正です。');
    }
    if (!Array.isArray(saved.commands) || saved.commands.length !== saved.states.length - 1) {
      throw new Error('保存された履歴コマンドの件数が不正です。');
    }
    if (!Number.isInteger(saved.historyIndex)
      || saved.historyIndex < 0
      || saved.historyIndex >= saved.states.length) {
      throw new Error('保存された履歴の現在位置が不正です。');
    }

    for (const command of saved.commands) {
      if (!command || typeof command.label !== 'string') {
        throw new Error('保存された履歴ラベルが不正です。');
      }
    }

    for (const state of saved.states) {
      if (!state || !Array.isArray(state.layers) || state.layers.length === 0) {
        throw new Error('保存されたレイヤー構成が不正です。');
      }
      if (!Number.isInteger(state.activeLayerIndex)
        || state.activeLayerIndex < 0
        || state.activeLayerIndex >= state.layers.length) {
        throw new Error('保存された選択レイヤーが不正です。');
      }

      for (const layerSpec of state.layers) {
        if (!layerSpec
          || typeof layerSpec.id !== 'string'
          || typeof layerSpec.name !== 'string'
          || typeof layerSpec.rasterKey !== 'string'
          || layerSpec.rasterKey.length === 0
          || (layerSpec.kind !== 'paint' && layerSpec.kind !== 'text')) {
          throw new Error('保存されたレイヤー情報が不正です。');
        }
      }
    }

    return {
      width: sizeValidation.width,
      height: sizeValidation.height,
      editingRotation: saved.editingRotation,
      historyIndex: saved.historyIndex,
      states: saved.states,
      commands: saved.commands,
    };
  }

  function buildLoadedTab(tabId, title, savedHistory, images) {
    const width = savedHistory.width;
    const height = savedHistory.height;
    const manager = new LayerManager({ width, height });

    const tab = {
      id: tabId,
      title: typeof title === 'string' && title ? title : tabId,
      layerManager: manager,
      history: new HistoryManager(HISTORY_LIMIT),
      editingRotation: savedHistory.editingRotation,
      compressed: null,
      compressedBytes: 0,
      rasterCache: new Map(),
      rasterCounter: 0,
      stateTimeline: savedHistory.states,
      stateCommands: savedHistory.commands.map((command) => ({ label: command.label })),
      timelineIndex: savedHistory.historyIndex,
      dirtyRasterKeys: new Set(),
      historyDirty: false,
      historyRevision: 0,
    };

    for (const key of rasterKeysForStates(savedHistory.states)) {
      const match = /^r(\d+)$/.exec(key);
      if (match) tab.rasterCounter = Math.max(tab.rasterCounter, Number(match[1]));
    }
    for (const [key, image] of images) {
      tab.rasterCache.set(key, { key, image, saved: true });
    }

    rebuildManagerFromSnapshot(tab, savedHistory.states[savedHistory.historyIndex]);

    const commands = savedHistory.commands;
    const undoCommands = [];
    for (let index = 1; index <= savedHistory.historyIndex; index += 1) {
      undoCommands.push(createTransitionCommand(
        tab,
        savedHistory.states[index - 1],
        savedHistory.states[index],
        commands[index - 1].label,
      ));
    }

    const redoCommands = [];
    for (let index = savedHistory.states.length - 1; index > savedHistory.historyIndex; index -= 1) {
      redoCommands.push(createTransitionCommand(
        tab,
        savedHistory.states[index - 1],
        savedHistory.states[index],
        commands[index - 1].label,
      ));
    }

    tab.history.restoreStacks(undoCommands, redoCommands);
    installHistoryPersistenceHooks(tab);
    return tab;
  }

  async function loadPersistedWorkspace() {
    try {
      store = new OpfsWorkspaceStore({ directory: storageDirectory });
      await store.open();
    } catch (error) {
      store = null;
      persistenceReady = false;
      ui?.showToast(
        `OPFS保存先「${storageDirectory}」を利用できませんでした。保存なしで続行します。`,
        { error: true },
      );
      return;
    }

    try {
      const manifest = await store.readManifest();
      if (manifest === null) {
        persistenceReady = true;
        await flushStorage();
        return;
      }

      if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.tabs)
        || manifest.tabs.length === 0 || typeof manifest.activeTabId !== 'string') {
        throw new Error('保存されたワークスペース情報が不正です。');
      }

      const settingsRecord = await store.readSettings();
      const restoredSettings = settingsRecord === null
        ? null
        : validateSettingsRecord(settingsRecord);

      cancelActiveInteractions();
      switchingTab = true;
      setStudioPointerBlocked(true);
      ui?.resetTransientState();

      const loadedTabs = [];
      try {
        for (const entry of manifest.tabs) {
          if (!entry || typeof entry.id !== 'string' || !/^tab-\d+$/.test(entry.id)) {
            throw new Error('保存されたタブIDが不正です。');
          }
          const savedHistory = validateSavedHistory(
            await store.readTabHistory(entry.id),
            entry.id,
          );
          const isActive = entry.id === manifest.activeTabId;
          const allKeys = rasterKeysForStates(savedHistory.states);
          const currentKeys = rasterKeysForStates([
            savedHistory.states[savedHistory.historyIndex],
          ]);
          const images = await decodeRasterKeys(
            entry.id,
            isActive ? allKeys : currentKeys,
          );
          const tab = buildLoadedTab(entry.id, entry.title, savedHistory, images);
          if (!isActive) compressTab(tab);
          loadedTabs.push(tab);
        }

        const restoredActive = loadedTabs.find((tab) => tab.id === manifest.activeTabId);
        if (!restoredActive) {
          throw new Error('保存されたアクティブタブが見つかりません。');
        }

        for (const oldTab of tabs) discardTabStorage(oldTab);
        tabs.splice(0, tabs.length, ...loadedTabs);
        let maxTabNumber = 0;
        for (const tab of loadedTabs) {
          const match = /^tab-(\d+)$/.exec(tab.id);
          if (match) maxTabNumber = Math.max(maxTabNumber, Number(match[1]));
        }
        tabCounter = maxTabNumber;
        applyActiveTab(restoredActive);

        if (restoredSettings) {
          suppressSettingsNotifications = true;
          try {
            ui?.applySettingsSnapshot(restoredSettings);
          } finally {
            suppressSettingsNotifications = false;
          }
          settingsDirty = false;
        } else {
          // Graceful upgrade path for a workspace created before settings.json
          // existed: keep profile defaults and persist them immediately.
          settingsDirty = true;
          settingsRevision += 1;
        }

        if (saveTimer !== null) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
      } catch (error) {
        for (const tab of loadedTabs) discardTabStorage(tab);
        throw error;
      } finally {
        switchingTab = false;
        setStudioPointerBlocked(false);
      }

      persistenceReady = true;
      if (!restoredSettings) await flushStorage();
      ui?.showToast(`OPFSから画像と編集履歴を復元しました（${loadedTabs.length}タブ）`);
      ui?.refreshAll();
      renderer.requestComposite();
    } catch (error) {
      store = null;
      persistenceReady = false;
      ui?.showToast(
        `OPFSの保存データを読み込めませんでした。保存先「${storageDirectory}」を確認してください。`,
        { error: true },
      );
    }
  }

  /* ------------------------------------------------------------------ */
  /* Backup files: settings/presets plus the complete OPFS workspace.    */

  const BACKUP_FILENAME = 'canvas-studio-backup.json';

  function isPngSignature(bytes) {
    return bytes.length >= 8
      && bytes[0] === 0x89
      && bytes[1] === 0x50
      && bytes[2] === 0x4e
      && bytes[3] === 0x47
      && bytes[4] === 0x0d
      && bytes[5] === 0x0a
      && bytes[6] === 0x1a
      && bytes[7] === 0x0a;
  }

  function decodeBackupPng(base64, label) {
    let bytes;
    try {
      bytes = base64ToBytes(base64);
    } catch {
      throw new Error(`${label} の画像データが不正です。`);
    }
    if (!isPngSignature(bytes)) {
      throw new Error(`${label} の画像データがPNGではありません。`);
    }
    return bytes;
  }

  function validateBackupDocument(rawBackup) {
    if (rawBackup === null || typeof rawBackup !== 'object') {
      throw new Error('バックアップファイルの形式が不正です。');
    }
    if (rawBackup.format !== BACKUP_FORMAT || rawBackup.version !== BACKUP_VERSION) {
      throw new Error('バックアップファイルの形式またはバージョンが不正です。');
    }

    let settings;
    try {
      settings = normalizeSettings(rawBackup.settings, { strict: true });
    } catch {
      throw new Error('バックアップの設定情報が不正です。');
    }
    const workspace = rawBackup.workspace;
    if (workspace === null || typeof workspace !== 'object') {
      throw new Error('バックアップにワークスペース情報がありません。');
    }

    const manifest = workspace.manifest;
    if (
      manifest === null
      || typeof manifest !== 'object'
      || manifest.version !== 1
      || !Array.isArray(manifest.tabs)
      || manifest.tabs.length < 1
      || manifest.tabs.length > MAX_TAB_COUNT
      || typeof manifest.activeTabId !== 'string'
    ) {
      throw new Error('バックアップのタブ情報が不正です。');
    }

    const tabIds = new Set();
    for (const entry of manifest.tabs) {
      if (
        entry === null
        || typeof entry !== 'object'
        || typeof entry.id !== 'string'
        || !/^tab-\d+$/.test(entry.id)
        || typeof entry.title !== 'string'
      ) {
        throw new Error('バックアップのタブIDまたはタイトルが不正です。');
      }
      if (tabIds.has(entry.id)) {
        throw new Error(`バックアップに同じタブID ${entry.id} が複数あります。`);
      }
      tabIds.add(entry.id);
    }
    if (!tabIds.has(manifest.activeTabId)) {
      throw new Error('バックアップのアクティブタブが見つかりません。');
    }

    if (
      !Array.isArray(workspace.histories)
      || workspace.histories.length !== manifest.tabs.length
    ) {
      throw new Error('バックアップの編集履歴一覧が不正です。');
    }
    const histories = new Map();
    for (const entry of workspace.histories) {
      if (
        entry === null
        || typeof entry !== 'object'
        || typeof entry.tabId !== 'string'
        || !tabIds.has(entry.tabId)
      ) {
        throw new Error('バックアップの履歴タブIDが不正です。');
      }
      if (histories.has(entry.tabId)) {
        throw new Error(`バックアップに同じ履歴 ${entry.tabId} が複数あります。`);
      }
      histories.set(entry.tabId, {
        raw: entry.history,
        validated: validateSavedHistory(entry.history, entry.tabId),
      });
    }

    if (!Array.isArray(workspace.images) || !Array.isArray(workspace.composites)) {
      throw new Error('バックアップの画像一覧が不正です。');
    }

    const images = [];
    const imageKeysByTab = new Map();
    for (const entry of workspace.images) {
      if (
        entry === null
        || typeof entry !== 'object'
        || typeof entry.tabId !== 'string'
        || !tabIds.has(entry.tabId)
        || typeof entry.key !== 'string'
        || !/^r\d+$/.test(entry.key)
        || typeof entry.base64 !== 'string'
      ) {
        throw new Error('バックアップのレイヤー画像情報が不正です。');
      }
      const existing = imageKeysByTab.get(entry.tabId) ?? new Set();
      if (existing.has(entry.key)) {
        throw new Error(`バックアップに同じ画像 ${entry.tabId}/${entry.key} が複数あります。`);
      }
      const bytes = decodeBackupPng(entry.base64, `バックアップ画像 ${entry.tabId}/${entry.key}`);
      existing.add(entry.key);
      imageKeysByTab.set(entry.tabId, existing);
      images.push({ tabId: entry.tabId, key: entry.key, bytes });
    }

    for (const tabId of tabIds) {
      const historyEntry = histories.get(tabId);
      if (!historyEntry) throw new Error(`バックアップにタブ ${tabId} の履歴がありません。`);
      const requiredKeys = rasterKeysForStates(historyEntry.validated.states);
      const storedKeys = imageKeysByTab.get(tabId) ?? new Set();
      for (const key of requiredKeys) {
        if (!storedKeys.has(key)) {
          throw new Error(`バックアップにタブ ${tabId} の画像 ${key} がありません。`);
        }
      }
    }

    const composites = [];
    const compositeTabs = new Set();
    for (const entry of workspace.composites) {
      if (
        entry === null
        || typeof entry !== 'object'
        || typeof entry.tabId !== 'string'
        || !tabIds.has(entry.tabId)
        || typeof entry.base64 !== 'string'
      ) {
        throw new Error('バックアップの合成画像情報が不正です。');
      }
      if (compositeTabs.has(entry.tabId)) {
        throw new Error(`バックアップに同じ合成画像 ${entry.tabId} が複数あります。`);
      }
      compositeTabs.add(entry.tabId);
      composites.push({
        tabId: entry.tabId,
        bytes: decodeBackupPng(entry.base64, `バックアップ合成画像 ${entry.tabId}`),
      });
    }

    return { settings, manifest, histories, images, composites };
  }

  function downloadBackupBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportBackupFile() {
    if (!persistenceEnabled || !store || !persistenceReady) {
      throw new Error('OPFS保存が利用できないためバックアップファイルを保存できません。');
    }

    await flushStorage();

    const manifest = await store.readManifest();
    if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.tabs) || manifest.tabs.length === 0) {
      throw new Error('バックアップ対象のワークスペースがありません。');
    }
    const settingsRecord = await store.readSettings();
    if (!settingsRecord) {
      throw new Error('バックアップ対象の設定が保存されていません。');
    }
    const settings = validateSettingsRecord(settingsRecord);

    const histories = [];
    const images = [];
    const composites = [];

    for (const entry of manifest.tabs) {
      if (!entry || typeof entry.id !== 'string' || !/^tab-\d+$/.test(entry.id)) {
        throw new Error('保存されたタブIDが不正です。');
      }
      const history = await store.readTabHistory(entry.id);
      const validatedHistory = validateSavedHistory(history, entry.id);
      histories.push({ tabId: entry.id, history });

      for (const key of rasterKeysForStates(validatedHistory.states)) {
        const bytes = await store.readTabImage(entry.id, key);
        images.push({ tabId: entry.id, key, base64: bytesToBase64(bytes) });
      }

      try {
        const compositeBytes = await store.readTabComposite(entry.id);
        composites.push({ tabId: entry.id, base64: bytesToBase64(compositeBytes) });
      } catch (error) {
        if (error?.name !== 'NotFoundError' && error?.code !== 'ENOENT') throw error;
      }
    }

    const backup = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      settings,
      workspace: {
        manifest,
        histories,
        images,
        composites,
      },
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    downloadBackupBlob(blob, BACKUP_FILENAME);
    return { filename: BACKUP_FILENAME };
  }

  async function importBackupFile(request) {
    const file = request && typeof request === 'object' && 'file' in request
      ? request.file
      : request;
    if (!persistenceEnabled || !store || !persistenceReady) {
      throw new Error('OPFS保存が利用できないためバックアップファイルを読み込めません。');
    }
    if (!file || typeof file.text !== 'function') {
      throw new Error('バックアップファイルを選択してください。');
    }

    let rawBackup;
    try {
      rawBackup = JSON.parse(await file.text());
    } catch {
      throw new Error('バックアップファイルをJSONとして読み込めませんでした。');
    }
    const backup = validateBackupDocument(rawBackup);

    // Commit any pending current edits first so an in-flight save cannot race
    // with the workspace files being replaced by the backup.
    await flushStorage();

    const previousManifest = await store.readManifest();
    const backupTabIds = new Set(backup.manifest.tabs.map((entry) => entry.id));
    if (previousManifest && Array.isArray(previousManifest.tabs)) {
      for (const entry of previousManifest.tabs) {
        if (entry && typeof entry.id === 'string' && !backupTabIds.has(entry.id)) {
          await store.removeTab(entry.id);
        }
      }
    }

    for (const image of backup.images) {
      await store.writeTabImage(image.tabId, image.key, image.bytes);
    }
    for (const composite of backup.composites) {
      await store.writeTabComposite(composite.tabId, composite.bytes);
    }
    for (const [tabId, historyEntry] of backup.histories) {
      await store.writeTabHistory(tabId, historyEntry.raw);
    }
    await store.writeSettings(buildSettingsRecord(backup.settings));
    await store.writeManifest(backup.manifest);

    await loadPersistedWorkspace();
    if (!persistenceReady) {
      throw new Error('バックアップの画像・履歴を復元できませんでした。');
    }

    return { message: `バックアップを読み込みました（${backup.manifest.tabs.length}タブ）` };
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
    layerMoveEngine.layerManager = tab.layerManager;
    layerMoveEngine.history = tab.history;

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
    if (
      engine?.isDrawing()
      || selectionEngine?.isSelecting()
      || textEngine?.isMoving()
      || layerMoveEngine?.isMoving()
    ) {
      ui?.showToast('描画・範囲選択・テキスト移動・レイヤー移動中は元に戻せません。操作を終えてから実行してください。');
      return;
    }

    const command = activeTab.history.undo();
    if (!command) return;

    afterHistoryStackChange(activeTab);
    renderer.requestComposite();
    ui?.refreshHistory();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  function redo() {
    if (switchingTab) return;
    if (
      engine?.isDrawing()
      || selectionEngine?.isSelecting()
      || textEngine?.isMoving()
      || layerMoveEngine?.isMoving()
    ) {
      ui?.showToast('描画・範囲選択・テキスト移動・レイヤー移動中はやり直せません。操作を終えてから実行してください。');
      return;
    }

    const command = activeTab.history.redo();
    if (!command) return;

    afterHistoryStackChange(activeTab);
    renderer.requestComposite();
    ui?.refreshHistory();
    ui?.refreshLayers();
    ui?.refreshTools();
  }

  /**
   * Replace the active tab's document with a new blank canvas. Other tabs are
   * untouched. History, strokes, and layers of this tab reset together.
   */
  function readInitialImageFile(file) {
    return decodeImageFile(file, { label: '初期読み込み画像' });
  }

  /**
   * Import a decoded image into the active tab, recording one UNDO/REDO command.
   * Destination modes:
   * - `new-layer`: create a transparent paint layer above the active layer and
   *   place the image there.
   * - `active-overlay`: draw the image over the selected paint layer's existing
   *   pixels, keeping them underneath.
   * - `active-replace`: replace the selected paint layer's pixels with the image.
   *
   * Decoding and placement validation happen before the layer stack, pixels, or
   * history are mutated, so failures keep the current drawing intact.
   *
   * @param {{ file: Blob, target?: 'new-layer' | 'active-overlay' | 'active-replace' }} request
   * @returns {Promise<{ target: string, layerName: string, message: string, placement: object }>}
   */
  async function importImage(request) {
    if (switchingTab) {
      throw new Error('タブを切り替えています。操作が完了してから画像を読み込んでください。');
    }

    const file = request?.file;
    const target = request?.target ?? 'new-layer';
    if (!['new-layer', 'active-overlay', 'active-replace'].includes(target)) {
      throw new TypeError('画像の読み込み先が不正です。');
    }

    const image = await decodeImageFile(file, { label: '画像ファイル' });
    const manager = activeTab.layerManager;
    const active = manager.getActiveLayer();
    const naturalWidth = image.naturalWidth || image.width;
    const naturalHeight = image.naturalHeight || image.height;

    if (target !== 'new-layer') {
      if (!active) {
        throw new Error('画像を読み込むレイヤーがありません。');
      }
      if (active.kind !== 'paint') {
        throw new Error('テキストレイヤーには画像を読み込めません。描画レイヤーを選択してください。');
      }
      if (active.editLocked) {
        throw new Error('編集ロック中のレイヤーには画像を読み込めません。ロックを解除してください。');
      }

      const placement = calculateImagePlacement(
        { width: active.width, height: active.height },
        naturalWidth,
        naturalHeight,
        { offsetX: active.offsetX, offsetY: active.offsetY },
      );
      if (!placement) {
        throw new Error('画像ファイルを読み込めませんでした。');
      }

      const snapshot = active.ctx.getImageData(0, 0, manager.width, manager.height);
      const fileName = file.name || '画像';
      const placementInfo = placement;

      cancelActiveInteractions();
      activeTab.history.execute({
        label: target === 'active-overlay'
          ? `画像を読み込む（重ねる）: ${fileName} → ${active.name}`
          : `画像を読み込む（置き換え）: ${fileName} → ${active.name}`,
        redo: () => {
          active.ctx.putImageData(snapshot, 0, 0);
          active.markRasterChanged();
          if (target === 'active-replace') active.clear();
          drawImageOnLayer(active, image);
        },
        undo: () => {
          active.ctx.putImageData(snapshot, 0, 0);
          active.markRasterChanged();
        },
      });
      renderer.requestComposite();

      return {
        target,
        layerName: active.name,
        placement: placementInfo,
        message: target === 'active-overlay'
          ? `画像「${fileName}」をレイヤー「${active.name}」へ重ねました（${placementInfo.drawWidth} × ${placementInfo.drawHeight} px）`
          : `画像「${fileName}」でレイヤー「${active.name}」を置き換えました（${placementInfo.drawWidth} × ${placementInfo.drawHeight} px）`,
      };
    }

    const activeBefore = manager.activeLayerId;
    const activeIndex = manager.getActiveIndex();
    const insertIndex = activeIndex >= 0 ? activeIndex + 1 : manager.layers.length;
    const layerName = layerNameFromFilename(file.name);
    const layer = manager.createLayer(layerName);
    const placement = drawImageOnLayer(layer, image);
    if (!placement) {
      throw new Error('画像ファイルを読み込めませんでした。');
    }

    cancelActiveInteractions();
    activeTab.history.execute({
      label: `画像を読み込む: ${file.name || layerName}`,
      redo: () => {
        manager.insertLayer(layer, insertIndex);
        manager.selectLayer(layer.id);
      },
      undo: () => {
        manager.removeLayer(layer.id);
        if (activeBefore && manager.getLayer(activeBefore)) {
          manager.selectLayer(activeBefore);
        }
      },
    });
    renderer.requestComposite();

    return {
      target,
      layerName: layer.name,
      placement,
      message: `画像「${file.name || layer.name}」を新しいレイヤー「${layer.name}」へ読み込みました（${placement.drawWidth} × ${placement.drawHeight} px）`,
    };
  }

  /**
   * Replace the active tab's document with a new blank canvas. Other tabs are
   * untouched. History, strokes, and layers of this tab reset together. A
   * preset can specify the canvas size, layer order/blend/edit-lock/fixed
   * color, and optional initial images.
   */
  async function createDocument(request) {
    if (switchingTab) return;
    const isPlainSize = request && Number.isFinite(request.width) && Number.isFinite(request.height)
      && !Array.isArray(request.layers);
    const size = isPlainSize
      ? { width: request.width, height: request.height }
      : { width: request.width, height: request.height };
    const rawLayers = Array.isArray(request?.layers) && request.layers.length > 0
      ? request.layers
      : [{
        name: DEFAULT_LAYER_NAME,
        blendMode: 'normal',
        editLocked: false,
        strokeColorLocked: false,
        fixedColor: DEFAULT_LAYER_FIXED_COLOR,
        fill: '#ffffff',
      }];

    // Decode all initial images before mutating the current drawing, so a bad
    // file leaves the existing canvas intact.
    const initialImages = await Promise.all(
      rawLayers.map((spec) =>
        spec.initialImageFile ? readInitialImageFile(spec.initialImageFile) : Promise.resolve(null),
      ),
    );

    cancelActiveInteractions();
    activeTab.layerManager.width = size.width;
    activeTab.layerManager.height = size.height;
    activeTab.layerManager.applyProfile(rawLayers);
    initialImages.forEach((image, index) => {
      if (image) drawImageOnLayer(activeTab.layerManager.layers[index], image);
    });
    activeTab.history.clear();
    activeTab.editingRotation = 0;
    markHistoryDirty(activeTab);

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
      schedulePersistenceSave();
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
      await ensureTabTimelineImages(target);
      await restoreTab(target);
      applyActiveTab(target);
      schedulePersistenceSave();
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

  async function removePersistedTab(tabId) {
    if (!persistenceEnabled || !store || !persistenceReady) return;
    try {
      await store.removeTab(tabId);
    } catch (error) {
      ui?.showToast(
        `OPFSに保存されたタブ「${tabId}」を削除できませんでした。`,
        { error: true },
      );
    }
    schedulePersistenceSave();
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
      await removePersistedTab(target.id);
      ui.refreshAll();
      return;
    }

    cancelActiveInteractions();
    switchingTab = true;
    setStudioPointerBlocked(true);
    ui.resetTransientState();
    discardTabStorage(target);
    tabs.splice(index, 1);
    await removePersistedTab(target.id);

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
      importImage,
      setEditingRotation: (angle) => {
        activeTab.editingRotation = angle;
        viewRotation?.setAngle(angle);
        markHistoryDirty(activeTab);
      },
      activeLayerChanged: () => {
        if (!persistenceEnabled) return;
        const snapshot = currentSnapshot(activeTab);
        if (snapshot) snapshot.activeLayerIndex = activeTab.layerManager.getActiveIndex();
        markHistoryDirty(activeTab);
      },
      refreshViewRotation: () => {
        viewRotation?.refresh();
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
      settingsChanged: () => {
        if (!persistenceEnabled || suppressSettingsNotifications) return;
        settingsDirty = true;
        settingsRevision += 1;
        schedulePersistenceSave();
      },
      exportBackup: persistenceEnabled ? exportBackupFile : undefined,
      importBackup: persistenceEnabled ? importBackupFile : undefined,
    },
  });

  const floatingLayer = root.getElementById?.('floating-layer') ?? root.querySelector('#floating-layer');
  const floatingWindows = floatingLayer
    ? new FloatingWindowManager({ layer: floatingLayer })
    : null;

  ui.setTool(config.profile.tool);
  ui.setBrushPresets(config.profile.brushPresets);
  ui.setEraserPresets(config.profile.eraserPresets);
  ui.setBrushSize(config.profile.brushSize);
  ui.setZoom(config.profile.zoom);
  ui.setColorBoundary(config.profile.colorBoundary);
  ui.setCustomTones(config.profile.customTones);
  ui.setTone(config.profile.tone, config.profile.toneSelected);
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

  layerMoveEngine = new LayerMoveEngine({
    canvas,
    layerManager: activeTab.layerManager,
    renderer,
    history: activeTab.history,
    getTool: () => ui.getTool(),
    mapPointer: viewRotation
      ? (event) => viewRotation.toDocumentPoint(event)
      : undefined,
    onMove: (info) => {
      if (info.x !== null && info.y !== null) {
        ui?.updateTextPositionFields({ layerId: info.layerId, x: info.x, y: info.y });
      }
    },
    onCommit: () => {
      ui?.refreshHistory();
      ui?.refreshLayers();
      ui?.refreshTools();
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

  function isLayerMoveEditingTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (target.closest('input, textarea, select')) return true;
    if (target.closest('[contenteditable="true"]')) return true;
    // The minimap visible-area rectangle handles its own arrow keys.
    if (target.closest('#minimap-viewport')) return true;
    return false;
  }

  // In an embedded instance the listener sits inside the shadow tree, so it
  // sees the real input target and only responds to this widget's shortcuts.
  const keydownTarget = options.keydownTarget
    ?? (root instanceof ShadowRoot ? root.querySelector('.studio-root') ?? host : host);

  const keydownHandler = (event) => {
    const arrowDeltas = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };

    // Arrow keys translate the active layer while layer-move mode is selected.
    if (
      arrowDeltas[event.key]
      && !event.metaKey
      && !event.ctrlKey
      && !event.altKey
      && ui?.currentTool === 'layer-move'
    ) {
      if (ui?.elements.dialog?.open
        || ui?.elements.presetDialog?.open
        || ui?.elements.toneCustomDialog?.open
        || ui?.elements.layerSettingsDialog?.open) {
        return;
      }
      if (isLayerMoveEditingTarget(event.target)) return;

      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      const [deltaX, deltaY] = arrowDeltas[event.key];
      layerMoveEngine?.moveActiveLayerBy(deltaX * step, deltaY * step);
      return;
    }

    const modifier = event.metaKey || event.ctrlKey;
    if (!modifier || event.altKey) return;

    // Let native text-edit undo/redo work inside input fields.
    if (isTextEditingTarget(event.target)) return;

    // Do not run document history commands while a modal dialog is open.
    if (ui?.elements.dialog?.open || ui?.elements.layerSettingsDialog?.open) return;

    const key = event.key.toLowerCase();

    // Zoom in/out/reset shortcuts use the same modifier as the history keys.
    if (key === '+' || key === '=') {
      event.preventDefault();
      ui?.zoomBy(10);
      return;
    }
    if (key === '-' || key === '_') {
      event.preventDefault();
      ui?.zoomBy(-10);
      return;
    }
    if (key === '0') {
      event.preventDefault();
      ui?.zoomReset();
      return;
    }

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

  const storageReady = persistenceEnabled
    ? loadPersistedWorkspace()
    : Promise.resolve();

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
        editLocked: layer.editLocked,
        fixedColor: layer.fixedColor,
        opacity: layer.opacity,
        visible: layer.visible,
        offsetX: layer.offsetX,
        offsetY: layer.offsetY,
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
      tone: { ...ui.tone },
      toneSelected: ui.toneSelected,
      customTones: ui.customTones.map((customTone) => ({ ...customTone })),
      brushSize: ui.brushSize,
      brushPresets: ui.brushPresets.map((preset) => ({ ...preset })),
      eraserPresets: ui.eraserPresets.map((preset) => ({ ...preset })),
      zoom: ui.getZoom(),
      colorBoundary: ui.colorBoundary,
      tool: ui.currentTool,
    };
  }

  function destroy() {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    store = null;
    persistenceReady = false;
    keydownTarget.removeEventListener('keydown', keydownHandler);
    engine?.cancelStroke();
    selectionEngine?.cancelSelection();
    textEngine?.cancelMove();
    renderer.destroy();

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
    layerMoveEngine,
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
    storageReady,
    storageDirectory: persistenceEnabled ? storageDirectory : null,
    flushStorage,
    destroy,
  };
}
