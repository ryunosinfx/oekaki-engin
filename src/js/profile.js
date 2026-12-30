/**
 * Validation and normalization for embeddings of Canvas Studio.
 *
 * This module is DOM-independent. It turns a host application's profile into
 * the initial layer, palette, tool, and canvas configuration used by mountStudio.
 */

import {
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_BRUSH_SIZE,
  DEFAULT_CANVAS_SIZE,
  DEFAULT_COLOR_BOUNDARY,
  DEFAULT_LAYER_FIXED_COLOR,
  DEFAULT_LAYER_NAME,
  DEFAULT_PALETTE,
  LAYER_BLEND_MODES,
  MAX_BRUSH_SIZE,
  MAX_COLOR_BOUNDARY,
  MIN_BRUSH_SIZE,
  MIN_COLOR_BOUNDARY,
  normalizeHexColor,
  validateCanvasSize,
} from './config.js';
import { normalizeTextItem } from './svg-text.js';
import { normalizeCustomTone, normalizeTone } from './tone.js';
import {
  normalizeBrushPresets,
  normalizeEraserPresets,
} from './presets.js';
import { DEFAULT_ZOOM, MAX_ZOOM, MIN_ZOOM } from './zoom.js';

const BLEND_MODES = Object.values(LAYER_BLEND_MODES).reduce((map, entry) => {
  map.set(entry.value, entry.value);
  map.set(entry.label, entry.value);
  return map;
}, new Map());

const TOOLS = new Set(['brush', 'eraser', 'lasso', 'color-select', 'layer-move']);
const MAX_LAYER_NAME_LENGTH = 40;

/**
 * Resolve the image/canvas size and profile for an app or embedded widget.
 * @param {{ imageSize?: {width?: number, height?: number}, profile?: object }} [options]
 * @returns {{ imageSize: {width: number, height: number}, profile: object }}
 */
export function resolveStudioOptions(options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('Canvas Studio options must be an object.');
  }

  const imageSize = resolveImageSize(options.imageSize);
  const profile = normalizeProfile(options.profile, imageSize);

  return { imageSize, profile };
}

/**
 * Validate image dimensions. Defaults to the normal 1024 × 1024 document.
 * @param {{width?: number, height?: number}} [imageSize]
 * @returns {{ width: number, height: number }}
 */
export function resolveImageSize(imageSize = DEFAULT_CANVAS_SIZE) {
  if (imageSize === null || typeof imageSize !== 'object') {
    throw new TypeError('imageSize must be an object with width and height.');
  }

  const width = imageSize.width ?? DEFAULT_CANVAS_SIZE.width;
  const height = imageSize.height ?? DEFAULT_CANVAS_SIZE.height;
  const validation = validateCanvasSize(width, height);
  if (!validation.valid) throw new RangeError(validation.error);

  return { width: validation.width, height: validation.height };
}

/**
 * Normalize a host profile.
 *
 * @param {{
 *   layers?: Array<{
 *     name?: string,
 *     blendMode?: string,
 *     strokeColorLocked?: boolean,
 *     fixedColor?: string,
 *     opacity?: number,
 *     visible?: boolean,
 *     fill?: string | null,
 *     offsetX?: number,
 *     offsetY?: number,
 *     kind?: 'paint' | 'text',
 *     text?: {
 *       content?: string,
 *       x?: number,
 *       y?: number,
 *       style?: object
 *     }
 *   }>,
 *   activeLayer?: number | string,
 *   palette?: Array<string | { value: string, name?: string }>,
 *   color?: string,
 *   tone?: {
 *     pattern?: string,
 *     density?: number,
 *     foreground?: string,
 *     background?: string,
 *     custom?: {
 *       name?: string,
 *       dotSize?: number,
 *       spacing?: number,
 *       gradientStart?: number,
 *       gradientEnd?: number,
 *       gradientAngle?: number
 *     }
 *   },
 *   customTones?: Array<{
 *     name?: string,
 *     dotSize?: number,
 *     spacing?: number,
 *     gradientStart?: number,
 *     gradientEnd?: number,
 *     gradientAngle?: number
 *   }>,
 *   toneSelected?: boolean,
 *   brushSize?: number,
 *   colorBoundary?: number,
 *   tool?: string
 * }} [profile]
 * @returns {{
 *   layers: Array<{
 *     name: string,
 *     blendMode: 'normal' | 'multiply' | 'subtract',
 *     strokeColorLocked: boolean,
 *     fixedColor: string,
 *     opacity: number,
 *     visible: boolean,
 *     fill: string | null,
 *     offsetX: number,
 *     offsetY: number,
 *     kind: 'paint' | 'text',
 *     text: object | null
 *   }>,
 *   activeLayerIndex: number,
 *   palette: Array<{ value: string, name: string }>,
 *   color: string,
 *   tone: {
 *     pattern: string,
 *     density: number,
 *     foreground: string,
 *     background: string,
 *     custom: object | null
 *   },
 *   toneSelected: boolean,
 *   customTones: Array<object>,
 *   brushSize: number,
 *   brushPresets: Array<{name: string, size: number, color: string}>,
 *   eraserPresets: Array<{name: string, size: number, color: string}>,
 *   zoom: number,
 *   colorBoundary: number,
 *   tool: 'brush' | 'eraser' | 'lasso' | 'color-select' | 'layer-move'
 * }}
 */
