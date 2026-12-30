/**
 * Screen-tone patterns for two-color printing.
 *
 * A tone style controls a repeating two-color mask (foreground ink color in
 * masked pixels, background/paper ink color in the remaining pixels). Built-in
 * patterns use a coverage density from 1% to 100%. The custom dot pattern
 * defines dot diameter, grid spacing, and a document-wide gradient from a start
 * to an end coverage along an angle. The helpers are DOM-independent for mask
 * evaluation; preview rendering is optional and only touches a canvas.
 */

import { normalizeHexColor } from './config.js';

/** Built-in screen-tone patterns shown in the palette UI and profile API. */
export const TONE_PATTERN_TYPES = Object.freeze([
  { value: 'dots', label: '網点' },
  { value: 'dots-fine', label: '細網点' },
  { value: 'dots-large', label: '粗網点' },
  { value: 'diagonal', label: '斜線' },
  { value: 'diagonal-reverse', label: '逆斜線' },
  { value: 'crosshatch', label: 'クロス' },
  { value: 'crosshatch-fine', label: '細クロス' },
  { value: 'checker', label: '市松' },
  { value: 'checker-fine', label: '細市松' },
  { value: 'horizontal', label: '横線' },
  { value: 'vertical', label: '縦線' },
  { value: 'grid', label: '格子' },
  { value: 'diamond', label: '菱形' },
  { value: 'triangle', label: '三角' },
  { value: 'waves', label: '波線' },
  { value: 'zigzag', label: 'ジグザグ' },
]);

/** Additional pattern value for user-defined dot grids. */
export const TONE_CUSTOM_PATTERN = 'custom';

export const MIN_TONE_DENSITY = 1;
export const MAX_TONE_DENSITY = 100;

export const MIN_CUSTOM_DOT_SIZE = 1;
export const MAX_CUSTOM_DOT_SIZE = 32;
export const MIN_CUSTOM_SPACING = 2;
export const MAX_CUSTOM_SPACING = 64;
export const MIN_CUSTOM_GRADIENT = 0;
export const MAX_CUSTOM_GRADIENT = 100;
export const MIN_CUSTOM_GRADIENT_ANGLE = 0;
export const MAX_CUSTOM_GRADIENT_ANGLE = 360;

/** Default custom dot grid: 4px dots every 8px, fading 100% to 20%. */
export const DEFAULT_CUSTOM_TONE = Object.freeze({
  name: '自作',
  dotSize: 4,
  spacing: 8,
  gradientStart: 100,
  gradientEnd: 20,
  gradientAngle: 0,
});

/** Default tone: 50% black dots on white. */
export const DEFAULT_TONE = Object.freeze({
  pattern: 'dots',
  density: 50,
  foreground: '#111827',
  background: '#ffffff',
  custom: null,
});

const VALID_PATTERN_VALUES = new Set([
  ...TONE_PATTERN_TYPES.map((entry) => entry.value),
  TONE_CUSTOM_PATTERN,
]);

function boundedInteger(rawValue, fallback, min, max, label, strict) {
  const value = rawValue === undefined ? fallback : Number(rawValue);
  if (!Number.isInteger(value) || value < min || value > max) {
    if (strict) {
      throw new RangeError(`${label} must be an integer between ${min} and ${max}.`);
    }
    return fallback;
  }
  return value;
}

/**
 * Normalize a custom dot-grid definition. In strict mode invalid fields throw
 * for profile validation; otherwise invalid values fall back to defaults.
 * @param {object} [rawCustom]
 * @param {{strict?: boolean, prefix?: string, defaultName?: string}} [options]
 * @returns {{name: string, dotSize: number, spacing: number, gradientStart: number, gradientEnd: number, gradientAngle: number}}
 */
