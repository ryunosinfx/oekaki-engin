/**
 * SVG-equivalent text layers.
 *
 * A text layer keeps its content, position and CSS-like style as an SVG model
 * plus serialized SVG markup. The vector source is never replaced by pixels;
 * an off-screen raster is produced only for compositing/export.
 *
 * Supported CSS presentation options are limited to properties SVG text can
 * express: font-family, font-size, font-weight, font-style, fill, stroke,
 * stroke-width, stroke-linejoin, stroke-linecap, opacity, letter-spacing,
 * line-height (emulated by multiline tspan spacing), text-decoration,
 * text-anchor and dominant-baseline. Non-SVG CSS such as background, border,
 * padding or box-shadow is intentionally not supported.
 */

import { normalizeHexColor } from './config.js';

export const MIN_TEXT_FONT_SIZE = 8;
export const MAX_TEXT_FONT_SIZE = 1024;
export const MIN_TEXT_STROKE_WIDTH = 0;
export const MAX_TEXT_STROKE_WIDTH = 64;
export const MIN_TEXT_LETTER_SPACING = -50;
export const MAX_TEXT_LETTER_SPACING = 100;
export const MIN_TEXT_LINE_HEIGHT = 0.5;
export const MAX_TEXT_LINE_HEIGHT = 3;
export const MAX_TEXT_CONTENT_LENGTH = 2000;
export const MIN_TEXT_FONT_WEIGHT = 100;
export const MAX_TEXT_FONT_WEIGHT = 900;

export const DEFAULT_TEXT_STYLE = Object.freeze({
  fontFamily: 'sans-serif',
  fontSize: 48,
  fontWeight: 600,
  fontStyle: 'normal',
  fill: '#111827',
  stroke: null,
  strokeWidth: 2,
  strokeLineJoin: 'miter',
  strokeLineCap: 'butt',
  letterSpacing: 0,
  lineHeight: 1.3,
  opacity: 1,
  textDecoration: 'none',
  textAnchor: 'middle',
  dominantBaseline: 'alphabetic',
});

const TEXT_ANCHORS = new Set(['start', 'middle', 'end']);
const DOMINANT_BASELINES = new Set(['alphabetic', 'middle', 'top', 'bottom', 'hanging']);
const LINE_JOINS = new Set(['miter', 'round', 'bevel']);
const LINE_CAPS = new Set(['butt', 'round', 'square']);
const FONT_STYLES = new Set(['normal', 'italic']);

function clampNumber(value, fallback, minimum, maximum) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(minimum, Math.min(maximum, numeric));
}

function sanitizeFontFamily(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim().slice(0, 120);
  if (!cleaned || /[;{}<>]/.test(cleaned)) return fallback;
  return cleaned;
}

export function normalizeTextAnchor(value, fallback = 'middle') {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'left' || normalized === 'start') return 'start';
  if (normalized === 'center' || normalized === 'middle') return 'middle';
  if (normalized === 'right' || normalized === 'end') return 'end';
  return fallback;
}

export function normalizeTextDecoration(value, fallback = 'none') {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'none' || normalized === '') return 'none';
  const underline = normalized.includes('underline');
  const lineThrough = normalized.includes('line-through');
  if (!underline && !lineThrough) return fallback;
  if (underline && lineThrough) return 'underline line-through';
  return underline ? 'underline' : 'line-through';
}

function normalizeFontWeight(value, fallback) {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'normal') return 400;
    if (lower === 'bold') return 700;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.round(Math.max(MIN_TEXT_FONT_WEIGHT, Math.min(MAX_TEXT_FONT_WEIGHT, numeric)));
}

function normalizeNullableColor(value, fallback) {
  if (value === undefined) return fallback ?? null;
  if (value === null) return null;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (!text || text === 'none') return null;
  }
  const normalized = normalizeHexColor(value, '');
  return normalized || fallback || null;
}