export function normalizeProfile(profile, imageSize = DEFAULT_CANVAS_SIZE) {
  if (profile === undefined) profile = {};
  if (profile === null || typeof profile !== 'object') {
    throw new TypeError('profile must be an object.');
  }

  const rawLayers = profile.layers;
  let rawLayerSpecs;

  if (rawLayers === undefined) {
    rawLayerSpecs = [{ name: DEFAULT_LAYER_NAME, fill: DEFAULT_BACKGROUND_COLOR }];
  } else {
    if (!Array.isArray(rawLayers) || rawLayers.length === 0) {
      throw new TypeError('profile.layers must contain at least one layer.');
    }
    rawLayerSpecs = rawLayers;
  }

  const resolvedImageSize = resolveImageSize(imageSize);
  const layers = rawLayerSpecs.map((rawLayer, index) => normalizeLayer(rawLayer, index, resolvedImageSize));

  const activeLayerIndex = resolveActiveLayer(profile.activeLayer, layers);
  const palette = normalizePalette(profile.palette);
  const color = normalizeRequiredColor(profile.color ?? palette[0]?.value, 'profile.color');
  const brushSize = resolveBoundedInteger(
    profile.brushSize ?? DEFAULT_BRUSH_SIZE,
    MIN_BRUSH_SIZE,
    MAX_BRUSH_SIZE,
    'profile.brushSize',
  );
  const brushPresets = normalizeBrushPresets(profile.brushPresets, {
    strict: profile.brushPresets !== undefined,
    prefix: 'profile.brushPresets',
  });
  const eraserPresets = normalizeEraserPresets(profile.eraserPresets, {
    strict: profile.eraserPresets !== undefined,
    prefix: 'profile.eraserPresets',
  });

  const zoomValue = profile.zoom ?? DEFAULT_ZOOM;
  if (!Number.isInteger(zoomValue) || zoomValue < MIN_ZOOM || zoomValue > MAX_ZOOM) {
    throw new RangeError(`profile.zoom must be an integer from ${MIN_ZOOM} to ${MAX_ZOOM}.`);
  }

  const colorBoundary = resolveBoundedInteger(
    profile.colorBoundary ?? DEFAULT_COLOR_BOUNDARY,
    MIN_COLOR_BOUNDARY,
    MAX_COLOR_BOUNDARY,
    'profile.colorBoundary',
  );

  const tone = normalizeTone(profile.tone, { strict: profile.tone !== undefined });

  let customTones = [];
  if (profile.customTones !== undefined) {
    if (!Array.isArray(profile.customTones)) {
      throw new TypeError('profile.customTones must be an array.');
    }
    customTones = profile.customTones.map((entry, index) =>
      normalizeCustomTone(entry, {
        strict: true,
        prefix: `profile.customTones[${index}]`,
      }),
    );
  }

  const toneSelected = profile.toneSelected ?? false;
  if (typeof toneSelected !== 'boolean') {
    throw new TypeError('profile.toneSelected must be a boolean.');
  }

  const tool = profile.tool ?? 'brush';
  if (!TOOLS.has(tool)) {
    throw new TypeError(
      'profile.tool must be one of "brush", "eraser", "lasso", "color-select", or "layer-move".',
    );
  }

  return {
    layers,
    activeLayerIndex,
    palette,
    color,
    tone,
    toneSelected,
    customTones,
    brushSize,
    brushPresets,
    eraserPresets,
    zoom: zoomValue,
    colorBoundary,
    tool,
  };
}