export function normalizeCustomTone(rawCustom = {}, options = {}) {
  const strict = Boolean(options.strict);
  const prefix = options.prefix ?? 'profile.tone.custom';
  const defaultName = options.defaultName ?? DEFAULT_CUSTOM_TONE.name;

  if (rawCustom === undefined) {
    return { ...DEFAULT_CUSTOM_TONE, name: defaultName };
  }
  if (rawCustom === null || typeof rawCustom !== 'object') {
    if (strict) throw new TypeError(`${prefix} must be an object.`);
    return { ...DEFAULT_CUSTOM_TONE, name: defaultName };
  }

  let name = rawCustom.name === undefined ? defaultName : rawCustom.name;
  if (typeof name !== 'string') {
    if (strict) throw new TypeError(`${prefix}.name must be a string.`);
    name = defaultName;
  } else {
    name = name.trim();
    if (name.length < 1 || name.length > 24) {
      if (strict) {
        throw new RangeError(`${prefix}.name must contain between 1 and 24 characters.`);
      }
      name = defaultName;
    }
  }

  return {
    name,
    dotSize: boundedInteger(
      rawCustom.dotSize,
      DEFAULT_CUSTOM_TONE.dotSize,
      MIN_CUSTOM_DOT_SIZE,
      MAX_CUSTOM_DOT_SIZE,
      `${prefix}.dotSize`,
      strict,
    ),
    spacing: boundedInteger(
      rawCustom.spacing,
      DEFAULT_CUSTOM_TONE.spacing,
      MIN_CUSTOM_SPACING,
      MAX_CUSTOM_SPACING,
      `${prefix}.spacing`,
      strict,
    ),
    gradientStart: boundedInteger(
      rawCustom.gradientStart,
      DEFAULT_CUSTOM_TONE.gradientStart,
      MIN_CUSTOM_GRADIENT,
      MAX_CUSTOM_GRADIENT,
      `${prefix}.gradientStart`,
      strict,
    ),
    gradientEnd: boundedInteger(
      rawCustom.gradientEnd,
      DEFAULT_CUSTOM_TONE.gradientEnd,
      MIN_CUSTOM_GRADIENT,
      MAX_CUSTOM_GRADIENT,
      `${prefix}.gradientEnd`,
      strict,
    ),
    gradientAngle: boundedInteger(
      rawCustom.gradientAngle,
      DEFAULT_CUSTOM_TONE.gradientAngle,
      MIN_CUSTOM_GRADIENT_ANGLE,
      MAX_CUSTOM_GRADIENT_ANGLE,
      `${prefix}.gradientAngle`,
      strict,
    ),
  };
}

/**
 * Normalize a tone style. In strict mode invalid fields throw for profile
 * validation; otherwise invalid values fall back to the defaults.
 * @param {object} [rawTone]
 * @param {{strict?: boolean}} [options]
 * @returns {{
 *   pattern: string,
 *   density: number,
 *   foreground: string,
 *   background: string,
 *   custom: {name: string, dotSize: number, spacing: number, gradientStart: number, gradientEnd: number, gradientAngle: number} | null
 * }}
 */
export function normalizeTone(rawTone = {}, options = {}) {
  const strict = Boolean(options.strict);

  if (rawTone === undefined) return { ...DEFAULT_TONE };
  if (rawTone === null || typeof rawTone !== 'object') {
    if (strict) throw new TypeError('profile.tone must be an object.');
    return { ...DEFAULT_TONE };
  }

  let pattern = rawTone.pattern ?? DEFAULT_TONE.pattern;
  if (typeof pattern !== 'string' || !VALID_PATTERN_VALUES.has(pattern)) {
    if (strict) {
      throw new TypeError(
        'profile.tone.pattern must be one of the 16 built-in screen-tone patterns or "custom".',
      );
    }
    pattern = DEFAULT_TONE.pattern;
  }

  const rawDensity = rawTone.density ?? DEFAULT_TONE.density;
  const density = Number(rawDensity);
  if (!Number.isInteger(density) || density < MIN_TONE_DENSITY || density > MAX_TONE_DENSITY) {
    if (strict) {
      throw new RangeError(
        `profile.tone.density must be an integer between ${MIN_TONE_DENSITY} and ${MAX_TONE_DENSITY}.`,
      );
    }
  }

  let foreground = rawTone.foreground === undefined
    ? DEFAULT_TONE.foreground
    : normalizeHexColor(rawTone.foreground, '');
  if (!foreground) {
    if (strict) {
      throw new TypeError('profile.tone.foreground must be a CSS hex color such as "#112233".');
    }
    foreground = DEFAULT_TONE.foreground;
  }

  let background = rawTone.background === undefined
    ? DEFAULT_TONE.background
    : normalizeHexColor(rawTone.background, '');
  if (!background) {
    if (strict) {
      throw new TypeError('profile.tone.background must be a CSS hex color such as "#112233".');
    }
    background = DEFAULT_TONE.background;
  }

  const custom = pattern === TONE_CUSTOM_PATTERN
    ? normalizeCustomTone(rawTone.custom, {
      strict: strict && rawTone.custom !== undefined,
      prefix: 'profile.tone.custom',
    })
    : null;

  return {
    pattern,
    density: Number.isInteger(density) && density >= MIN_TONE_DENSITY && density <= MAX_TONE_DENSITY
      ? density
      : DEFAULT_TONE.density,
    foreground,
    background,
    custom,
  };
}