export function normalizeTextStyle(raw, fallback = DEFAULT_TEXT_STYLE) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const base = fallback ?? DEFAULT_TEXT_STYLE;

  return {
    fontFamily: sanitizeFontFamily(source.fontFamily ?? base.fontFamily, base.fontFamily),
    fontSize: clampNumber(source.fontSize ?? base.fontSize, base.fontSize, MIN_TEXT_FONT_SIZE, MAX_TEXT_FONT_SIZE),
    fontWeight: normalizeFontWeight(source.fontWeight ?? base.fontWeight, base.fontWeight),
    fontStyle: FONT_STYLES.has(source.fontStyle ?? base.fontStyle)
      ? (source.fontStyle ?? base.fontStyle)
      : base.fontStyle,
    fill: normalizeHexColor(source.fill ?? base.fill, base.fill),
    stroke: normalizeNullableColor(source.stroke ?? base.stroke, base.stroke),
    strokeWidth: clampNumber(source.strokeWidth ?? base.strokeWidth, base.strokeWidth, MIN_TEXT_STROKE_WIDTH, MAX_TEXT_STROKE_WIDTH),
    strokeLineJoin: LINE_JOINS.has(source.strokeLineJoin ?? base.strokeLineJoin)
      ? (source.strokeLineJoin ?? base.strokeLineJoin)
      : base.strokeLineJoin,
    strokeLineCap: LINE_CAPS.has(source.strokeLineCap ?? base.strokeLineCap)
      ? (source.strokeLineCap ?? base.strokeLineCap)
      : base.strokeLineCap,
    letterSpacing: clampNumber(source.letterSpacing ?? base.letterSpacing, base.letterSpacing, MIN_TEXT_LETTER_SPACING, MAX_TEXT_LETTER_SPACING),
    lineHeight: clampNumber(source.lineHeight ?? base.lineHeight, base.lineHeight, MIN_TEXT_LINE_HEIGHT, MAX_TEXT_LINE_HEIGHT),
    opacity: clampNumber(source.opacity ?? base.opacity, base.opacity, 0, 1),
    textDecoration: normalizeTextDecoration(source.textDecoration ?? base.textDecoration, base.textDecoration),
    textAnchor: normalizeTextAnchor(source.textAnchor ?? base.textAnchor, base.textAnchor),
    dominantBaseline: DOMINANT_BASELINES.has(source.dominantBaseline ?? base.dominantBaseline)
      ? (source.dominantBaseline ?? base.dominantBaseline)
      : base.dominantBaseline,
  };
}

/** Validate style fields supplied by an embedding profile. */
export function validateTextStyle(raw) {
  if (raw === undefined) return;
  if (raw === null || typeof raw !== 'object') {
    throw new TypeError('text.style must be an object.');
  }

  const checkRange = (key, minimum, maximum) => {
    if (raw[key] === undefined) return;
    const numeric = Number(raw[key]);
    if (!Number.isFinite(numeric) || numeric < minimum || numeric > maximum) {
      throw new RangeError(`text.style.${key} must be between ${minimum} and ${maximum}.`);
    }
  };

  if (raw.fontFamily !== undefined) {
    if (typeof raw.fontFamily !== 'string' || !raw.fontFamily.trim() || /[;{}<>]/.test(raw.fontFamily)) {
      throw new TypeError('text.style.fontFamily must be a non-empty CSS font-family string.');
    }
  }
  checkRange('fontSize', MIN_TEXT_FONT_SIZE, MAX_TEXT_FONT_SIZE);
  if (raw.fontWeight !== undefined) {
    const weight = raw.fontWeight;
    const numeric = Number(weight);
    if (weight !== 'normal' && weight !== 'bold' && (!Number.isFinite(numeric) || numeric < MIN_TEXT_FONT_WEIGHT || numeric > MAX_TEXT_FONT_WEIGHT)) {
      throw new RangeError(`text.style.fontWeight must be normal, bold or ${MIN_TEXT_FONT_WEIGHT}..${MAX_TEXT_FONT_WEIGHT}.`);
    }
  }
  if (raw.fontStyle !== undefined && !FONT_STYLES.has(raw.fontStyle)) {
    throw new RangeError('text.style.fontStyle must be normal or italic.');
  }
  if (raw.fill !== undefined && !normalizeHexColor(raw.fill, '')) {
    throw new TypeError('text.style.fill must be a CSS hex color.');
  }
  if (raw.stroke !== undefined && raw.stroke !== null && !['none', ''].includes(String(raw.stroke).trim().toLowerCase()) && !normalizeHexColor(raw.stroke, '')) {
    throw new TypeError('text.style.stroke must be a CSS hex color, "none" or null.');
  }
  checkRange('strokeWidth', MIN_TEXT_STROKE_WIDTH, MAX_TEXT_STROKE_WIDTH);
  if (raw.strokeLineJoin !== undefined && !LINE_JOINS.has(raw.strokeLineJoin)) {
    throw new RangeError('text.style.strokeLineJoin must be miter, round or bevel.');
  }
  if (raw.strokeLineCap !== undefined && !LINE_CAPS.has(raw.strokeLineCap)) {
    throw new RangeError('text.style.strokeLineCap must be butt, round or square.');
  }
  checkRange('letterSpacing', MIN_TEXT_LETTER_SPACING, MAX_TEXT_LETTER_SPACING);
  checkRange('lineHeight', MIN_TEXT_LINE_HEIGHT, MAX_TEXT_LINE_HEIGHT);
  checkRange('opacity', 0, 1);
  if (raw.textDecoration !== undefined) {
    const normalized = normalizeTextDecoration(raw.textDecoration, '');
    if (!normalized) {
      throw new RangeError('text.style.textDecoration must be none, underline, line-through or both.');
    }
  }
  if (raw.textAnchor !== undefined && !['start', 'middle', 'end', 'left', 'center', 'right'].includes(raw.textAnchor)) {
    throw new RangeError('text.style.textAnchor must be start/middle/end or left/center/right.');
  }
  if (raw.dominantBaseline !== undefined && !DOMINANT_BASELINES.has(raw.dominantBaseline)) {
    throw new RangeError('text.style.dominantBaseline must be alphabetic, middle, top, bottom or hanging.');
  }
}

