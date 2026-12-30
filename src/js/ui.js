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
  DEFAULT_LAYER_FIXED_COLOR,
  LAYER_BLEND_MODES,
  MAX_BRUSH_SIZE,
  MIN_BRUSH_SIZE,
  normalizeHexColor,
  validateCanvasSize,
} from './config.js';
import { ColorPalette } from './palette.js';
import {
  DEFAULT_CUSTOM_TONE,
  DEFAULT_TONE,
  TONE_CUSTOM_PATTERN,
  TONE_PATTERN_TYPES,
  createTonePreviewCanvas,
  normalizeCustomTone,
  normalizeTone,
  renderTonePreviewCanvas,
  tonePatternLabel,
  toneSummaryLabel,
} from './tone.js';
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
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, ZoomViewport } from './zoom.js';
import { blobToDataUrl, dataUrlToBlob } from './encoding.js';
import { normalizeSettings } from './settings.js';
import {
  clonePresets,
  defaultBrushPresets,
  defaultEraserPresets,
  findActivePresetIndex,
  normalizeBrushPresets,
  normalizeEraserPresets,
  normalizePresetList,
} from './presets.js';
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

const SETTINGS_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 7h9"/>
    <circle cx="16" cy="7" r="3"/>
    <path d="M4 17h9"/>
    <circle cx="16" cy="17" r="3"/>
  </svg>`;

function sameCustomTone(left, right) {
  return left.name === right.name
    && left.dotSize === right.dotSize
    && left.spacing === right.spacing
    && left.gradientStart === right.gradientStart
    && left.gradientEnd === right.gradientEnd
    && left.gradientAngle === right.gradientAngle;
}

function customToneRuleSummary(custom) {
  return `${custom.name} (ドット ${custom.dotSize}px / 間隔 ${custom.spacing}px / `
    + `グラデーション ${custom.gradientStart}%→${custom.gradientEnd}%・${custom.gradientAngle}°)`;
}

const NEW_CANVAS_SIZE_PRESETS = [
  { width: 1024, height: 1024, label: '1024 × 1024' },
  { width: 1920, height: 1080, label: '1920 × 1080' },
  { width: 1080, height: 1920, label: '1080 × 1920' },
  { width: 2480, height: 3508, label: '2480 × 3508' },
];
const MAX_NEW_LAYER_NAME_LENGTH = 40;

function defaultNewCanvasLayers() {
  return [{
    name: '背景',
    blendMode: 'normal',
    editLocked: false,
    strokeColorLocked: false,
    fixedColor: DEFAULT_LAYER_FIXED_COLOR,
    fill: '#ffffff',
    imageFile: null,
    imageName: '',
  }];
}

function cloneNewCanvasLayers(layers) {
  return layers.map((layer) => ({ ...layer }));
}

function formatImageFileSize(bytes) {
  const numeric = Number(bytes);
  if (!Number.isFinite(numeric) || numeric < 0) return '';
  if (numeric < 1024) return `${numeric} B`;
  const kilobytes = numeric / 1024;
  if (kilobytes < 1024) return `${kilobytes.toFixed(1)} KB`;
  const megabytes = kilobytes / 1024;
  if (megabytes < 1024) return `${megabytes.toFixed(1)} MB`;
  return `${(megabytes / 1024).toFixed(2)} GB`;
}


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
   *     newCanvas: (preset: {
   *       width: number,
   *       height: number,
   *       layers: Array<object>,
   *       presetLayers?: Array<object>
   *     }) => Promise<void> | void,
   *     importImage: (request: {
   *       file: Blob,
   *       target: 'new-layer' | 'active-overlay' | 'active-replace'
   *     }) => Promise<{ message?: string }> | { message?: string },
   *     activeLayerChanged?: () => void,
   *     settingsChanged?: () => void,
   *     exportBackup?: () => Promise<{ filename?: string }>,
   *     importBackup?: (request: { file: Blob }) => Promise<{ message?: string }>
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
    this.brushPresets = defaultBrushPresets();
    this.eraserPresets = defaultEraserPresets();
    /** Saved layer preset list shown top-to-bottom in the new-canvas dialog. */
    this.newCanvasPresetLayers = defaultNewCanvasLayers();
    this._newCanvasDraftLayers = null;
    this._presetDialogTool = 'brush';
    this._presetDialogDraft = { brush: clonePresets(this.brushPresets), eraser: clonePresets(this.eraserPresets) };
    this.colorBoundary = DEFAULT_COLOR_BOUNDARY;
    /** Currently configured two-color screen-tone style. */
    this.tone = normalizeTone(DEFAULT_TONE);
    /** True when the palette's selected stroke style is the screen tone. */
    this.toneSelected = false;
    /** User-defined dot-grid tones listed as extra palette swatches. */
    this.customTones = [];
    this.selectionRotationAngle = 90;
    this.editingRotation = 0;

    this._pendingCanvas = null;
    this._layerSettingsLayerId = null;
    this._toastTimer = null;

    this.elements = {
      canvasWidth: byId(this.root, 'canvas-width'),
      canvasHeight: byId(this.root, 'canvas-height'),
      newCanvasBtn: byId(this.root, 'new-canvas-btn'),
      exportBtn: byId(this.root, 'export-btn'),
      exportPsdBtn: byId(this.root, 'export-psd-btn'),
      imageImportBtn: byId(this.root, 'image-import-btn'),
      backupDownloadBtn: byId(this.root, 'backup-download-btn'),
      backupUploadBtn: byId(this.root, 'backup-upload-btn'),
      backupFileInput: byId(this.root, 'backup-file-input'),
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
      tonePatternGrid: byId(this.root, 'tone-pattern-grid'),
      toneCurrentLabel: byId(this.root, 'tone-current-label'),
      toneForeground: byId(this.root, 'tone-foreground'),
      toneForegroundLabel: byId(this.root, 'tone-foreground-label'),
      toneBackground: byId(this.root, 'tone-background'),
      toneBackgroundLabel: byId(this.root, 'tone-background-label'),
      toneDensity: byId(this.root, 'tone-density'),
      toneDensityLabel: byId(this.root, 'tone-density-label'),
      toneDensityOutput: byId(this.root, 'tone-density-output'),
      toneCustomOpen: byId(this.root, 'tone-custom-open'),
      toneCustomDialog: byId(this.root, 'tone-custom-dialog'),
      toneCustomName: byId(this.root, 'tone-custom-name'),
      toneCustomDotSize: byId(this.root, 'tone-custom-dot-size'),
      toneCustomDotSizeOutput: byId(this.root, 'tone-custom-dot-size-output'),
      toneCustomSpacing: byId(this.root, 'tone-custom-spacing'),
      toneCustomSpacingOutput: byId(this.root, 'tone-custom-spacing-output'),
      toneCustomGradientStart: byId(this.root, 'tone-custom-gradient-start'),
      toneCustomGradientStartOutput: byId(this.root, 'tone-custom-gradient-start-output'),
      toneCustomGradientEnd: byId(this.root, 'tone-custom-gradient-end'),
      toneCustomGradientEndOutput: byId(this.root, 'tone-custom-gradient-end-output'),
      toneCustomGradientAngle: byId(this.root, 'tone-custom-gradient-angle'),
      toneCustomGradientAngleOutput: byId(this.root, 'tone-custom-gradient-angle-output'),
      toneCustomPreview: byId(this.root, 'tone-custom-preview'),
      toneCustomCancel: byId(this.root, 'tone-custom-cancel'),
      toneCustomAdd: byId(this.root, 'tone-custom-add'),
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
      layerMoveModeBtn: byId(this.root, 'layer-move-mode-btn'),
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
      zoomSlider: byId(this.root, 'zoom-slider'),
      zoomOutput: byId(this.root, 'zoom-output'),
      zoomOutBtn: byId(this.root, 'zoom-out-btn'),
      zoomInBtn: byId(this.root, 'zoom-in-btn'),
      zoomResetBtn: byId(this.root, 'zoom-reset-btn'),
      canvasViewport: byId(this.root, 'canvas-viewport'),
      canvasScrollContent: byId(this.root, 'canvas-scroll-content'),
      canvas: byId(this.root, 'canvas'),
      minimapCanvas: byId(this.root, 'minimap-canvas'),
      minimapStage: byId(this.root, 'minimap-stage'),
      minimapViewport: byId(this.root, 'minimap-viewport'),
      layerSettingsDialog: byId(this.root, 'layer-settings-dialog'),
      layerSettingsTitle: byId(this.root, 'layer-settings-title'),
      layerSettingsDescription: byId(this.root, 'layer-settings-description'),
      layerSettingsKind: byId(this.root, 'layer-settings-kind'),
      layerSettingsTarget: byId(this.root, 'layer-settings-target'),
      layerSettingsName: byId(this.root, 'layer-settings-name'),
      layerSettingsBlend: byId(this.root, 'layer-settings-blend'),
      layerSettingsOpacity: byId(this.root, 'layer-settings-opacity'),
      layerSettingsOpacityOutput: byId(this.root, 'layer-settings-opacity-output'),
      layerSettingsTransparency: byId(this.root, 'layer-settings-transparency'),
      layerSettingsEditLock: byId(this.root, 'layer-settings-edit-lock'),
      layerSettingsPaintFields: byId(this.root, 'layer-settings-paint-fields'),
      layerSettingsColorLock: byId(this.root, 'layer-settings-color-lock'),
      layerSettingsFixedColor: byId(this.root, 'layer-settings-fixed-color'),
      layerSettingsCancel: byId(this.root, 'layer-settings-cancel'),
      layerSettingsSave: byId(this.root, 'layer-settings-save'),
      presetEditBtn: byId(this.root, 'preset-edit-btn'),
      presetDialog: byId(this.root, 'preset-dialog'),
      presetTabBrush: byId(this.root, 'preset-tab-brush'),
      presetTabEraser: byId(this.root, 'preset-tab-eraser'),
      presetSettingList: byId(this.root, 'preset-setting-list'),
      presetCancel: byId(this.root, 'preset-cancel'),
      presetSave: byId(this.root, 'preset-save'),
      newSizePresets: byId(this.root, 'new-size-presets'),
      newCanvasWidth: byId(this.root, 'new-canvas-width'),
      newCanvasHeight: byId(this.root, 'new-canvas-height'),
      newPresetLayerList: byId(this.root, 'new-preset-layer-list'),
      newPresetAddLayer: byId(this.root, 'new-preset-add-layer'),
      newPresetReset: byId(this.root, 'new-preset-reset'),
      toast: byId(this.root, 'toast'),
      dialog: byId(this.root, 'new-canvas-dialog'),
      dialogDescription: byId(this.root, 'dialog-description'),
      dialogCancel: byId(this.root, 'dialog-cancel'),
      dialogConfirm: byId(this.root, 'dialog-confirm'),
      imageDialog: byId(this.root, 'image-import-dialog'),
      imageFileInput: byId(this.root, 'image-import-file'),
      imageMeta: byId(this.root, 'image-import-meta'),
      imageTarget: byId(this.root, 'image-import-target'),
      imageHint: byId(this.root, 'image-import-hint'),
      imageCancel: byId(this.root, 'image-import-cancel'),
      imageConfirm: byId(this.root, 'image-import-confirm'),
    };

    if (
      typeof this.callbacks.exportBackup !== 'function'
      || typeof this.callbacks.importBackup !== 'function'
    ) {
      this.elements.backupDownloadBtn.hidden = true;
      this.elements.backupUploadBtn.hidden = true;
      this.elements.backupFileInput.hidden = true;
    }

    this.zoom = new ZoomViewport({
      canvas: this.elements.canvas,
      viewport: this.elements.canvasViewport,
      content: this.elements.canvasScrollContent,
      getDocumentSize: () => ({
        width: this.layerManager.width,
        height: this.layerManager.height,
      }),
    });
    this.zoom.onChange = (info) => this._handleZoomChange(info);

    this._bindEvents();
    this.refreshAll();
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  /** Style object consumed by StrokeEngine for each new stroke. */
  getStyle() {
    const activeLayer = this.layerManager.getActiveLayer();

    if (activeLayer?.strokeColorLocked) {
      // The per-layer fixed color remains a solid color and overrides tones.
      return {
        color: activeLayer.fixedColor,
        tone: null,
        width: this.brushSize,
        tool: this.currentTool,
      };
    }

    if (this.toneSelected) {
      return {
        color: this.tone.foreground,
        tone: this.tone,
        width: this.brushSize,
        tool: this.currentTool,
      };
    }

    return {
      color: this.palette.selectedColor,
      tone: null,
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

  /**
   * Activate a drawing/selection tool or the layer-unit movement mode.
   * Switching to brush/eraser/lasso/color-select exits layer-move mode.
   */
  setTool(tool) {
    if (
      tool !== 'brush'
      && tool !== 'eraser'
      && tool !== 'lasso'
      && tool !== 'color-select'
      && tool !== 'layer-move'
    ) {
      return;
    }
    this.currentTool = tool;
    this.refreshTools();
    this._notifySettingsChanged();
  }

  /** Programmatically set the brush diameter in pixels. */
  setBrushSize(value) {
    this.brushSize = clampBrushSize(value);
    this.refreshTools();
    this._notifySettingsChanged();
  }

  /** Programmatically replace the five brush presets. */
  setBrushPresets(rawPresets) {
    this.brushPresets = normalizeBrushPresets(rawPresets);
    this.refreshTools();
    this._notifySettingsChanged();
  }

  /** Programmatically replace the five eraser presets. */
  setEraserPresets(rawPresets) {
    this.eraserPresets = normalizeEraserPresets(rawPresets);
    this.refreshTools();
    this._notifySettingsChanged();
  }

  /** Programmatically set the view zoom (50..400%). */
  setZoom(value) {
    const zoom = this.zoom.setZoom(value);
    this._notifySettingsChanged();
    return zoom;
  }

  /** Return the current view zoom percentage. */
  getZoom() {
    return this.zoom.getZoom();
  }

  zoomBy(delta) {
    return this.zoom.zoomBy(delta);
  }

  zoomReset() {
    return this.zoom.resetZoom();
  }

  /**
   * Capture palette, tone, custom tones, presets, tool settings, zoom, rotation
   * angle, and the last confirmed new-canvas layer preset as one normalized
   * snapshot for OPFS/backup persistence.
   */
  async captureSettingsSnapshot() {
    const newCanvasPresetLayers = await Promise.all(
      this.newCanvasPresetLayers.map(async (layer) => {
        let imageDataUrl = null;
        if (layer.imageFile) {
          try {
            imageDataUrl = await blobToDataUrl(layer.imageFile);
          } catch {
            imageDataUrl = null;
          }
        }
        return {
          name: layer.name,
          blendMode: layer.blendMode,
          editLocked: Boolean(layer.editLocked),
          strokeColorLocked: Boolean(layer.strokeColorLocked),
          fixedColor: layer.fixedColor,
          fill: layer.fill ?? null,
          imageName: layer.imageName ?? '',
          imageDataUrl,
        };
      }),
    );

    return normalizeSettings({
      brushSize: this.brushSize,
      currentTool: this.currentTool,
      brushPresets: clonePresets(this.brushPresets),
      eraserPresets: clonePresets(this.eraserPresets),
      palette: {
        colors: this.palette.colors.map((color) => ({
          value: color.value,
          name: color.name,
          removable: color.removable,
        })),
        selectedColor: this.palette.selectedColor,
      },
      tone: {
        ...this.tone,
        custom: this.tone.custom ? { ...this.tone.custom } : null,
      },
      toneSelected: this.toneSelected,
      customTones: this.customTones.map((customTone) => ({ ...customTone })),
      colorBoundary: this.colorBoundary,
      zoom: this.zoom.getZoom(),
      selectionRotationAngle: this.selectionRotationAngle,
      newCanvasPresetLayers,
    }, { strict: true });
  }

  /**
   * Replace UI settings with a validated OPFS/backup snapshot without treating
   * the restoration itself as a new settings edit.
   */
  applySettingsSnapshot(rawSettings) {
    const settings = normalizeSettings(rawSettings, { strict: true });

    this.palette.setSnapshot(settings.palette);
    this.brushPresets = settings.brushPresets.map((preset) => ({ ...preset }));
    this.eraserPresets = settings.eraserPresets.map((preset) => ({ ...preset }));
    this.brushSize = settings.brushSize;
    this.currentTool = settings.currentTool;
    this.colorBoundary = settings.colorBoundary;
    this.selectionRotationAngle = settings.selectionRotationAngle;
    this.customTones = settings.customTones.map((customTone) => ({ ...customTone }));
    this.tone = {
      ...settings.tone,
      custom: settings.tone.custom ? { ...settings.tone.custom } : null,
    };
    this.toneSelected = settings.toneSelected;
    this.newCanvasPresetLayers = settings.newCanvasPresetLayers.map((layer) => ({
      name: layer.name,
      blendMode: layer.blendMode,
      editLocked: layer.editLocked,
      strokeColorLocked: layer.strokeColorLocked,
      fixedColor: layer.fixedColor,
      fill: layer.fill,
      imageFile: layer.imageDataUrl ? dataUrlToBlob(layer.imageDataUrl) : null,
      imageName: layer.imageDataUrl ? layer.imageName : '',
    }));

    this.zoom.setZoom(settings.zoom);
    this.refreshAll();
  }

  _notifySettingsChanged() {
    this.callbacks.settingsChanged?.();
  }

  /** Programmatically set the color-selection boundary threshold. */
  setColorBoundary(value) {
    this.colorBoundary = clampColorBoundary(value);
    this.refreshTools();
    this._notifySettingsChanged();
  }

  /**
   * Programmatically configure the two-color screen tone. `selected` switches
   * the palette's stroke style between the tone and the last solid color.
   * @param {{pattern?: string, density?: number, foreground?: string, background?: string}} rawTone
   * @param {boolean} [selected=false]
   */
  setTone(rawTone, selected = false) {
    this.tone = normalizeTone(rawTone);
    if (
      this.tone.pattern === TONE_CUSTOM_PATTERN
      && this.tone.custom
      && !this.customTones.some((entry) => sameCustomTone(entry, this.tone.custom))
    ) {
      this.customTones.push({ ...this.tone.custom });
    }
    this.toneSelected = Boolean(selected);
    this.refreshPalette();
    this._notifySettingsChanged();
  }

  /** Load user-defined custom tone definitions from a profile. */
  setCustomTones(rawCustomTones = []) {
    this.customTones = [];
    if (!Array.isArray(rawCustomTones)) return;

    for (const rawCustom of rawCustomTones) {
      try {
        this.customTones.push(normalizeCustomTone(rawCustom));
      } catch {
        // Programmatic callers normally pass normalized profile entries.
      }
    }

    if (
      this.tone.pattern === TONE_CUSTOM_PATTERN
      && this.tone.custom
      && !this.customTones.some((entry) => sameCustomTone(entry, this.tone.custom))
    ) {
      this.customTones.push({ ...this.tone.custom });
    }
    this._notifySettingsChanged();
  }

  /** Choose a built-in tone pattern and activate the screen-tone stroke style. */
  setTonePattern(pattern) {
    if (!TONE_PATTERN_TYPES.some((entry) => entry.value === pattern)) return;
    this.tone = normalizeTone({ ...this.tone, pattern, custom: null });
    this.toneSelected = true;
    this.refreshPalette();
    this._notifySettingsChanged();
  }

  /** Add/select a user-defined dot-grid tone. */
  setCustomTone(rawCustom) {
    const custom = normalizeCustomTone(rawCustom, { strict: true });
    this.customTones.push(custom);
    this.tone = normalizeTone({
      ...this.tone,
      pattern: TONE_CUSTOM_PATTERN,
      custom,
    });
    this.toneSelected = true;
    this.refreshPalette();
    this._notifySettingsChanged();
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
    if (layer.editLocked) {
      this.showToast('編集ロック中のレイヤーでは画像を回転できません。', { error: true });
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
        layer.markRasterChanged();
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
    this.zoom?.destroy();
  }

  refreshAll() {
    this.refreshDocumentMeta();
    this.refreshTabs();
    this.refreshPalette();
    this.refreshTools();
    this.refreshLayers();
    this.refreshHistory();
    this.zoom.refreshLayout({ preserveCenter: true });
    this.refreshZoomControls();
    this.refreshRotationControls();
    this.refreshMinimap();
  }

  refreshZoomControls() {
    const zoom = this.zoom.getZoom();
    const e = this.elements;
    e.zoomSlider.value = String(zoom);
    e.zoomOutput.textContent = `${zoom}%`;
    e.zoomOutBtn.disabled = zoom <= MIN_ZOOM;
    e.zoomInBtn.disabled = zoom >= MAX_ZOOM;
    e.zoomResetBtn.disabled = zoom === 100;
  }

  _handleZoomChange(info) {
    if (!this.zoom) return;
    this.refreshZoomControls();
    this.refreshMinimapOverlay();
    if (info?.reason !== 'scroll') {
      this.callbacks.refreshViewRotation?.();
    }
  }

  /**
   * Draw the whole-image thumbnail into the minimap canvas and update the
   * rectangle showing the currently visible image region.
   */
  refreshMinimap() {
    const e = this.elements;
    const width = this.layerManager.width;
    const height = this.layerManager.height;
    if (!width || !height || !e.minimapCanvas) return;

    const maxWidth = 180;
    const maxHeight = 130;
    const scale = Math.min(maxWidth / width, maxHeight / height);
    const thumbWidth = Math.max(1, Math.round(width * scale));
    const thumbHeight = Math.max(1, Math.round(height * scale));

    e.minimapCanvas.width = thumbWidth;
    e.minimapCanvas.height = thumbHeight;
    // The stage border adds two pixels; the canvas fills the inner content.
    e.minimapStage.style.width = `${thumbWidth + 2}px`;
    e.minimapStage.style.height = `${thumbHeight + 2}px`;

    const ctx = e.minimapCanvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.clearRect(0, 0, thumbWidth, thumbHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.renderer.displayCanvas, 0, 0, thumbWidth, thumbHeight);
    ctx.restore();

    this.refreshMinimapOverlay();
  }

  refreshMinimapOverlay() {
    const e = this.elements;
    const { width, height } = this.layerManager;
    const overlay = e.minimapViewport;
    const thumbWidth = e.minimapCanvas.width;
    const thumbHeight = e.minimapCanvas.height;
    if (!overlay || !width || !height || thumbWidth <= 0 || thumbHeight <= 0) return;

    const rect = this.zoom.getVisibleRect();
    const left = Math.max(0, Math.min(thumbWidth, (rect.x0 / width) * thumbWidth));
    const top = Math.max(0, Math.min(thumbHeight, (rect.y0 / height) * thumbHeight));
    const right = Math.max(0, Math.min(thumbWidth, (rect.x1 / width) * thumbWidth));
    const bottom = Math.max(0, Math.min(thumbHeight, (rect.y1 / height) * thumbHeight));

    overlay.style.left = `${left}px`;
    overlay.style.top = `${top}px`;
    overlay.style.width = `${Math.max(1, right - left)}px`;
    overlay.style.height = `${Math.max(1, bottom - top)}px`;
    const zoom = this.zoom.getZoom();
    overlay.setAttribute(
      'aria-label',
      `表示領域: 左上 (${Math.round(rect.x0)}, ${Math.round(rect.y0)}) px、`
        + `右下 (${Math.round(rect.x1)}, ${Math.round(rect.y1)}) px、倍率 ${zoom}%`,
    );
  }

  /** Clear per-document transient snapshots when active tab/layer IDs change. */
  resetTransientState() {
    this._closeLayerSettingsDialog();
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
      const isSelected = !this.toneSelected && selected === color.value;
      swatch.classList.toggle('selected', isSelected);
      swatch.setAttribute('aria-pressed', String(isSelected));

      swatch.addEventListener('click', () => {
        this.palette.selectColor(color.value);
        this.toneSelected = false;
        this.refreshPalette();
        this._notifySettingsChanged();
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
            this._notifySettingsChanged();
            this.showToast(`${color.name} をパレットから削除しました`);
          }
        });

        wrap.append(remove);
      }

      grid.append(wrap);
    }

    const tone = this.tone;
    const e = this.elements;
    const isCustomPattern = tone.pattern === TONE_CUSTOM_PATTERN;

    e.toneForeground.value = tone.foreground;
    e.toneForegroundLabel.textContent = tone.foreground.toUpperCase();
    e.toneBackground.value = tone.background;
    e.toneBackgroundLabel.textContent = tone.background.toUpperCase();
    e.toneDensity.disabled = isCustomPattern;
    e.toneDensity.value = String(tone.density);
    e.toneDensityLabel.textContent = isCustomPattern ? '密度（プリセット用）' : '密度';
    e.toneDensityOutput.textContent = isCustomPattern ? '—' : `${tone.density}%`;
    e.toneCurrentLabel.textContent = toneSummaryLabel(tone);

    e.tonePatternGrid.replaceChildren();
    for (const entry of TONE_PATTERN_TYPES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tone-swatch';
      button.dataset.tonePattern = entry.value;
      button.title = `${entry.label}スクリーントーン (${tone.foreground.toUpperCase()} / ${tone.background.toUpperCase()}, ${tone.density}%)`;
      button.setAttribute('aria-label', `${entry.label} スクリーントーン`);

      const previewTone = normalizeTone({
        ...tone,
        pattern: entry.value,
        custom: null,
      });
      const preview = createTonePreviewCanvas(previewTone, 48);
      preview.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'tone-swatch-label';
      label.textContent = entry.label;
      button.append(preview, label);

      const isSelected = this.toneSelected && tone.pattern === entry.value;
      button.classList.toggle('selected', isSelected);
      button.setAttribute('aria-pressed', String(isSelected));

      button.addEventListener('click', () => {
        this.setTonePattern(entry.value);
      });

      e.tonePatternGrid.append(button);
    }

    for (const customEntry of this.customTones) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tone-swatch tone-swatch-custom';
      button.dataset.tonePattern = TONE_CUSTOM_PATTERN;
      button.dataset.customToneName = customEntry.name;
      button.title = `${customEntry.name} 自作スクリーントーン `
        + `(ドット ${customEntry.dotSize}px / 間隔 ${customEntry.spacing}px / `
        + `グラデーション ${customEntry.gradientStart}%→${customEntry.gradientEnd}%・${customEntry.gradientAngle}°, `
        + `インク ${tone.foreground.toUpperCase()} / ベース ${tone.background.toUpperCase()})`;
      button.setAttribute('aria-label', `${customEntry.name} 自作スクリーントーン`);

      const previewTone = normalizeTone({
        ...tone,
        pattern: TONE_CUSTOM_PATTERN,
        custom: customEntry,
      });
      const preview = createTonePreviewCanvas(previewTone, 48);
      preview.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'tone-swatch-label';
      label.textContent = customEntry.name;
      button.append(preview, label);

      const isSelected = (
        this.toneSelected
        && tone.pattern === TONE_CUSTOM_PATTERN
        && tone.custom
        && sameCustomTone(tone.custom, customEntry)
      );
      button.classList.toggle('selected', isSelected);
      button.setAttribute('aria-pressed', String(isSelected));

      button.addEventListener('click', () => {
        this.tone = normalizeTone({
          ...this.tone,
          pattern: TONE_CUSTOM_PATTERN,
          custom: customEntry,
        });
        this.toneSelected = true;
        this.refreshPalette();
        this._notifySettingsChanged();
      });

      e.tonePatternGrid.append(button);
    }

    if (this.toneSelected) {
      const preview = createTonePreviewCanvas(tone, 24);
      e.currentColorChip.style.background = selected;
      e.currentColorChip.style.backgroundImage = `url(${preview.toDataURL('image/png')})`;
      e.currentColorChip.style.backgroundSize = 'cover';
      e.currentColorLabel.textContent = `トーン ${toneSummaryLabel(tone)}`;
    } else {
      e.currentColorChip.style.backgroundImage = 'none';
      e.currentColorChip.style.background = selected;
      e.currentColorLabel.textContent = selected.toUpperCase();
    }

    e.colorPicker.value = selected;

    const alreadyInPalette = this.palette.hasColor(selected);
    e.addColorBtn.disabled = alreadyInPalette;
    e.addColorBtn.textContent = alreadyInPalette
      ? '追加済み'
      : 'パレットへ追加';
    this.refreshStrokeRule();
    this.refreshPresetButtons();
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
    this.elements.layerMoveModeBtn?.setAttribute(
      'aria-pressed',
      String(this.currentTool === 'layer-move'),
    );

    this.elements.brushSizeInput.value = String(this.brushSize);
    this.elements.brushSizeOutput.textContent = `${this.brushSize} px`;
    this.refreshPresetButtons();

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

  /** Render the five preset chips for the selected brush/eraser tool. */
  refreshPresetButtons() {
    const container = this.elements.sizePresets;
    if (!container) return;
    const presetTool = this.currentTool === 'eraser' ? 'eraser' : 'brush';
    const presets = presetTool === 'eraser' ? this.eraserPresets : this.brushPresets;
    const activeIndex = findActivePresetIndex(
      presets,
      this.brushSize,
      this.palette.selectedColor,
      this.toneSelected,
    );

    container.replaceChildren();
    for (const [index, preset] of presets.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip-btn preset-chip';
      button.dataset.presetIndex = String(index);
      button.dataset.presetTool = presetTool;
      button.dataset.size = String(preset.size);
      button.dataset.color = preset.color;
      button.setAttribute('aria-pressed', String(index === activeIndex));
      button.setAttribute(
        'aria-label',
        `${presetTool === 'eraser' ? '消しゴム' : 'ブラシ'}プリセット ${preset.name} ${preset.size}px (${preset.color.toUpperCase()})`,
      );
      button.title = `${preset.name} / ${preset.size}px / ${preset.color.toUpperCase()}`;

      const dot = document.createElement('span');
      dot.className = 'preset-dot';
      dot.style.background = preset.color;
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'preset-name';
      name.textContent = preset.name;
      const size = document.createElement('span');
      size.className = 'preset-size';
      size.textContent = `${preset.size}px`;
      button.append(dot, name, size);

      button.addEventListener('click', () => this.applyPreset(presetTool, index));
      container.append(button);
    }
  }

  /** Switch to a preset: apply its diameter, size, and solid color. */
  applyPreset(tool, index) {
    const presets = tool === 'eraser' ? this.eraserPresets : this.brushPresets;
    const preset = presets[index];
    if (!preset) return;
    this.brushSize = clampBrushSize(preset.size);
    this.palette.selectColor(normalizeHexColor(preset.color));
    this.toneSelected = false;
    this.refreshPalette();
    this.refreshTools();
    this._notifySettingsChanged();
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

    if (activeLayer?.editLocked) {
      rule.textContent =
        `編集ロック: ${activeLayer.name}（ブラシ/消しゴム描画、範囲選択、テキスト編集、レイヤー移動、消去は不可）`;
      rule.classList.add('locked');
      rule.classList.remove('tone');
      return;
    }

    if (this.currentTool === 'layer-move') {
      rule.textContent = activeLayer?.kind === 'text'
        ? 'レイヤー移動モード: ドラッグまたは矢印キーでテキストレイヤー全体を移動（Shift+矢印は10px）'
        : 'レイヤー移動モード: ドラッグまたは矢印キーで選択レイヤー全体を移動（Shift+矢印は10px）';
      rule.classList.remove('locked');
      rule.classList.remove('tone');
      return;
    }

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
      rule.classList.remove('tone');
      return;
    }

    if (this.toneSelected) {
      const tone = this.tone;
      const summary = tone.pattern === TONE_CUSTOM_PATTERN && tone.custom
        ? customToneRuleSummary(tone.custom)
        : `${tonePatternLabel(tone.pattern)} ${tone.density}%`;
      rule.textContent =
        `描画色: スクリーントーン ${summary}`
        + ` (インク ${tone.foreground.toUpperCase()} / ベース ${tone.background.toUpperCase()})`;
      rule.classList.remove('locked');
      rule.classList.add('tone');
      return;
    }

    rule.textContent =
      `描画色: パレットの選択色 ${this.palette.selectedColor.toUpperCase()}`;
    rule.classList.remove('locked');
    rule.classList.remove('tone');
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
      visibilityBtn.setAttribute('role', 'switch');
      visibilityBtn.setAttribute('aria-checked', String(layer.visible));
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

      // Read-only name and setting summary. Only visibility and stack order can
      // be changed directly in the row; every other setting lives in the dialog.
      const info = document.createElement('div');
      info.className = 'layer-info';

      const nameRow = document.createElement('div');
      nameRow.className = 'layer-name-row';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'layer-name';
      nameInput.value = layer.name;
      nameInput.readOnly = true;
      nameInput.dataset.layerId = layer.id;
      nameInput.setAttribute('aria-label', `${layer.name} の名前（設定画面で変更）`);
      nameInput.title = '名前は設定画面で変更できます';
      nameRow.append(nameInput);

      if (layer.kind === 'text') {
        const kindBadge = document.createElement('span');
        kindBadge.className = 'layer-kind-badge';
        kindBadge.textContent = 'テキスト';
        kindBadge.title = 'SVGモデルを保持するテキストレイヤー';
        nameRow.append(kindBadge);
      }

      if (layer.editLocked) {
        const lockBadge = document.createElement('span');
        lockBadge.className = 'layer-status-badge layer-edit-lock-badge';
        lockBadge.textContent = '編集ロック';
        lockBadge.title = 'このレイヤーの編集はロックされています（設定画面で解除）';
        nameRow.append(lockBadge);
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
      info.append(nameRow);

      const summary = document.createElement('div');
      summary.className = 'layer-summary';

      const opacityValue = document.createElement('span');
      opacityValue.className = 'opacity-value';
      opacityValue.title = '不透明度';
      opacityValue.textContent = `${opaquePercent}%`;

      const transparencyValue = document.createElement('span');
      transparencyValue.className = 'transparency-value';
      transparencyValue.title = '透明度（100% − 不透明度）';
      transparencyValue.textContent = `透明 ${transparentPercent}%`;

      const blendLabel = document.createElement('span');
      blendLabel.className = 'layer-blend-value';
      blendLabel.title = '合成モード';
      blendLabel.textContent = LAYER_BLEND_MODES.find((mode) => mode.value === layer.blendMode)?.label
        ?? layer.blendMode;

      summary.append(opacityValue, transparencyValue, blendLabel);

      if (layer.kind === 'paint' && layer.strokeColorLocked) {
        const fixedBadge = document.createElement('span');
        fixedBadge.className = 'layer-fixed-summary';
        fixedBadge.title = '固定色';
        fixedBadge.textContent = `固定色 ${String(layer.fixedColor).toUpperCase()}`;
        summary.append(fixedBadge);
      }

      info.append(summary);
      row.append(info);

      // Settings sub-screen button.
      const settingsBtn = document.createElement('button');
      settingsBtn.type = 'button';
      settingsBtn.className = 'layer-settings-btn';
      settingsBtn.dataset.layerAction = 'settings';
      settingsBtn.dataset.layerId = layer.id;
      settingsBtn.title = 'レイヤー設定画面を開く';
      settingsBtn.setAttribute('aria-label', `${layer.name} の設定画面を開く`);
      settingsBtn.innerHTML = SETTINGS_SVG;
      row.append(settingsBtn);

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
    if (!isText) return;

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

  _refreshActiveThumbnail(layer) {
    const thumbnail = this.elements.layerList.querySelector('.layer-row.active .layer-thumb');
    if (thumbnail) LayerManager.drawThumbnail(layer, thumbnail);
  }

  /** Update X/Y fields live while a text drag is in progress. */
  updateTextPositionFields(position) {
    const layer = this.layerManager.getLayer(position.layerId);
    if (!layer || layer.kind !== 'text' || layer.editLocked) return;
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

  /** Bind dragging/keyboard navigation for the minimap visible-area rectangle. */
  _bindMinimapNavigation() {
    const overlay = this.elements.minimapViewport;
    if (!overlay) return;

    let drag = null;

    overlay.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.isPrimary === false) return;
      const rect = this.zoom.getVisibleRect();
      drag = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX0: rect.x0,
        startY0: rect.y0,
      };
      try {
        overlay.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events may reject capture; overlay listeners still
        // receive the stream in normal browser drags.
      }
      overlay.classList.add('dragging');
      event.preventDefault();
    });

    overlay.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const canvasRect = this.elements.minimapCanvas.getBoundingClientRect();
      if (canvasRect.width <= 0 || canvasRect.height <= 0) return;
      const imageWidth = this.layerManager.width;
      const imageHeight = this.layerManager.height;
      const dx = ((event.clientX - drag.startClientX) / canvasRect.width) * imageWidth;
      const dy = ((event.clientY - drag.startClientY) / canvasRect.height) * imageHeight;
      this.zoom.scrollToRectTopLeft(drag.startX0 + dx, drag.startY0 + dy);
      event.preventDefault();
    });

    const finishDrag = (event) => {
      if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
      drag = null;
      overlay.classList.remove('dragging');
    };
    overlay.addEventListener('pointerup', finishDrag);
    overlay.addEventListener('pointercancel', finishDrag);

    overlay.addEventListener('keydown', (event) => {
      const direction = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      }[event.key];
      if (!direction) return;
      event.preventDefault();
      const rect = this.zoom.getVisibleRect();
      const stepX = Math.max(1, rect.width / 10);
      const stepY = Math.max(1, rect.height / 10);
      this.zoom.scrollToRectTopLeft(
        rect.x0 + direction[0] * stepX,
        rect.y0 + direction[1] * stepY,
      );
    });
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

    // Backup download / upload: the downloaded JSON contains settings and the
    // complete OPFS workspace (tabs, histories, raster and composite PNGs).
    e.backupDownloadBtn.addEventListener('click', async () => {
      e.backupDownloadBtn.disabled = true;
      e.backupUploadBtn.disabled = true;
      e.backupDownloadBtn.setAttribute('aria-busy', 'true');

      try {
        const result = await this.callbacks.exportBackup();
        this.showToast(
          result?.filename
            ? `${result.filename} を保存しました`
            : 'バックアップファイルを保存しました',
        );
      } catch (error) {
        this.showToast(
          error?.message || 'バックアップファイルの保存に失敗しました。',
          { error: true },
        );
      } finally {
        e.backupDownloadBtn.disabled = false;
        e.backupUploadBtn.disabled = false;
        e.backupDownloadBtn.removeAttribute('aria-busy');
      }
    });

    e.backupUploadBtn.addEventListener('click', () => {
      e.backupFileInput.click();
    });

    e.backupFileInput.addEventListener('change', async () => {
      const file = e.backupFileInput.files?.[0] ?? null;
      if (!file) return;

      e.backupDownloadBtn.disabled = true;
      e.backupUploadBtn.disabled = true;
      e.backupUploadBtn.setAttribute('aria-busy', 'true');

      try {
        const result = await this.callbacks.importBackup({ file });
        this.showToast(result?.message || 'バックアップを読み込みました');
      } catch (error) {
        this.showToast(
          error?.message || 'バックアップファイルの読み込みに失敗しました。',
          { error: true },
        );
      } finally {
        e.backupFileInput.value = '';
        e.backupDownloadBtn.disabled = false;
        e.backupUploadBtn.disabled = false;
        e.backupUploadBtn.removeAttribute('aria-busy');
      }
    });

    // Undo / redo buttons are routed through the app so drawing can be guarded.
    e.undoBtn.addEventListener('click', () => this.callbacks.undo());
    e.redoBtn.addEventListener('click', () => this.callbacks.redo());

    // Palette
    e.colorPicker.addEventListener('input', () => {
      this.palette.selectColor(e.colorPicker.value);
      this.toneSelected = false;
      this.refreshPalette();
      this._notifySettingsChanged();
    });

    e.addColorBtn.addEventListener('click', () => {
      const added = this.palette.addColor(this.palette.selectedColor);
      if (!added) return;

      this.refreshPalette();
      this._notifySettingsChanged();
      this.showToast(`${added.name} をパレットへ追加しました`);
    });

    // Screen tone (two-color printing): selecting any tone control activates
    // the tone as the current stroke style, leaving solid swatches intact.
    e.toneForeground.addEventListener('input', () => {
      this.tone = normalizeTone({ ...this.tone, foreground: e.toneForeground.value });
      this.toneSelected = true;
      this.refreshPalette();
      this._notifySettingsChanged();
    });

    e.toneBackground.addEventListener('input', () => {
      this.tone = normalizeTone({ ...this.tone, background: e.toneBackground.value });
      this.toneSelected = true;
      this.refreshPalette();
      this._notifySettingsChanged();
    });

    e.toneDensity.addEventListener('input', () => {
      this.tone = normalizeTone({ ...this.tone, density: Number(e.toneDensity.value) });
      this.toneSelected = true;
      this.refreshPalette();
      this._notifySettingsChanged();
    });

    // Custom dot-grid tone settings dialog.
    e.toneCustomOpen.addEventListener('click', () => this.openToneCustomDialog());
    for (const input of [
      e.toneCustomName,
      e.toneCustomDotSize,
      e.toneCustomSpacing,
      e.toneCustomGradientStart,
      e.toneCustomGradientEnd,
      e.toneCustomGradientAngle,
    ]) {
      input.addEventListener('input', () => this._refreshToneCustomDialogPreview());
    }
    e.toneCustomCancel.addEventListener('click', () => {
      if (e.toneCustomDialog.open) e.toneCustomDialog.close();
    });
    e.toneCustomAdd.addEventListener('click', () => this._addCustomToneFromDialog());
    e.toneCustomDialog.addEventListener('click', (event) => {
      if (event.target === e.toneCustomDialog) e.toneCustomDialog.close();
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

    e.presetEditBtn.addEventListener('click', () => this.openPresetDialog());
    e.presetTabBrush.addEventListener('click', () => this._showPresetDialogTool('brush'));
    e.presetTabEraser.addEventListener('click', () => this._showPresetDialogTool('eraser'));
    e.presetCancel.addEventListener('click', () => {
      if (e.presetDialog.open) e.presetDialog.close();
    });
    e.presetSave.addEventListener('click', () => this._savePresetDialog());
    e.presetDialog.addEventListener('click', (event) => {
      if (event.target === e.presetDialog) e.presetDialog.close();
    });

    e.brushSizeInput.addEventListener('input', () => {
      const numeric = Number(e.brushSizeInput.value);
      this.brushSize = clampBrushSize(numeric);
      this.refreshTools();
      this._notifySettingsChanged();
    });

    // Zoom controls: slider and paired step/reset buttons.
    e.zoomSlider.addEventListener('input', () => {
      this.setZoom(Number(e.zoomSlider.value));
    });
    e.zoomOutBtn.addEventListener('click', () => this.setZoom(this.zoom.zoomBy(-ZOOM_STEP)));
    e.zoomInBtn.addEventListener('click', () => this.setZoom(this.zoom.zoomBy(ZOOM_STEP)));
    e.zoomResetBtn.addEventListener('click', () => this.setZoom(this.zoom.resetZoom()));

    // Minimap visible-region rectangle: dragging scrolls directly, with no
    // animation, and keyboard arrows give the same region navigation.
    this._bindMinimapNavigation();


    e.colorBoundaryInput.addEventListener('input', () => {
      this.colorBoundary = clampColorBoundary(e.colorBoundaryInput.value);
      this.refreshTools();
      this._notifySettingsChanged();
    });

    e.clearSelectionBtn.addEventListener('click', () => this._clearSelection());

    // Rotation controls
    e.selectionRotationInput.addEventListener('input', () => {
      const numeric = Number(e.selectionRotationInput.value);
      if (!Number.isFinite(numeric)) return;
      this.selectionRotationAngle = clampSelectionRotation(numeric);
      this.refreshRotationControls();
      this._notifySettingsChanged();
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
    e.layerMoveModeBtn.addEventListener('click', () => {
      this.setTool(this.currentTool === 'layer-move' ? 'brush' : 'layer-move');
    });
    e.clearLayerBtn.addEventListener('click', () => this._clearActiveLayer());

    e.layerList.addEventListener('click', (event) => this._handleLayerClick(event));

    // Layer settings dialog: all non-inline settings are drafted there and
    // committed together on save. Cancel simply discards the draft.
    e.layerSettingsOpacity.addEventListener('input', () => this._renderLayerSettingsOpacityFields());
    e.layerSettingsCancel.addEventListener('click', () => this._closeLayerSettingsDialog());
    e.layerSettingsSave.addEventListener('click', () => this._saveLayerSettingsDialog());
    e.layerSettingsDialog.addEventListener('close', () => {
      this._layerSettingsLayerId = null;
    });
    e.layerSettingsDialog.addEventListener('click', (event) => {
      if (event.target === e.layerSettingsDialog) this._closeLayerSettingsDialog();
    });

    // Text layer fields are read only when the layer settings dialog saves.
    // Canvas drag still updates the hidden X/Y fields live through updateTextPositionFields.

    // Image import dialog
    e.imageImportBtn.addEventListener('click', () => this.openImageDialog());
    e.imageCancel.addEventListener('click', () => {
      this._resetImageDialog();
      if (this.elements.imageDialog.open) this.elements.imageDialog.close();
    });
    e.imageDialog.addEventListener('close', () => this._resetImageDialog());
    e.imageDialog.addEventListener('click', (event) => {
      if (event.target === this.elements.imageDialog) {
        this._resetImageDialog();
        this.elements.imageDialog.close();
      }
    });
    e.imageFileInput.addEventListener('change', () => this._refreshImageDialogMeta());
    e.imageTarget.addEventListener('change', () => this._refreshImageDialogMeta());
    e.imageConfirm.addEventListener('click', () => this._confirmImageImport());

    // New-canvas preset dialog
    e.dialogCancel.addEventListener('click', () => this.elements.dialog.close());
    e.dialogConfirm.addEventListener('click', () => this._confirmNewCanvas());
    e.dialog.addEventListener('close', () => {
      this._pendingCanvas = null;
      this._newCanvasDraftLayers = null;
    });
    e.dialog.addEventListener('click', (event) => {
      if (event.target === e.dialog) e.dialog.close();
    });

    e.newSizePresets.addEventListener('click', (event) => {
      const button = event.target.closest('.new-size-preset');
      if (!button) return;
      e.newCanvasWidth.value = button.dataset.width ?? '';
      e.newCanvasHeight.value = button.dataset.height ?? '';
      this._updateNewCanvasDescription();
    });
    for (const input of [e.newCanvasWidth, e.newCanvasHeight]) {
      input.addEventListener('input', () => this._updateNewCanvasDescription());
    }
    e.newPresetAddLayer.addEventListener('click', () => {
      if (!this._newCanvasDraftLayers) return;
      const layers = this._newCanvasDraftLayers;
      layers.unshift({
        name: `レイヤー ${layers.length + 1}`,
        blendMode: 'normal',
        editLocked: false,
        strokeColorLocked: false,
        fixedColor: DEFAULT_LAYER_FIXED_COLOR,
        fill: null,
        imageFile: null,
        imageName: '',
      });
      this._renderNewPresetLayerRows();
      this._updateNewCanvasDescription();
    });
    e.newPresetReset.addEventListener('click', () => {
      this._newCanvasDraftLayers = defaultNewCanvasLayers();
      this._renderNewPresetLayerRows();
      this._updateNewCanvasDescription();
    });
    e.newPresetLayerList.addEventListener('click', (event) => this._handleNewPresetListClick(event));
    e.newPresetLayerList.addEventListener('input', (event) => this._handleNewPresetListInput(event));
    e.newPresetLayerList.addEventListener('change', (event) => this._handleNewPresetListChange(event));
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

    this._newCanvasDraftLayers = cloneNewCanvasLayers(this.newCanvasPresetLayers);
    this.elements.newCanvasWidth.value = String(validated.width);
    this.elements.newCanvasHeight.value = String(validated.height);
    this._renderNewCanvasDialog();

    if (typeof this.elements.dialog.showModal === 'function') {
      this.elements.dialog.showModal();
    } else if (window.confirm(
      `${validated.width} × ${validated.height} px の新しいキャンバスを作成します。現在の絵と履歴はリセットされます。`,
    )) {
      this._confirmNewCanvas();
    }
  }

  _renderNewCanvasDialog() {
    const e = this.elements;
    e.newSizePresets.replaceChildren();
    for (const preset of NEW_CANVAS_SIZE_PRESETS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip-btn new-size-preset';
      button.dataset.width = String(preset.width);
      button.dataset.height = String(preset.height);
      button.textContent = preset.label;
      button.title = `${preset.label} px のサイズプリセット`;
      e.newSizePresets.append(button);
    }
    this._renderNewPresetLayerRows();
    this._updateNewCanvasDescription();
  }

  _updateNewCanvasDescription() {
    const width = Number(this.elements.newCanvasWidth.value);
    const height = Number(this.elements.newCanvasHeight.value);
    const layers = this._newCanvasDraftLayers?.length ?? 0;
    const sizeText = Number.isInteger(width) && Number.isInteger(height)
      ? `${width} × ${height} px`
      : '指定サイズ';
    this.elements.dialogDescription.textContent =
      `${sizeText}・${layers}個のレイヤーで新しいキャンバスを作成します。` +
      '現在の絵と履歴はリセットされます。';
  }

  _renderNewPresetLayerRows() {
    const list = this.elements.newPresetLayerList;
    const layers = this._newCanvasDraftLayers ?? [];
    list.replaceChildren();

    for (const [index, layer] of layers.entries()) {
      const row = document.createElement('div');
      row.className = 'new-preset-layer-row';
      row.dataset.index = String(index);

      const head = document.createElement('div');
      head.className = 'new-layer-row-head';
      const number = document.createElement('span');
      number.className = 'new-layer-number';
      number.textContent = String(index + 1);
      number.title = '上から下の表示順';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'new-layer-name';
      nameInput.maxLength = MAX_NEW_LAYER_NAME_LENGTH;
      nameInput.value = layer.name ?? '';
      nameInput.setAttribute('aria-label', `レイヤープリセット ${index + 1} の名前`);

      const actions = document.createElement('div');
      actions.className = 'new-layer-actions';
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'new-layer-move-btn';
      up.dataset.newLayerAction = 'move-up';
      up.textContent = '↑';
      up.title = '上へ移動';
      up.disabled = index === 0;
      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'new-layer-move-btn';
      down.dataset.newLayerAction = 'move-down';
      down.textContent = '↓';
      down.title = '下へ移動';
      down.disabled = index === layers.length - 1;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'new-layer-remove-btn';
      remove.dataset.newLayerAction = 'remove';
      remove.textContent = '×';
      remove.title = layers.length === 1 ? '最後のレイヤーは削除できません' : 'レイヤーを削除';
      remove.disabled = layers.length === 1;
      actions.append(up, down, remove);
      head.append(number, nameInput, actions);

      const fields = document.createElement('div');
      fields.className = 'new-layer-fields';

      const blendField = document.createElement('label');
      blendField.className = 'new-layer-field';
      blendField.append(document.createElement('span'));
      blendField.firstElementChild.textContent = '重ねタイプ';
      const blendSelect = document.createElement('select');
      blendSelect.className = 'new-layer-blend';
      for (const mode of LAYER_BLEND_MODES) {
        const option = document.createElement('option');
        option.value = mode.value;
        option.textContent = mode.label;
        blendSelect.append(option);
      }
      blendSelect.value = layer.blendMode ?? 'normal';
      blendField.append(blendSelect);

      const editLockField = document.createElement('label');
      editLockField.className = 'new-layer-field new-layer-checkbox-field';
      const editLockInput = document.createElement('input');
      editLockInput.type = 'checkbox';
      editLockInput.className = 'new-layer-edit-lock';
      editLockInput.checked = Boolean(layer.editLocked);
      editLockField.append(editLockInput, document.createElement('span'));
      editLockField.lastElementChild.textContent = '編集ロック';

      const colorLockField = document.createElement('label');
      colorLockField.className = 'new-layer-field new-layer-checkbox-field';
      const colorLockInput = document.createElement('input');
      colorLockInput.type = 'checkbox';
      colorLockInput.className = 'new-layer-fixed-color-lock';
      colorLockInput.checked = Boolean(layer.strokeColorLocked);
      colorLockField.append(colorLockInput, document.createElement('span'));
      colorLockField.lastElementChild.textContent = '色固定';

      const fixedColorField = document.createElement('label');
      fixedColorField.className = 'new-layer-field new-layer-color-field';
      fixedColorField.append(document.createElement('span'));
      fixedColorField.firstElementChild.textContent = '固定色';
      const fixedColorInput = document.createElement('input');
      fixedColorInput.type = 'color';
      fixedColorInput.className = 'new-layer-fixed-color';
      fixedColorInput.value = layer.fixedColor ?? DEFAULT_LAYER_FIXED_COLOR;
      fixedColorField.append(fixedColorInput);

      const imageField = document.createElement('div');
      imageField.className = 'new-layer-field new-layer-image-field';
      imageField.append(document.createElement('span'));
      imageField.firstElementChild.textContent = '初期読み込み画像';
      const imageInput = document.createElement('input');
      imageInput.type = 'file';
      imageInput.className = 'new-layer-image-file';
      imageInput.accept = 'image/*';
      imageInput.setAttribute('aria-label', `レイヤープリセット ${index + 1} の初期画像`);
      const imageMeta = document.createElement('div');
      imageMeta.className = 'new-layer-image-meta';
      const imageName = document.createElement('span');
      imageName.className = 'new-layer-image-name';
      imageName.textContent = layer.imageName || 'なし';
      const clearImage = document.createElement('button');
      clearImage.type = 'button';
      clearImage.className = 'new-layer-image-clear';
      clearImage.dataset.newLayerAction = 'clear-image';
      clearImage.textContent = '画像を消す';
      clearImage.hidden = !layer.imageFile;
      imageMeta.append(imageName, clearImage);
      imageField.append(imageInput, imageMeta);

      fields.append(blendField, editLockField, colorLockField, fixedColorField, imageField);
      row.append(head, fields);
      list.append(row);
    }
  }

  _handleNewPresetListClick(event) {
    const action = event.target.closest('[data-new-layer-action]');
    if (!action || !this._newCanvasDraftLayers) return;
    const row = action.closest('.new-preset-layer-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    const layers = this._newCanvasDraftLayers;
    const actionName = action.dataset.newLayerAction;

    if (actionName === 'move-up' && index > 0) {
      [layers[index - 1], layers[index]] = [layers[index], layers[index - 1]];
      this._renderNewPresetLayerRows();
      this._updateNewCanvasDescription();
      return;
    }
    if (actionName === 'move-down' && index < layers.length - 1) {
      [layers[index + 1], layers[index]] = [layers[index], layers[index + 1]];
      this._renderNewPresetLayerRows();
      this._updateNewCanvasDescription();
      return;
    }
    if (actionName === 'remove' && layers.length > 1) {
      layers.splice(index, 1);
      this._renderNewPresetLayerRows();
      this._updateNewCanvasDescription();
      return;
    }
    if (actionName === 'clear-image') {
      layers[index].imageFile = null;
      layers[index].imageName = '';
      this._renderNewPresetLayerRows();
    }
  }

  _handleNewPresetListInput(event) {
    const target = event.target;
    if (!this._newCanvasDraftLayers) return;
    const row = target.closest('.new-preset-layer-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    const layer = this._newCanvasDraftLayers[index];
    if (!layer) return;

    if (target.matches('.new-layer-name')) {
      layer.name = target.value;
    } else if (target.matches('.new-layer-fixed-color')) {
      layer.fixedColor = normalizeHexColor(target.value, layer.fixedColor);
    }
  }

  _handleNewPresetListChange(event) {
    const target = event.target;
    if (!this._newCanvasDraftLayers) return;
    const row = target.closest('.new-preset-layer-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    const layer = this._newCanvasDraftLayers[index];
    if (!layer) return;

    if (target.matches('.new-layer-blend')) {
      layer.blendMode = target.value;
    } else if (target.matches('.new-layer-edit-lock')) {
      layer.editLocked = Boolean(target.checked);
    } else if (target.matches('.new-layer-fixed-color-lock')) {
      layer.strokeColorLocked = Boolean(target.checked);
    } else if (target.matches('.new-layer-fixed-color')) {
      layer.fixedColor = normalizeHexColor(target.value, layer.fixedColor);
    } else if (target.matches('.new-layer-image-file')) {
      const file = target.files?.[0] ?? null;
      layer.imageFile = file;
      layer.imageName = file?.name ?? '';
      const metaName = row.querySelector('.new-layer-image-name');
      const clearButton = row.querySelector('.new-layer-image-clear');
      if (metaName) metaName.textContent = layer.imageName || 'なし';
      if (clearButton) clearButton.hidden = !file;
    }
  }

  _readNewCanvasDialogPreset() {
    const e = this.elements;
    const width = Number(e.newCanvasWidth.value);
    const height = Number(e.newCanvasHeight.value);
    const validation = validateCanvasSize(width, height);
    if (!validation.valid) {
      this.showToast(validation.error, { error: true });
      return null;
    }

    const layers = this._newCanvasDraftLayers ?? [];
    if (!layers.length) {
      this.showToast('レイヤープリセットは1個以上必要です。', { error: true });
      return null;
    }

    const topLayers = [];
    for (const [index, layer] of layers.entries()) {
      const name = String(layer.name ?? '').trim();
      if (!name || name.length > MAX_NEW_LAYER_NAME_LENGTH) {
        this.showToast(
          `レイヤー ${index + 1} の名前は1〜${MAX_NEW_LAYER_NAME_LENGTH}文字で入力してください。`,
          { error: true },
        );
        return null;
      }
      const blendMode = layer.blendMode ?? 'normal';
      if (!LAYER_BLEND_MODES.some((mode) => mode.value === blendMode)) {
        this.showToast(`レイヤー ${index + 1} の重ねタイプが不正です。`, { error: true });
        return null;
      }
      const fixedColorRaw = String(layer.fixedColor ?? '');
      if (!/^#[0-9a-fA-F]{6}$/.test(fixedColorRaw)) {
        this.showToast(`レイヤー ${index + 1} の固定色が不正です。`, { error: true });
        return null;
      }

      topLayers.push({
        name,
        blendMode,
        editLocked: Boolean(layer.editLocked),
        strokeColorLocked: Boolean(layer.strokeColorLocked),
        fixedColor: normalizeHexColor(fixedColorRaw),
        fill: layer.fill ?? null,
        imageFile: layer.imageFile ?? null,
        imageName: layer.imageName ?? '',
      });
    }

    // The dialog lists layers top-to-bottom; LayerManager.applyProfile expects
    // bottom-to-top order.
    const bottomToTop = [...topLayers].reverse().map((layer) => ({
      name: layer.name,
      blendMode: layer.blendMode,
      editLocked: layer.editLocked,
      strokeColorLocked: layer.strokeColorLocked,
      fixedColor: layer.fixedColor,
      fill: layer.fill,
      initialImageFile: layer.imageFile,
      initialImageName: layer.imageName,
    }));

    return {
      width: validation.width,
      height: validation.height,
      layers: bottomToTop,
      presetLayers: topLayers,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Image import dialog                                                */
  /* ------------------------------------------------------------------ */

  openImageDialog() {
    this._resetImageDialog();
    if (typeof this.elements.imageDialog.showModal === 'function') {
      this.elements.imageDialog.showModal();
    }
  }

  _resetImageDialog() {
    const e = this.elements;
    e.imageFileInput.value = '';
    e.imageTarget.value = 'new-layer';
    e.imageMeta.textContent = '画像ファイルを選択してください。';
    e.imageHint.textContent =
      '新しいレイヤーは透明で作成され、画像を中央に配置します。選択中の描画レイヤーへ重ねる／置き換える場合は、そのレイヤーが編集ロック中だと読み込めません。';
    e.imageConfirm.disabled = true;
    e.imageConfirm.removeAttribute('aria-busy');
  }

  _refreshImageDialogMeta() {
    const e = this.elements;
    const file = e.imageFileInput.files?.[0] ?? null;
    e.imageConfirm.disabled = !file;

    if (!file) {
      e.imageMeta.textContent = '画像ファイルを選択してください。';
      e.imageHint.textContent =
        '新しいレイヤーは透明で作成され、画像を中央に配置します。選択中の描画レイヤーへ重ねる／置き換える場合は、そのレイヤーが編集ロック中だと読み込めません。';
      return;
    }

    const sizeLabel = formatImageFileSize(file.size);
    const destinationLabel = e.imageTarget.selectedOptions?.[0]?.textContent ?? e.imageTarget.value;
    e.imageMeta.textContent =
      `${file.name || '画像'}${sizeLabel ? `（${sizeLabel}）` : ''} → ${destinationLabel}`;

    const target = e.imageTarget.value;
    if (target === 'new-layer') {
      const active = this.layerManager.getActiveLayer();
      e.imageHint.textContent = active
        ? `選択中の「${active.name}」の直上に透明な描画レイヤーを作成し、画像を中央に配置します。`
        : '透明な描画レイヤーを作成し、画像を中央に配置します。';
      return;
    }

    const active = this.layerManager.getActiveLayer();
    if (!active) {
      e.imageHint.textContent = '画像を読み込む選択レイヤーがありません。';
      return;
    }
    if (active.kind !== 'paint') {
      e.imageHint.textContent =
        `選択中の「${active.name}」はテキストレイヤーです。描画レイヤーを選択してください。`;
      return;
    }
    if (active.editLocked) {
      e.imageHint.textContent =
        `選択中の「${active.name}」は編集ロック中です。ロックを解除してから読み込んでください。`;
      return;
    }

    e.imageHint.textContent = target === 'active-overlay'
      ? `選択中の描画レイヤー「${active.name}」の既存の画素の上へ画像を重ねます。`
      : `選択中の描画レイヤー「${active.name}」の画素を画像で置き換えます（UNDOで戻せます）。`;
  }

  async _confirmImageImport() {
    const e = this.elements;
    const file = e.imageFileInput.files?.[0] ?? null;
    if (!file) {
      this.showToast('画像ファイルを選択してください。', { error: true });
      return;
    }

    const target = e.imageTarget.value;
    e.imageConfirm.disabled = true;
    e.imageConfirm.setAttribute('aria-busy', 'true');

    try {
      const result = await this.callbacks.importImage({ file, target });
      if (e.imageDialog.open) e.imageDialog.close();
      this.refreshAll();
      this.showToast(result?.message || '画像を読み込みました');
    } catch (error) {
      this.showToast(
        error?.message || '画像の読み込みに失敗しました。',
        { error: true },
      );
    } finally {
      e.imageConfirm.removeAttribute('aria-busy');
      if (e.imageDialog.open) this._refreshImageDialogMeta();
    }
  }

  async _confirmNewCanvas() {
    const preset = this._readNewCanvasDialogPreset();
    if (!preset) return;

    const confirm = this.elements.dialogConfirm;
    confirm.disabled = true;
    confirm.setAttribute('aria-busy', 'true');

    try {
      await this.callbacks.newCanvas(preset);
      this.newCanvasPresetLayers = cloneNewCanvasLayers(preset.presetLayers);
      if (this.elements.dialog.open) this.elements.dialog.close();
      this.refreshAll();
      this._notifySettingsChanged();
      this.showToast(`${preset.width} × ${preset.height} px のキャンバスを作成しました`);
    } catch (error) {
      this.showToast(
        error?.message || '新しいキャンバスの作成に失敗しました。',
        { error: true },
      );
    } finally {
      confirm.disabled = false;
      confirm.removeAttribute('aria-busy');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Editable brush/eraser presets                                      */
  /* ------------------------------------------------------------------ */

  openPresetDialog() {
    this._presetDialogTool = this.currentTool === 'eraser' ? 'eraser' : 'brush';
    this._presetDialogDraft = {
      brush: clonePresets(this.brushPresets),
      eraser: clonePresets(this.eraserPresets),
    };
    this._renderPresetDialog();
    if (typeof this.elements.presetDialog.showModal === 'function') {
      this.elements.presetDialog.showModal();
    }
  }

  _showPresetDialogTool(tool) {
    if (tool !== 'brush' && tool !== 'eraser') return;
    this._presetDialogTool = tool;
    this._renderPresetDialog();
  }

  _renderPresetDialog() {
    const e = this.elements;
    const tool = this._presetDialogTool;
    e.presetTabBrush.setAttribute('aria-selected', String(tool === 'brush'));
    e.presetTabEraser.setAttribute('aria-selected', String(tool === 'eraser'));
    const draft = this._presetDialogDraft[tool];
    e.presetSettingList.replaceChildren();

    for (const [index, preset] of draft.entries()) {
      const row = document.createElement('div');
      row.className = 'preset-setting-row';
      row.dataset.presetIndex = String(index);

      const nameField = document.createElement('label');
      nameField.className = 'preset-setting-field';
      nameField.append(document.createElement('span'));
      nameField.firstElementChild.textContent = '名前';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'preset-setting-name';
      nameInput.maxLength = 24;
      nameInput.value = preset.name;
      nameInput.autocomplete = 'off';
      nameInput.setAttribute('aria-label', `${tool === 'eraser' ? '消しゴム' : 'ブラシ'}プリセット ${index + 1} の名前`);
      nameField.append(nameInput);

      const sizeField = document.createElement('label');
      sizeField.className = 'preset-setting-field';
      sizeField.append(document.createElement('span'));
      sizeField.firstElementChild.textContent = 'サイズ (px)';
      const sizeLine = document.createElement('div');
      sizeLine.className = 'preset-size-line';
      const sizeInput = document.createElement('input');
      sizeInput.type = 'range';
      sizeInput.className = 'preset-setting-size';
      sizeInput.min = '1';
      sizeInput.max = '128';
      sizeInput.step = '1';
      sizeInput.value = String(preset.size);
      sizeInput.setAttribute('aria-label', `${tool === 'eraser' ? '消しゴム' : 'ブラシ'}プリセット ${index + 1} のサイズ`);
      const sizeOutput = document.createElement('output');
      sizeOutput.className = 'preset-size-output';
      sizeOutput.textContent = `${preset.size}px`;
      sizeLine.append(sizeInput, sizeOutput);
      sizeField.append(sizeLine);

      const colorField = document.createElement('label');
      colorField.className = 'preset-setting-field';
      colorField.append(document.createElement('span'));
      colorField.firstElementChild.textContent = '色';
      const colorLine = document.createElement('div');
      colorLine.className = 'preset-color-line';
      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.className = 'preset-setting-color';
      colorInput.value = preset.color;
      colorInput.setAttribute('aria-label', `${tool === 'eraser' ? '消しゴム' : 'ブラシ'}プリセット ${index + 1} の色`);
      const colorOutput = document.createElement('output');
      colorOutput.className = 'preset-color-output';
      colorOutput.textContent = preset.color.toUpperCase();
      colorLine.append(colorInput, colorOutput);
      colorField.append(colorLine);

      nameInput.addEventListener('input', () => {
        draft[index].name = nameInput.value;
      });
      sizeInput.addEventListener('input', () => {
        const size = Math.max(1, Math.min(128, Math.round(Number(sizeInput.value) || 1)));
        draft[index].size = size;
        sizeOutput.textContent = `${size}px`;
      });
      colorInput.addEventListener('input', () => {
        draft[index].color = normalizeHexColor(colorInput.value, draft[index].color);
        colorOutput.textContent = draft[index].color.toUpperCase();
      });

      row.append(nameField, sizeField, colorField);
      e.presetSettingList.append(row);
    }
  }

  _savePresetDialog() {
    let brush;
    let eraser;
    try {
      brush = normalizeBrushPresets(this._presetDialogDraft.brush, { strict: true });
      eraser = normalizeEraserPresets(this._presetDialogDraft.eraser, { strict: true });
    } catch (error) {
      this.showToast(error.message, { error: true });
      return;
    }

    this.brushPresets = brush;
    this.eraserPresets = eraser;
    if (this.elements.presetDialog.open) this.elements.presetDialog.close();
    this.refreshTools();
    this._notifySettingsChanged();
    this.showToast('ブラシ・消しゴムのプリセットを保存しました');
  }

  /* ------------------------------------------------------------------ */
  /* Custom screen-tone settings                                          */
  /* ------------------------------------------------------------------ */

  _setToneCustomDialogFields(custom) {
    const e = this.elements;
    e.toneCustomName.value = custom.name;
    e.toneCustomDotSize.value = String(custom.dotSize);
    e.toneCustomDotSizeOutput.textContent = `${custom.dotSize}px`;
    e.toneCustomSpacing.value = String(custom.spacing);
    e.toneCustomSpacingOutput.textContent = `${custom.spacing}px`;
    e.toneCustomGradientStart.value = String(custom.gradientStart);
    e.toneCustomGradientStartOutput.textContent = `${custom.gradientStart}%`;
    e.toneCustomGradientEnd.value = String(custom.gradientEnd);
    e.toneCustomGradientEndOutput.textContent = `${custom.gradientEnd}%`;
    e.toneCustomGradientAngle.value = String(custom.gradientAngle);
    e.toneCustomGradientAngleOutput.textContent = `${custom.gradientAngle}°`;
  }

  _readToneCustomDialogFields() {
    const e = this.elements;
    return {
      name: e.toneCustomName.value,
      dotSize: Number(e.toneCustomDotSize.value),
      spacing: Number(e.toneCustomSpacing.value),
      gradientStart: Number(e.toneCustomGradientStart.value),
      gradientEnd: Number(e.toneCustomGradientEnd.value),
      gradientAngle: Number(e.toneCustomGradientAngle.value),
    };
  }

  _refreshToneCustomDialogPreview() {
    const e = this.elements;
    const raw = this._readToneCustomDialogFields();
    e.toneCustomDotSizeOutput.textContent = `${raw.dotSize}px`;
    e.toneCustomSpacingOutput.textContent = `${raw.spacing}px`;
    e.toneCustomGradientStartOutput.textContent = `${raw.gradientStart}%`;
    e.toneCustomGradientEndOutput.textContent = `${raw.gradientEnd}%`;
    e.toneCustomGradientAngleOutput.textContent = `${raw.gradientAngle}°`;

    const custom = normalizeCustomTone(raw, { strict: false });
    const previewTone = normalizeTone({
      pattern: TONE_CUSTOM_PATTERN,
      density: this.tone.density,
      foreground: this.tone.foreground,
      background: this.tone.background,
      custom,
    });
    renderTonePreviewCanvas(e.toneCustomPreview, previewTone);
  }

  /** Open the settings dialog for a new user-defined dot-grid tone. */
  openToneCustomDialog() {
    const defaults = normalizeCustomTone({
      ...DEFAULT_CUSTOM_TONE,
      name: `自作${this.customTones.length + 1}`,
    });
    this._setToneCustomDialogFields(defaults);
    this._refreshToneCustomDialogPreview();

    const dialog = this.elements.toneCustomDialog;
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
  }

  _addCustomToneFromDialog() {
    let custom;
    try {
      custom = normalizeCustomTone(this._readToneCustomDialogFields(), {
        strict: true,
        prefix: 'profile.tone.custom',
      });
    } catch (error) {
      this.showToast(error.message, { error: true });
      return;
    }

    if (this.customTones.some((entry) => entry.name === custom.name)) {
      this.showToast(`同名の自作トーン「${custom.name}」が既にあります。`, { error: true });
      return;
    }

    this.setCustomTone(custom);
    if (this.elements.toneCustomDialog.open) this.elements.toneCustomDialog.close();
    this.showToast(`${custom.name} をパレットへ追加しました`);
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

    this.callbacks.activeLayerChanged?.();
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

      if (actionName === 'settings') {
        this.openLayerSettings(id);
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

  /* ------------------------------------------------------------------ */
  /* Layer settings sub-screen                                            */
  /* ------------------------------------------------------------------ */

  openLayerSettings(id) {
    const layer = this.layerManager.getLayer(id);
    if (!layer) return;

    this._selectLayer(id);

    const e = this.elements;
    this._layerSettingsLayerId = id;
    e.layerSettingsTitle.textContent = `レイヤー設定: ${layer.name}`;
    e.layerSettingsTarget.textContent = `対象: ${layer.name}`;
    e.layerSettingsKind.textContent = layer.kind === 'text' ? 'テキストレイヤー' : '描画レイヤー';
    e.layerSettingsName.value = layer.name;
    e.layerSettingsBlend.value = layer.blendMode;

    const opaquePercent = Math.round(layer.opacity * 100);
    e.layerSettingsOpacity.value = String(opaquePercent);
    e.layerSettingsOpacityOutput.textContent = `${opaquePercent}%`;
    e.layerSettingsTransparency.textContent = `透明 ${100 - opaquePercent}%`;

    e.layerSettingsEditLock.checked = layer.editLocked;
    e.layerSettingsPaintFields.hidden = layer.kind !== 'paint';
    if (layer.kind === 'paint') {
      e.layerSettingsColorLock.checked = layer.strokeColorLocked;
      e.layerSettingsFixedColor.value = layer.fixedColor;
    } else {
      e.layerSettingsColorLock.checked = false;
      e.layerSettingsFixedColor.value = DEFAULT_LAYER_FIXED_COLOR;
    }

    // Text controls reuse the same IDs and are populated from the active layer.
    this.refreshTextControls();

    if (typeof e.layerSettingsDialog.showModal === 'function') {
      e.layerSettingsDialog.showModal();
    } else {
      e.layerSettingsDialog.setAttribute('open', '');
    }
  }

  _closeLayerSettingsDialog() {
    const dialog = this.elements.layerSettingsDialog;
    if (dialog.open) dialog.close();
    else dialog.removeAttribute('open');
    this._layerSettingsLayerId = null;
  }

  _renderLayerSettingsOpacityFields() {
    const e = this.elements;
    const numeric = Number(e.layerSettingsOpacity.value);
    const opaquePercent = Number.isFinite(numeric)
      ? Math.max(0, Math.min(100, Math.round(numeric)))
      : 100;
    e.layerSettingsOpacityOutput.textContent = `${opaquePercent}%`;
    e.layerSettingsTransparency.textContent = `透明 ${100 - opaquePercent}%`;
  }

  _saveLayerSettingsDialog() {
    const id = this._layerSettingsLayerId;
    const layer = this.layerManager.getLayer(id);
    if (!layer) return;

    const e = this.elements;
    const nextName = String(e.layerSettingsName.value ?? '').trim();
    if (nextName.length < 1 || nextName.length > 40) {
      this.showToast('レイヤー名は1〜40文字で入力してください。', { error: true });
      return;
    }

    const rawOpacity = Number(e.layerSettingsOpacity.value);
    if (!Number.isInteger(rawOpacity) || rawOpacity < 0 || rawOpacity > 100) {
      this.showToast('不透明度は0〜100%の整数で指定してください。', { error: true });
      return;
    }
    const nextOpacity = rawOpacity / 100;

    const nextBlendMode = e.layerSettingsBlend.value;
    if (!LAYER_BLEND_MODES.some((mode) => mode.value === nextBlendMode)) {
      this.showToast('合成モードが不正です。', { error: true });
      return;
    }

    const nextEditLocked = Boolean(e.layerSettingsEditLock.checked);
    const nextStrokeColorLocked = layer.kind === 'paint'
      ? Boolean(e.layerSettingsColorLock.checked)
      : layer.strokeColorLocked;
    const nextFixedColor = layer.kind === 'paint'
      ? normalizeHexColor(e.layerSettingsFixedColor.value, layer.fixedColor)
      : layer.fixedColor;

    let nextText = null;
    let beforeText = null;
    if (layer.kind === 'text') {
      beforeText = layer.getTextSnapshot();
      const model = layer.text ?? { content: '', x: 0, y: 0, style: { ...DEFAULT_TEXT_STYLE } };
      nextText = {
        content: String(e.textContent.value ?? '').slice(0, MAX_TEXT_CONTENT_LENGTH),
        x: clampTextPosition(e.textX.value, this.layerManager.width, model.x ?? 0),
        y: clampTextPosition(e.textY.value, this.layerManager.height, model.y ?? 0),
        style: this._readTextStyleFromControls(layer),
      };
    }

    const nameChanged = nextName !== layer.name;
    const blendChanged = nextBlendMode !== layer.blendMode;
    const opacityChanged = Math.abs(nextOpacity - layer.opacity) > 1e-6;
    const editLockChanged = nextEditLocked !== layer.editLocked;
    const strokeLockChanged = layer.kind === 'paint'
      && nextStrokeColorLocked !== layer.strokeColorLocked;
    const fixedColorChanged = layer.kind === 'paint'
      && nextFixedColor !== layer.fixedColor;
    const textChanged = layer.kind === 'text'
      && JSON.stringify(beforeText) !== JSON.stringify(nextText);

    if (layer.kind === 'text' && layer.editLocked && textChanged) {
      this.showToast('編集ロック中のテキストレイヤーではテキスト設定を変更できません。', { error: true });
      return;
    }

    const changedCount = [
      nameChanged,
      blendChanged,
      opacityChanged,
      editLockChanged,
      strokeLockChanged,
      fixedColorChanged,
      textChanged,
    ].filter(Boolean).length;

    if (changedCount === 0) {
      this._closeLayerSettingsDialog();
      return;
    }

    let label;
    if (changedCount === 1) {
      if (nameChanged) label = `名前を変更: ${layer.name} → ${nextName}`;
      else if (blendChanged) {
        const labelValue = LAYER_BLEND_MODES.find((mode) => mode.value === nextBlendMode)?.label
          ?? nextBlendMode;
        label = `合成モードを変更: ${layer.name} → ${labelValue}`;
      } else if (opacityChanged) label = `不透明度を変更: ${layer.name}`;
      else if (editLockChanged) {
        label = nextEditLocked ? `編集をロック: ${layer.name}` : `編集ロックを解除: ${layer.name}`;
      } else if (strokeLockChanged) {
        label = nextStrokeColorLocked
          ? `ストローク色を固定: ${layer.name}`
          : `ストローク色の固定を解除: ${layer.name}`;
      } else if (fixedColorChanged) label = `固定色を変更: ${layer.name}`;
      else label = `テキストを変更: ${layer.name}`;
    } else {
      label = `レイヤー設定を変更: ${layer.name}`;
    }

    const originalName = layer.name;
    const originalBlendMode = layer.blendMode;
    const originalOpacity = layer.opacity;
    const originalEditLocked = layer.editLocked;
    const originalStrokeColorLocked = layer.strokeColorLocked;
    const originalFixedColor = layer.fixedColor;

    const applySettings = ({
      name,
      blendMode,
      opacity,
      editLocked,
      strokeColorLocked,
      fixedColor,
      text,
    }) => {
      this.layerManager.setName(id, name);
      this.layerManager.setBlendMode(id, blendMode);
      this.layerManager.setOpacity(id, opacity);
      this.layerManager.setEditLocked(id, editLocked);
      if (layer.kind === 'paint') {
        this.layerManager.setStrokeColorLocked(id, strokeColorLocked);
        this.layerManager.setFixedColor(id, fixedColor);
      }
      if (layer.kind === 'text' && text) {
        this.layerManager.setText(id, text);
      }
    };

    this._closeLayerSettingsDialog();
    this._applyCommand({
      label,
      redo: () => applySettings({
        name: nextName,
        blendMode: nextBlendMode,
        opacity: nextOpacity,
        editLocked: nextEditLocked,
        strokeColorLocked: nextStrokeColorLocked,
        fixedColor: nextFixedColor,
        text: nextText,
      }),
      undo: () => applySettings({
        name: originalName,
        blendMode: originalBlendMode,
        opacity: originalOpacity,
        editLocked: originalEditLocked,
        strokeColorLocked: originalStrokeColorLocked,
        fixedColor: originalFixedColor,
        text: beforeText,
      }),
    });
    this.showToast('レイヤー設定を保存しました');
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
    if (layer.editLocked) {
      this.showToast('編集ロック中のレイヤーは消去できません。ロックを解除してください。', { error: true });
      return;
    }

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
        layer.markRasterChanged();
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