/** Human-readable Japanese label for a pattern value. */
export function tonePatternLabel(pattern) {
  const entry = TONE_PATTERN_TYPES.find((candidate) => candidate.value === pattern);
  if (entry) return entry.label;
  return pattern === TONE_CUSTOM_PATTERN ? '自作ドット' : TONE_PATTERN_TYPES[0].label;
}

/** Compact label for the currently selected tone shown in the palette heading. */
export function toneSummaryLabel(tone) {
  const normalized = normalizeTone(tone);
  if (normalized.pattern === TONE_CUSTOM_PATTERN && normalized.custom) {
    const custom = normalized.custom;
    return `${custom.name} ${custom.dotSize}px/${custom.spacing}px `
      + `G${custom.gradientStart}→${custom.gradientEnd} ${custom.gradientAngle}°`;
  }
  return `${tonePatternLabel(normalized.pattern)} ${normalized.density}%`;
}

/**
 * Whether a document pixel belongs to the foreground ink of a tone pattern.
 * Built-in patterns use document/absolute coordinates so overlapping strokes
 * share the same screen-tone registration. Custom dot grids use the document
 * width/height to evaluate a linear gradient from gradientStart at the low
 * projection edge to gradientEnd at the high projection edge.
 * @param {number} x
 * @param {number} y
 * @param {{pattern?: string, density?: number, custom?: object}} tone
 * @param {{width?: number, height?: number}} [context] document dimensions for custom gradients
 * @returns {boolean}
 */
