/**
 * Persisted standalone settings and preset snapshots.
 *
 * Settings live beside the workspace under the dedicated OPFS directory and
 * are also embedded in downloadable JSON backups. Validation is strict for
 * persisted/restored records so corrupt settings do not silently overwrite the
 * editor state.
 */

import {
  DEFAULT_BRUSH_SIZE,
  DEFAULT_COLOR_BOUNDARY,
  DEFAULT_LAYER_FIXED_COLOR,
  DEFAULT_PALETTE,
  LAYER_BLEND_MODES,
  MAX_BRUSH_SIZE,
  MAX_COLOR_BOUNDARY,
  MIN_BRUSH_SIZE,
  MIN_COLOR_BOUNDARY,
  normalizeHexColor,
} from './config.js';
import {
  defaultBrushPresets,
  defaultEraserPresets,
  normalizeBrushPresets,
  normalizeEraserPresets,
} from './presets.js';
import {
  DEFAULT_TONE,
  TONE_CUSTOM_PATTERN,
  normalizeCustomTone,
  normalizeTone,
} from './tone.js';
import { MIN_ZOOM, MAX_ZOOM } from './zoom.js';
import {
  MIN_SELECTION_ROTATION,
  MAX_SELECTION_ROTATION,
} from './selection-rotate.js';
import { dataUrlToBytes } from './encoding.js';

export const SETTINGS_FORMAT = 'canvas-studio-settings';
export const SETTINGS_VERSION = 1;
export const BACKUP_FORMAT = 'canvas-studio-backup';
export const BACKUP_VERSION = 1;

export const MAX_NEW_CANVAS_LAYER_NAME_LENGTH = 40;
export const MAX_NEW_CANVAS_PRESET_LAYERS = 128;

const TOOLS = new Set(['brush', 'eraser', 'lasso', 'color-select', 'layer-move']);

function boundedInteger(rawValue, fallback, min, max, label, strict) {
  if (rawValue === undefined || rawValue === null) {
    if (strict) throw new TypeError(`${label} is required.`);
    return fallback;
  }
  if (!Number.isInteger(rawValue) || rawValue < min || rawValue > max) {
    if (strict) throw new RangeError(`${label} must be an integer from ${min} to ${max}.`);
    return fallback;
  }
  return rawValue;
}

function defaultNewCanvasLayers() {
  return [{
    name: '背景',
    blendMode: 'normal',
    editLocked: false,
    strokeColorLocked: false,
    fixedColor: DEFAULT_LAYER_FIXED_COLOR,
    fill: '#ffffff',
    imageName: '',
    imageDataUrl: null,
  }];
}

function normalizePalette(rawPalette, strict) {
  if (rawPalette === undefined || rawPalette === null) {
    if (strict) throw new TypeError('settings.palette is required.');
    return {
      colors: DEFAULT_PALETTE.map((color) => ({
        value: color.value,
        name: color.name,
        removable: false,
      })),
      selectedColor: DEFAULT_PALETTE[0]?.value ?? '#000000',
    };
  }
  if (typeof rawPalette !== 'object' || !Array.isArray(rawPalette.colors)) {
    if (strict) throw new TypeError('settings.palette must contain a colors array.');
    return {
      colors: DEFAULT_PALETTE.map((color) => ({
        value: color.value,
        name: color.name,
        removable: false,
      })),
      selectedColor: DEFAULT_PALETTE[0]?.value ?? '#000000',
    };
  }

  const colors = [];
  const seen = new Set();
  for (const [index, rawColor] of rawPalette.colors.entries()) {
    if (rawColor === null || typeof rawColor !== 'object') {
      if (strict) throw new TypeError(`settings.palette.colors[${index}] must be an object.`);
      continue;
    }
    const value = normalizeHexColor(rawColor.value, '');
    if (!value) {
      if (strict) throw new TypeError(`settings.palette.colors[${index}].value must be a hex color.`);
      continue;
    }
    if (seen.has(value)) {
      if (strict) throw new RangeError(`settings.palette.colors contains duplicate ${value}.`);
      continue;
    }
    let name = rawColor.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 64) {
      if (strict) {
        throw new TypeError(`settings.palette.colors[${index}].name must be 1 to 64 characters.`);
      }
      name = value.toUpperCase();
    } else {
      name = name.trim();
    }
    if (strict && typeof rawColor.removable !== 'boolean') {
      throw new TypeError(`settings.palette.colors[${index}].removable must be a boolean.`);
    }
    seen.add(value);
    colors.push({ value, name, removable: Boolean(rawColor.removable) });
  }

  if (colors.length === 0) {
    if (strict) throw new RangeError('settings.palette must contain at least one color.');
    return {
      colors: DEFAULT_PALETTE.map((color) => ({
        value: color.value,
        name: color.name,
        removable: false,
      })),
      selectedColor: DEFAULT_PALETTE[0]?.value ?? '#000000',
    };
  }

  let selectedColor = normalizeHexColor(rawPalette.selectedColor, '');
  if (!selectedColor) {
    if (strict) throw new TypeError('settings.palette.selectedColor must be a hex color.');
    selectedColor = colors[0].value;
  }

  return { colors, selectedColor };
}

