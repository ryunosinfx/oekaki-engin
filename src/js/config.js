/**
 * Application-wide defaults and small validation helpers.
 * This module has no DOM dependencies and can be reused in other projects.
 */

export const DEFAULT_CANVAS_SIZE = Object.freeze({ width: 1024, height: 1024 });
export const MIN_CANVAS_SIZE = 1;
export const MAX_CANVAS_SIZE = 4096;

export const DEFAULT_BRUSH_SIZE = 8;
export const MIN_BRUSH_SIZE = 1;
export const MAX_BRUSH_SIZE = 128;

/** Five editable brush/eraser size presets: name, diameter, and fixed color. */
export const PRESET_COUNT = 5;
export const MIN_PRESET_NAME_LENGTH = 1;
export const MAX_PRESET_NAME_LENGTH = 24;

export const DEFAULT_BRUSH_PRESETS = Object.freeze([
  { name: '細', size: 2, color: '#111827' },
  { name: '標準', size: 8, color: '#111827' },
  { name: '中', size: 16, color: '#ef4444' },
  { name: '太', size: 32, color: '#3b82f6' },
  { name: '特大', size: 64, color: '#111827' },
]);

export const DEFAULT_ERASER_PRESETS = Object.freeze([
  { name: '細', size: 2, color: '#94a3b8' },
  { name: '標準', size: 8, color: '#94a3b8' },
  { name: '中', size: 16, color: '#facc15' },
  { name: '太', size: 32, color: '#f97316' },
  { name: '特大', size: 64, color: '#ef4444' },
]);

export const HISTORY_LIMIT = 60;

/** Standalone multi-image tabs are bounded to keep per-tab state manageable. */
export const MAX_TAB_COUNT = 8;
/** Approximate retained image-cache budget for standalone tabs (256 MiB). */
export const MAX_TAB_MEMORY_BYTES = 256 * 1024 * 1024;

export const DEFAULT_LAYER_NAME = '背景';
export const DEFAULT_BACKGROUND_COLOR = '#ffffff';

export const DEFAULT_LAYER_FIXED_COLOR = '#111827';

/** Layer composite modes offered in the UI. */
export const LAYER_BLEND_MODES = Object.freeze([
  { value: 'normal', label: 'そのまま' },
  { value: 'multiply', label: '乗算' },
  { value: 'subtract', label: '減算' },
]);

/** Color-selection boundary threshold: color differences of n steps or more are boundaries. */
export const MIN_COLOR_BOUNDARY = 1;
export const MAX_COLOR_BOUNDARY = 255;
export const DEFAULT_COLOR_BOUNDARY = 24;

/**
 * Starting palette. Every entry has a stable hex value and a human-readable name.
 * @type {ReadonlyArray<{value: string, name: string}>}
 */
export const DEFAULT_PALETTE = Object.freeze([
  { value: '#111827', name: 'インクブラック' },
  { value: '#ffffff', name: 'ホワイト' },
  { value: '#ef4444', name: 'レッド' },
  { value: '#f97316', name: 'オレンジ' },
  { value: '#facc15', name: 'イエロー' },
  { value: '#22c55e', name: 'グリーン' },
  { value: '#06b6d4', name: 'シアン' },
  { value: '#3b82f6', name: 'ブルー' },
  { value: '#8b5cf6', name: 'パープル' },
  { value: '#ec4899', name: 'ピンク' },
  { value: '#92400e', name: 'ブラウン' },
  { value: '#94a3b8', name: 'グレー' },
]);

/**
 * Normalize a CSS hex color to lowercase `#rrggbb`.
 * Accepts `#rgb` and `#rrggbb`; returns the fallback for anything else.
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeHexColor(value, fallback = '#000000') {
  if (typeof value !== 'string') return fallback;

  const normalized = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(normalized)) return normalized;

  if (/^#[0-9a-f]{3}$/.test(normalized)) {
    return `#${normalized[1]}${normalized[1]}${normalized[2]}${normalized[2]}${normalized[3]}${normalized[3]}`;
  }

  return fallback;
}

/**
 * Validate a requested canvas size.
 * @param {unknown} width
 * @param {unknown} height
 * @returns {{valid: true, width: number, height: number} | {valid: false, error: string}}
 */
export function validateCanvasSize(width, height) {
  const w = Number(width);
  const h = Number(height);

  if (!Number.isInteger(w) || !Number.isInteger(h)) {
    return {
      valid: false,
      error: `幅と高さは ${MIN_CANVAS_SIZE}〜${MAX_CANVAS_SIZE} の整数で入力してください。`,
    };
  }

  if (w < MIN_CANVAS_SIZE || w > MAX_CANVAS_SIZE || h < MIN_CANVAS_SIZE || h > MAX_CANVAS_SIZE) {
    return {
      valid: false,
      error: `幅と高さは ${MIN_CANVAS_SIZE}〜${MAX_CANVAS_SIZE} px の範囲で入力してください。`,
    };
  }

  return { valid: true, width: w, height: h };
}