export function toneMaskPixel(x, y, tone, context = {}) {
  const normalized = normalizeTone(tone);
  const density = normalized.density / 100;

  const positiveModulo = (value, modulus) => ((value % modulus) + modulus) % modulus;

  if (normalized.pattern === 'dots') {
    const tx = positiveModulo(x, 4);
    const ty = positiveModulo(y, 4);
    const dx = tx - 2;
    const dy = ty - 2;
    return dx * dx + dy * dy <= 8 * density;
  }

  if (normalized.pattern === 'dots-fine') {
    const tx = positiveModulo(x, 3);
    const ty = positiveModulo(y, 3);
    const dx = tx - 1;
    const dy = ty - 1;
    return dx * dx + dy * dy <= 2.25 * density;
  }

  if (normalized.pattern === 'dots-large') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    const dx = tx - 4;
    const dy = ty - 4;
    return dx * dx + dy * dy <= 32 * density;
  }

  if (normalized.pattern === 'diagonal') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    return positiveModulo(tx + ty, 8) < density * 8;
  }

  if (normalized.pattern === 'diagonal-reverse') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    return positiveModulo(tx - ty, 8) < density * 8;
  }

  if (normalized.pattern === 'crosshatch') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    const plus = positiveModulo(tx + ty, 8);
    const minus = positiveModulo(tx - ty, 8);
    const width = density * 8;
    return plus < width || minus < width;
  }

  if (normalized.pattern === 'crosshatch-fine') {
    const tx = positiveModulo(x, 4);
    const ty = positiveModulo(y, 4);
    const plus = positiveModulo(tx + ty, 4);
    const minus = positiveModulo(tx - ty, 4);
    const width = density * 4;
    return plus < width || minus < width;
  }

  if (normalized.pattern === 'checker') {
    // Checkerboard grows dark squares up to 50%, then shrinks the opposite
    // diagonal white squares toward 100% so coverage stays continuous.
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    if (density <= 0.5) {
      const side = Math.sqrt(32 * density);
      return (
        (tx < side && ty < side)
        || (tx >= 8 - side && ty >= 8 - side)
      );
    }

    const whiteSide = Math.sqrt(32 * (1 - density));
    const isWhite = (
      (tx >= 8 - whiteSide && ty < whiteSide)
      || (tx < whiteSide && ty >= 8 - whiteSide)
    );
    return !isWhite;
  }

  if (normalized.pattern === 'checker-fine') {
    const tx = positiveModulo(x, 4);
    const ty = positiveModulo(y, 4);
    if (density <= 0.5) {
      const side = Math.sqrt(8 * density);
      return (
        (tx < side && ty < side)
        || (tx >= 4 - side && ty >= 4 - side)
      );
    }

    const whiteSide = Math.sqrt(8 * (1 - density));
    const isWhite = (
      (tx >= 4 - whiteSide && ty < whiteSide)
      || (tx < whiteSide && ty >= 4 - whiteSide)
    );
    return !isWhite;
  }

  if (normalized.pattern === 'horizontal') {
    return positiveModulo(y, 8) < density * 8;
  }

  if (normalized.pattern === 'vertical') {
    return positiveModulo(x, 8) < density * 8;
  }

  if (normalized.pattern === 'grid') {
    const width = density * 8;
    return positiveModulo(y, 8) < width || positiveModulo(x, 8) < width;
  }

  if (normalized.pattern === 'diamond') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    const distance = Math.abs(tx - 4) + Math.abs(ty - 4);
    return distance <= density * 8;
  }

  if (normalized.pattern === 'triangle') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    return tx + ty <= density * 14;
  }

  if (normalized.pattern === 'waves') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    const shift = Math.round(Math.sin((tx / 8) * Math.PI * 2) * 2);
    return positiveModulo(ty - shift, 8) < density * 8;
  }

  if (normalized.pattern === 'zigzag') {
    const tx = positiveModulo(x, 8);
    const ty = positiveModulo(y, 8);
    const shift = Math.abs(tx - 4);
    return positiveModulo(ty - shift, 8) < density * 8;
  }

  if (normalized.pattern === TONE_CUSTOM_PATTERN) {
    const custom = normalized.custom ?? DEFAULT_CUSTOM_TONE;
    const width = Number(context?.width);
    const height = Number(context?.height);
    let progress = 0;

    if (width > 0 && height > 0) {
      const radians = custom.gradientAngle * Math.PI / 180;
      const ux = Math.cos(radians);
      const uy = Math.sin(radians);
      const projection = (px, py) => ux * px + uy * py;
      const corners = [
        projection(0, 0),
        projection(width, 0),
        projection(0, height),
        projection(width, height),
      ];
      const minimum = Math.min(...corners);
      const maximum = Math.max(...corners);
      if (maximum > minimum) {
        const pixelProjection = projection(x + 0.5, y + 0.5);
        progress = Math.max(0, Math.min(1, (pixelProjection - minimum) / (maximum - minimum)));
      }
    }

    const coverage = (
      custom.gradientStart + (custom.gradientEnd - custom.gradientStart) * progress
    ) / 100;
    const radius = (custom.dotSize / 2) * coverage;
    if (radius <= 0) return false;

    const tx = positiveModulo(x, custom.spacing);
    const ty = positiveModulo(y, custom.spacing);
    const center = Math.floor(custom.spacing / 2);
    const dx = tx - center;
    const dy = ty - center;
    return dx * dx + dy * dy <= radius * radius;
  }

  return false;
}

/**
 * Paint a tone preview into an existing canvas using the canvas dimensions for
 * custom gradients. Built-in pattern previews repeat by document coordinates.
 * @param {HTMLCanvasElement} canvas
 * @param {{pattern?: string, density?: number, foreground?: string, background?: string, custom?: object}} tone
 */
export function renderTonePreviewCanvas(canvas, tone) {
  if (!canvas) return;
  const width = Math.max(1, Math.round(canvas.width));
  const height = Math.max(1, Math.round(canvas.height));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const normalized = normalizeTone(tone);
  const imageData = ctx.createImageData(width, height);
  const foreground = hexToRgb(normalized.foreground);
  const background = hexToRgb(normalized.background);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = toneMaskPixel(x, y, normalized, { width, height })
        ? foreground
        : background;
      const offset = (y * width + x) * 4;
      imageData.data[offset] = color[0];
      imageData.data[offset + 1] = color[1];
      imageData.data[offset + 2] = color[2];
      imageData.data[offset + 3] = 255;
    }
  }

  ctx.putImageData(imageData, 0, 0);
}

/**
 * Draw a small repeating tone preview into a new canvas using the current colors
 * and density. Used by palette swatches and the current-color chip.
 * @param {{pattern?: string, density?: number, foreground?: string, background?: string, custom?: object}} tone
 * @param {number} [size=48]
 * @returns {HTMLCanvasElement}
 */
export function createTonePreviewCanvas(tone, size = 48) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(size));
  canvas.height = Math.max(1, Math.round(size));
  renderTonePreviewCanvas(canvas, tone);
  return canvas;
}

function hexToRgb(value) {
  const normalized = normalizeHexColor(value, '#000000');
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}