function normalizeNewCanvasLayer(rawLayer, index, strict) {
  if (rawLayer === null || typeof rawLayer !== 'object') {
    if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}] must be an object.`);
    return {
      name: `レイヤー ${index + 1}`,
      blendMode: 'normal',
      editLocked: false,
      strokeColorLocked: false,
      fixedColor: DEFAULT_LAYER_FIXED_COLOR,
      fill: null,
      imageName: '',
      imageDataUrl: null,
    };
  }

  let name = rawLayer.name;
  if (typeof name !== 'string') {
    if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}].name must be a string.`);
    name = `レイヤー ${index + 1}`;
  }
  name = name.trim();
  if (name.length === 0 || name.length > MAX_NEW_CANVAS_LAYER_NAME_LENGTH) {
    if (strict) {
      throw new RangeError(
        `settings.newCanvasPresetLayers[${index}].name must be 1 to ${MAX_NEW_CANVAS_LAYER_NAME_LENGTH} characters.`,
      );
    }
    name = `レイヤー ${index + 1}`;
  }

  const blendMode = rawLayer.blendMode ?? 'normal';
  if (!LAYER_BLEND_MODES.some((mode) => mode.value === blendMode)) {
    if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}].blendMode is invalid.`);
  }
  const validBlendMode = LAYER_BLEND_MODES.some((mode) => mode.value === blendMode)
    ? blendMode
    : 'normal';

  if (strict && typeof rawLayer.editLocked !== 'boolean') {
    throw new TypeError(`settings.newCanvasPresetLayers[${index}].editLocked must be a boolean.`);
  }
  if (strict && typeof rawLayer.strokeColorLocked !== 'boolean') {
    throw new TypeError(`settings.newCanvasPresetLayers[${index}].strokeColorLocked must be a boolean.`);
  }

  let fixedColor = normalizeHexColor(rawLayer.fixedColor, '');
  if (!fixedColor) {
    if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}].fixedColor must be a hex color.`);
    fixedColor = DEFAULT_LAYER_FIXED_COLOR;
  }

  let fill = rawLayer.fill ?? null;
  if (fill !== null) {
    fill = normalizeHexColor(fill, '');
    if (!fill) {
      if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}].fill must be a hex color or null.`);
      fill = null;
    }
  }

  let imageName = rawLayer.imageName ?? '';
  if (typeof imageName !== 'string') {
    if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}].imageName must be a string.`);
    imageName = '';
  }
  if (imageName.length > 255) {
    if (strict) throw new RangeError(`settings.newCanvasPresetLayers[${index}].imageName is too long.`);
    imageName = imageName.slice(0, 255);
  }

  let imageDataUrl = rawLayer.imageDataUrl ?? null;
  if (imageDataUrl !== null) {
    if (typeof imageDataUrl !== 'string') {
      if (strict) throw new TypeError(`settings.newCanvasPresetLayers[${index}].imageDataUrl must be a string or null.`);
      imageDataUrl = null;
    } else {
      try {
        const decoded = dataUrlToBytes(imageDataUrl);
        if (decoded.bytes.length === 0) throw new Error('empty image');
      } catch {
        if (strict) {
          throw new TypeError(
            `settings.newCanvasPresetLayers[${index}].imageDataUrl must be base64 image data.`,
          );
        }
        imageDataUrl = null;
      }
    }
  }

  return {
    name,
    blendMode: validBlendMode,
    editLocked: Boolean(rawLayer.editLocked),
    strokeColorLocked: Boolean(rawLayer.strokeColorLocked),
    fixedColor,
    fill,
    imageName,
    imageDataUrl,
  };
}

/**
 * Validate and normalize the settings snapshot stored in OPFS and backups.
 * @param {unknown} rawSettings
 * @param {{ strict?: boolean }} [options]
 */
