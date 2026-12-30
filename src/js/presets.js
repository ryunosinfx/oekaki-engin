/**
 * Editable five-slot brush/eraser presets.
 *
 * A preset stores a display name, a brush diameter (1..128 px), and a hex
 * color. Brush presets select both diameter and solid color; eraser presets
 * select diameter and remember/display their color while erasing remains
 * transparent.
 */

import {
  DEFAULT_BRUSH_PRESETS,
  DEFAULT_ERASER_PRESETS,
  MAX_BRUSH_SIZE,
  MAX_PRESET_NAME_LENGTH,
  MIN_BRUSH_SIZE,
  MIN_PRESET_NAME_LENGTH,
  PRESET_COUNT,
  normalizeHexColor,
} from './config.js';

/** Return deep copies of a preset array. */
export function clonePresets(presets) {
  return presets.map((preset) => ({ name: preset.name, size: preset.size, color: preset.color }));
}

export function defaultBrushPresets() {
  return clonePresets(DEFAULT_BRUSH_PRESETS);
}

export function defaultEraserPresets() {
  return clonePresets(DEFAULT_ERASER_PRESETS);
}

function normalizeColor(value, prefix, strict) {
  if (typeof value !== 'string') {
    if (strict) throw new TypeError(`${prefix} must be a hex color string.`);
    return '#111827';
  }
  const trimmed = value.trim();
  if (!/^#[0-9a-fA-F]{3}$/.test(trimmed) && !/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    if (strict) throw new TypeError(`${prefix} must be a hex color (#rgb or #rrggbb).`);
    return '#111827';
  }
  return normalizeHexColor(trimmed);
}

function normalizePresetEntry(raw, prefix, strict) {
  if (raw === null || typeof raw !== 'object') {
    if (strict) throw new TypeError(`${prefix} must be an object.`);
    raw = {};
  }

  let name = raw.name;
  if (typeof name !== 'string') {
    if (strict) throw new TypeError(`${prefix}.name must be a string.`);
    name = 'プリセット';
  }
  name = name.trim();
  if (name.length < MIN_PRESET_NAME_LENGTH || name.length > MAX_PRESET_NAME_LENGTH) {
    if (strict) {
      throw new RangeError(
        `${prefix}.name must be ${MIN_PRESET_NAME_LENGTH} to ${MAX_PRESET_NAME_LENGTH} characters.`,
      );
    }
    name = 'プリセット';
  }

  const sizeValue = raw.size;
  if (!Number.isInteger(sizeValue) || sizeValue < MIN_BRUSH_SIZE || sizeValue > MAX_BRUSH_SIZE) {
    if (strict) {
      throw new RangeError(`${prefix}.size must be an integer from ${MIN_BRUSH_SIZE} to ${MAX_BRUSH_SIZE}.`);
    }
  }
  const size = Number.isInteger(sizeValue)
    ? Math.max(MIN_BRUSH_SIZE, Math.min(MAX_BRUSH_SIZE, sizeValue))
    : 8;

  const color = normalizeColor(raw.color, `${prefix}.color`, strict);
  return { name, size, color };
}

/** Validate/normalize exactly five preset entries. */
export function normalizePresetList(rawPresets, defaults, { strict = false, prefix = 'presets' } = {}) {
  if (rawPresets === undefined || rawPresets === null) return clonePresets(defaults);
  if (!Array.isArray(rawPresets)) {
    if (strict) throw new TypeError(`${prefix} must be an array.`);
    return clonePresets(defaults);
  }
  if (strict && rawPresets.length !== PRESET_COUNT) {
    throw new RangeError(`${prefix} must contain exactly ${PRESET_COUNT} presets.`);
  }
  if (rawPresets.length !== PRESET_COUNT) return clonePresets(defaults);
  return rawPresets.map((raw, index) =>
    normalizePresetEntry(raw, `${prefix}[${index}]`, strict),
  );
}

export function normalizeBrushPresets(rawPresets, options = {}) {
  return normalizePresetList(rawPresets, DEFAULT_BRUSH_PRESETS, {
    prefix: options.prefix ?? 'brushPresets',
    strict: options.strict ?? false,
  });
}

export function normalizeEraserPresets(rawPresets, options = {}) {
  return normalizePresetList(rawPresets, DEFAULT_ERASER_PRESETS, {
    prefix: options.prefix ?? 'eraserPresets',
    strict: options.strict ?? false,
  });
}

/** Find the preset matching the current diameter/color (or -1). */
export function findActivePresetIndex(presets, brushSize, selectedColor, toneSelected) {
  if (toneSelected) return -1;
  return presets.findIndex(
    (preset) => preset.size === brushSize
      && normalizeHexColor(selectedColor) === preset.color,
  );
}