export function normalizeTextItem(raw, dimensions, options = {}) {
  const { width, height } = dimensions;
  const { strict = false, fallbackStyle = DEFAULT_TEXT_STYLE } = options;
  const source = raw ?? {};

  if (strict) {
    if (raw === null || typeof raw !== 'object') {
      throw new TypeError('text layer specification must be an object.');
    }
  }

  const contentRaw = source.content ?? '';
  if (strict && typeof contentRaw !== 'string') {
    throw new TypeError('text.content must be a string.');
  }
  const content = strict
    ? contentRaw
    : String(contentRaw ?? '').slice(0, MAX_TEXT_CONTENT_LENGTH);
  if (content.length > MAX_TEXT_CONTENT_LENGTH) {
    throw new RangeError(`text.content must be at most ${MAX_TEXT_CONTENT_LENGTH} characters.`);
  }

  const defaultX = Math.round(width / 2);
  const defaultY = Math.round(height / 2);
  const xRaw = source.x ?? defaultX;
  const yRaw = source.y ?? defaultY;

  if (strict) {
    if (!Number.isFinite(Number(xRaw)) || Number(xRaw) < 0 || Number(xRaw) > width) {
      throw new RangeError(`text.x must be between 0 and ${width}.`);
    }
    if (!Number.isFinite(Number(yRaw)) || Number(yRaw) < 0 || Number(yRaw) > height) {
      throw new RangeError(`text.y must be between 0 and ${height}.`);
    }
  }

  const x = strict
    ? Number(xRaw)
    : Math.round(Math.max(0, Math.min(width, Number.isFinite(Number(xRaw)) ? Number(xRaw) : defaultX)));
  const y = strict
    ? Number(yRaw)
    : Math.round(Math.max(0, Math.min(height, Number.isFinite(Number(yRaw)) ? Number(yRaw) : defaultY)));

  const rawStyle = source.style ?? {};
  if (strict) validateTextStyle(rawStyle);
  const style = strict
    ? normalizeTextStyle(rawStyle)
    : normalizeTextStyle(rawStyle, fallbackStyle);

  return { content, x, y, style };
}

export function cloneTextItem(item) {
  if (!item) return null;
  return {
    content: item.content,
    x: item.x,
    y: item.y,
    style: { ...item.style },
  };
}