export function normalizeSettings(rawSettings, { strict = true } = {}) {
  if (rawSettings === null || typeof rawSettings !== 'object') {
    if (strict) throw new TypeError('settings must be an object.');
    rawSettings = {};
  }

  const brushSize = boundedInteger(
    rawSettings.brushSize,
    DEFAULT_BRUSH_SIZE,
    MIN_BRUSH_SIZE,
    MAX_BRUSH_SIZE,
    'settings.brushSize',
    strict,
  );

  const tool = rawSettings.currentTool ?? rawSettings.tool ?? 'brush';
  if (!TOOLS.has(tool)) {
    if (strict) throw new TypeError('settings.currentTool must be a supported tool.');
  }
  const currentTool = TOOLS.has(tool) ? tool : 'brush';

  const brushPresets = normalizeBrushPresets(rawSettings.brushPresets ?? defaultBrushPresets(), {
    strict,
    prefix: 'settings.brushPresets',
  });
  const eraserPresets = normalizeEraserPresets(rawSettings.eraserPresets ?? defaultEraserPresets(), {
    strict,
    prefix: 'settings.eraserPresets',
  });

  const palette = normalizePalette(rawSettings.palette, strict);

  const rawTone = rawSettings.tone ?? DEFAULT_TONE;
  const tone = normalizeTone(rawTone, { strict });
  if (strict && typeof rawSettings.toneSelected !== 'boolean') {
    throw new TypeError('settings.toneSelected must be a boolean.');
  }
  const toneSelected = Boolean(rawSettings.toneSelected);

  const rawCustomTones = rawSettings.customTones ?? [];
  if (!Array.isArray(rawCustomTones)) {
    if (strict) throw new TypeError('settings.customTones must be an array.');
  }
  const customTones = [];
  const customToneNames = new Set();
  for (const [index, rawCustom] of Array.isArray(rawCustomTones) ? rawCustomTones.entries() : []) {
    const custom = normalizeCustomTone(rawCustom, {
      strict,
      prefix: `settings.customTones[${index}]`,
    });
    if (customToneNames.has(custom.name)) {
      if (strict) throw new RangeError(`settings.customTones contains duplicate name ${custom.name}.`);
      continue;
    }
    customToneNames.add(custom.name);
    customTones.push(custom);
  }
  if (
    tone.pattern === TONE_CUSTOM_PATTERN
    && tone.custom
    && !customTones.some((entry) => entry.name === tone.custom.name)
  ) {
    customTones.push({ ...tone.custom });
  }

  const colorBoundary = boundedInteger(
    rawSettings.colorBoundary,
    DEFAULT_COLOR_BOUNDARY,
    MIN_COLOR_BOUNDARY,
    MAX_COLOR_BOUNDARY,
    'settings.colorBoundary',
    strict,
  );

  const zoom = boundedInteger(
    rawSettings.zoom,
    100,
    MIN_ZOOM,
    MAX_ZOOM,
    'settings.zoom',
    strict,
  );

  const selectionRotationAngle = boundedInteger(
    rawSettings.selectionRotationAngle,
    90,
    MIN_SELECTION_ROTATION,
    MAX_SELECTION_ROTATION,
    'settings.selectionRotationAngle',
    strict,
  );

  let newCanvasPresetLayers;
  if (!Array.isArray(rawSettings.newCanvasPresetLayers)) {
    if (strict) throw new TypeError('settings.newCanvasPresetLayers must be an array.');
    newCanvasPresetLayers = defaultNewCanvasLayers();
  } else {
    if (
      rawSettings.newCanvasPresetLayers.length < 1
      || rawSettings.newCanvasPresetLayers.length > MAX_NEW_CANVAS_PRESET_LAYERS
    ) {
      if (strict) {
        throw new RangeError(
          `settings.newCanvasPresetLayers must contain 1 to ${MAX_NEW_CANVAS_PRESET_LAYERS} layers.`,
        );
      }
      newCanvasPresetLayers = defaultNewCanvasLayers();
    } else {
      newCanvasPresetLayers = rawSettings.newCanvasPresetLayers.map((layer, index) =>
        normalizeNewCanvasLayer(layer, index, strict),
      );
    }
  }

  return {
    brushSize,
    currentTool,
    brushPresets,
    eraserPresets,
    palette,
    tone: { ...tone, custom: tone.custom ? { ...tone.custom } : null },
    toneSelected,
    customTones: customTones.map((custom) => ({ ...custom })),
    colorBoundary,
    zoom,
    selectionRotationAngle,
    newCanvasPresetLayers,
  };
}

/** Validate the JSON record stored as canvas-studio/settings.json. */
export function validateSettingsRecord(record) {
  if (record === null || typeof record !== 'object') {
    throw new Error('保存された設定の形式が不正です。');
  }
  if (record.format !== SETTINGS_FORMAT || record.version !== SETTINGS_VERSION) {
    throw new Error('保存された設定の形式またはバージョンが不正です。');
  }
  return normalizeSettings(record.settings, { strict: true });
}

/** Wrap normalized settings with metadata for OPFS storage. */
export function buildSettingsRecord(settings, savedAt = new Date().toISOString()) {
  return {
    format: SETTINGS_FORMAT,
    version: SETTINGS_VERSION,
    savedAt,
    settings: normalizeSettings(settings, { strict: true }),
  };
}