function normalizeLayer(rawLayer, index, imageSize) {
  if (rawLayer === null || typeof rawLayer !== 'object') {
    throw new TypeError(`profile.layers[${index}] must be an object.`);
  }

  const fallbackName = index === 0 ? DEFAULT_LAYER_NAME : `レイヤー ${index + 1}`;
  const rawName = rawLayer.name ?? fallbackName;
  if (typeof rawName !== 'string') {
    throw new TypeError(`profile.layers[${index}].name must be a string.`);
  }

  const name = rawName.trim();
  if (name.length === 0 || name.length > MAX_LAYER_NAME_LENGTH) {
    throw new RangeError(
      `profile.layers[${index}].name must be 1 to ${MAX_LAYER_NAME_LENGTH} characters.`,
    );
  }

  const rawBlendMode = rawLayer.blendMode ?? 'normal';
  const blendMode = typeof rawBlendMode === 'string'
    ? BLEND_MODES.get(rawBlendMode.trim())
    : undefined;
  if (!blendMode) {
    throw new TypeError(
      `profile.layers[${index}].blendMode must be "normal", "multiply", or "subtract".`,
    );
  }

  const strokeColorLocked = rawLayer.strokeColorLocked ?? false;
  if (typeof strokeColorLocked !== 'boolean') {
    throw new TypeError(
      `profile.layers[${index}].strokeColorLocked must be a boolean.`,
    );
  }

  const editLocked = rawLayer.editLocked ?? false;
  if (typeof editLocked !== 'boolean') {
    throw new TypeError(
      `profile.layers[${index}].editLocked must be a boolean.`,
    );
  }

  const fixedColor = rawLayer.fixedColor === undefined
    ? DEFAULT_LAYER_FIXED_COLOR
    : normalizeRequiredColor(rawLayer.fixedColor, `profile.layers[${index}].fixedColor`);

  const opacity = rawLayer.opacity ?? 1;
  if (typeof opacity !== 'number' || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    throw new RangeError(`profile.layers[${index}].opacity must be between 0 and 1.`);
  }

  const rawKind = rawLayer.kind ?? 'paint';
  if (rawKind !== 'paint' && rawKind !== 'text') {
    throw new TypeError(
      `profile.layers[${index}].kind must be "paint" or "text".`,
    );
  }

  let text = null;
  if (rawKind === 'text') {
    text = normalizeTextItem(rawLayer.text ?? {}, imageSize, { strict: true });
  } else if (rawLayer.text !== undefined) {
    throw new TypeError(
      `profile.layers[${index}].text is only valid for a text layer.`,
    );
  }

  const visible = rawLayer.visible ?? true;
  if (typeof visible !== 'boolean') {
    throw new TypeError(`profile.layers[${index}].visible must be a boolean.`);
  }

  const offsetLimitX = Math.max(0, imageSize.width - 1);
  const offsetLimitY = Math.max(0, imageSize.height - 1);
  const offsetX = rawLayer.offsetX === undefined
    ? 0
    : resolveBoundedInteger(
      rawLayer.offsetX,
      -offsetLimitX,
      offsetLimitX,
      `profile.layers[${index}].offsetX`,
    );
  const offsetY = rawLayer.offsetY === undefined
    ? 0
    : resolveBoundedInteger(
      rawLayer.offsetY,
      -offsetLimitY,
      offsetLimitY,
      `profile.layers[${index}].offsetY`,
    );

  let fill = null;
  if (Object.prototype.hasOwnProperty.call(rawLayer, 'fill')) {
    if (rawLayer.fill !== null) {
      fill = normalizeRequiredColor(rawLayer.fill, `profile.layers[${index}].fill`);
    }
  } else if (index === 0) {
    // The first layer is the paper background unless the host explicitly
    // passes fill: null for a transparent base.
    fill = DEFAULT_BACKGROUND_COLOR;
  }

  return {
    name,
    blendMode,
    strokeColorLocked,
    editLocked,
    fixedColor,
    opacity,
    visible,
    fill,
    offsetX,
    offsetY,
    kind: rawKind,
    text,
  };
}

function resolveActiveLayer(activeLayer, layers) {
  if (activeLayer === undefined) return layers.length - 1;

  if (typeof activeLayer === 'number') {
    if (!Number.isInteger(activeLayer) || activeLayer < 0 || activeLayer >= layers.length) {
      throw new RangeError(
        `profile.activeLayer index must be between 0 and ${layers.length - 1}.`,
      );
    }
    return activeLayer;
  }

  if (typeof activeLayer === 'string') {
    const name = activeLayer.trim();
    const index = layers.findIndex((layer) => layer.name === name);
    if (index < 0) {
      throw new RangeError(`profile.activeLayer name "${name}" does not exist.`);
    }
    return index;
  }

  throw new TypeError('profile.activeLayer must be a layer index or layer name.');
}

function normalizePalette(rawPalette) {
  if (rawPalette === undefined) {
    return DEFAULT_PALETTE.map((entry) => ({ value: entry.value, name: entry.name }));
  }

  if (!Array.isArray(rawPalette) || rawPalette.length === 0) {
    throw new TypeError('profile.palette must contain at least one color.');
  }

  return rawPalette.map((rawEntry, index) => {
    const isObject = rawEntry !== null && typeof rawEntry === 'object';
    const rawValue = isObject ? rawEntry.value : rawEntry;
    const value = normalizeRequiredColor(rawValue, `profile.palette[${index}]`);

    if (isObject && rawEntry.name !== undefined && typeof rawEntry.name !== 'string') {
      throw new TypeError(`profile.palette[${index}].name must be a string.`);
    }

    return {
      value,
      name: isObject && rawEntry.name ? rawEntry.name : value.toUpperCase(),
    };
  });
}

function normalizeRequiredColor(value, label) {
  const normalized = normalizeHexColor(value, '');
  if (!normalized) {
    throw new TypeError(`${label} must be a CSS hex color such as "#112233".`);
  }
  return normalized;
}

function resolveBoundedInteger(value, minimum, maximum, label) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < minimum || numeric > maximum) {
    throw new RangeError(
      `${label} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
  return numeric;
}