export function createDefaultTextItem(width, height) {
  return {
    content: '',
    x: Math.round(width / 2),
    y: Math.round(height / 2),
    style: { ...DEFAULT_TEXT_STYLE },
  };
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Serialize the text model into SVG markup. Multiline content becomes a set of
 * tspans whose dy values implement CSS line-height; xml:space preserves spaces.
 */
export function createTextSvgMarkup(item, width, height) {
  if (!item) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="テキストレイヤー"></svg>`;
  }

  const style = item.style;
  const css = [
    `font-family:${style.fontFamily}`,
    `font-size:${style.fontSize}px`,
    `font-weight:${style.fontWeight}`,
    `font-style:${style.fontStyle}`,
    `fill:${style.fill}`,
    `stroke:${style.stroke ?? 'none'}`,
    `stroke-width:${style.strokeWidth}px`,
    `stroke-linejoin:${style.strokeLineJoin}`,
    `stroke-linecap:${style.strokeLineCap}`,
    `letter-spacing:${style.letterSpacing}px`,
    `line-height:${style.lineHeight}`,
    `opacity:${style.opacity}`,
    `text-decoration:${style.textDecoration}`,
    `text-anchor:${style.textAnchor}`,
    `dominant-baseline:${style.dominantBaseline}`,
  ].join('; ');

  const lines = item.content.split(/\r\n|\r|\n/);
  const tspans = lines.map((line, index) => {
    const dy = index === 0 ? 0 : style.fontSize * style.lineHeight;
    const x = item.x;
    return `<tspan x="${x}" dy="${dy}">${escapeXml(line)}</tspan>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="テキストレイヤー"><text xml:space="preserve" x="${item.x}" y="${item.y}" text-anchor="${style.textAnchor}" dominant-baseline="${style.dominantBaseline}" style="${escapeXml(css)}">${tspans}</text></svg>`;
}

function supportsLetterSpacing(ctx) {
  return typeof ctx.letterSpacing === 'string';
}

function measureLine(ctx, line, spacing, nativeSpacing) {
  const characters = Array.from(line);
  if (nativeSpacing) {
    const previous = ctx.letterSpacing;
    ctx.letterSpacing = '0px';
    const baseWidth = ctx.measureText(line).width;
    ctx.letterSpacing = previous;
    return baseWidth + spacing * Math.max(0, characters.length - 1);
  }
  if (spacing === 0) return ctx.measureText(line).width;
  let width = 0;
  for (const character of characters) width += ctx.measureText(character).width;
  return width + spacing * Math.max(0, characters.length - 1);
}

function paintLine(ctx, line, startX, y, style, spacing, nativeSpacing) {
  const drawFill = (text, x) => ctx.fillText(text, x, y);
  const drawStroke = (text, x) => ctx.strokeText(text, x, y);
  const strokeEnabled = Boolean(style.stroke && style.strokeWidth > 0);

  if (nativeSpacing) {
    ctx.letterSpacing = `${spacing}px`;
    drawFill(line, startX);
    if (strokeEnabled) drawStroke(line, startX);
    return;
  }

  if (spacing === 0) {
    drawFill(line, startX);
    if (strokeEnabled) drawStroke(line, startX);
    return;
  }

  let cursor = startX;
  for (const character of Array.from(line)) {
    drawFill(character, cursor);
    if (strokeEnabled) drawStroke(character, cursor);
    cursor += ctx.measureText(character).width + spacing;
  }
}

/**
 * Rasterize the SVG-equivalent text model into an existing off-screen canvas.
 * This raster is a cache for compositing/export; the source stays the SVG model.
 */
export function renderTextToCanvas(item, canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!item || !item.content) {
    ctx.restore();
    return;
  }

  const style = item.style;
  if (style.opacity <= 0) {
    ctx.restore();
    return;
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = style.opacity;
  ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  ctx.fillStyle = style.fill;
  ctx.strokeStyle = style.stroke ?? style.fill;
  ctx.lineWidth = style.strokeWidth;
  ctx.lineJoin = style.strokeLineJoin;
  ctx.lineCap = style.strokeLineCap;
  ctx.textAlign = 'left';
  ctx.textBaseline = style.dominantBaseline;

  const nativeSpacing = supportsLetterSpacing(ctx);
  const lines = item.content.split(/\r\n|\r|\n/);
  const strokeEnabled = Boolean(style.stroke && style.strokeWidth > 0);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const baselineY = item.y + index * style.fontSize * style.lineHeight;
    const lineWidth = measureLine(ctx, line, style.letterSpacing, nativeSpacing);

    let startX = item.x;
    if (style.textAnchor === 'middle') startX = item.x - lineWidth / 2;
    if (style.textAnchor === 'end') startX = item.x - lineWidth;

    paintLine(ctx, line, startX, baselineY, style, style.letterSpacing, nativeSpacing);

    if (style.textDecoration === 'underline' || style.textDecoration === 'underline line-through') {
      ctx.save();
      ctx.strokeStyle = style.fill;
      ctx.lineWidth = Math.max(1, style.fontSize / 16);
      ctx.lineCap = 'butt';
      const underlineY = baselineY + style.fontSize * 0.12;
      ctx.beginPath();
      ctx.moveTo(startX, underlineY);
      ctx.lineTo(startX + lineWidth, underlineY);
      ctx.stroke();
      ctx.restore();
    }

    if (style.textDecoration === 'line-through' || style.textDecoration === 'underline line-through') {
      ctx.save();
      ctx.strokeStyle = style.fill;
      ctx.lineWidth = Math.max(1, style.fontSize / 16);
      ctx.lineCap = 'butt';
      const strikeY = baselineY - style.fontSize * 0.35;
      ctx.beginPath();
      ctx.moveTo(startX, strikeY);
      ctx.lineTo(startX + lineWidth, strikeY);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
}
