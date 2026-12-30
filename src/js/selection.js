/**
 * Selection models used to restrict strokes to a chosen region.
 *
 * Two kinds are supported:
 * - lasso: a closed freehand polygon (`points`).
 * - color: the connected pixels around a seed whose color differs from the seed
 *   by less than the chosen boundary threshold. Selected pixels are stored as
 *   row spans so a selection stays compact on large canvases.
 */

import {
  DEFAULT_COLOR_BOUNDARY,
  MAX_COLOR_BOUNDARY,
  MIN_COLOR_BOUNDARY,
  normalizeHexColor,
} from './config.js';

/**
 * Build a closed lasso polygon from pointer samples. Returns null when there
 * are fewer than three points or the enclosed area is effectively zero.
 * @param {ReadonlyArray<{x: number, y: number}>} rawPoints
 * @param {number} width
 * @param {number} height
 * @returns {{kind: 'lasso', points: {x: number, y: number}[]} | null}
 */
export function createLassoSelection(rawPoints, width, height) {
  const points = [];

  for (const raw of rawPoints) {
    const x = Math.max(0, Math.min(width, Number(raw?.x)));
    const y = Math.max(0, Math.min(height, Number(raw?.y)));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

    const previous = points[points.length - 1];
    if (previous && Math.abs(previous.x - x) < 0.01 && Math.abs(previous.y - y) < 0.01) {
      continue;
    }
    points.push({ x, y });
  }

  if (points.length < 3) return null;

  let area2 = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area2 += current.x * next.y - next.x * current.y;
  }

  if (Math.abs(area2) < 2) return null;

  return { kind: 'lasso', points };
}

/**
 * Flood-fill the connected region around a seed pixel. Pixels whose RGBA
 * difference from the seed is `threshold` or more are treated as boundaries and
 * are not included.
 * @param {ImageData} image
 * @param {{x: number, y: number}} seed
 * @param {number} threshold
 * @returns {{kind: 'color', threshold: number, seed: {x: number, y: number}, spans: number[], count: number} | null}
 */
export function createColorSelection(image, seed, threshold) {
  const width = image.width;
  const height = image.height;
  const numericThreshold = clampColorBoundary(threshold);
  const seedX = Math.floor(Number(seed?.x));
  const seedY = Math.floor(Number(seed?.y));

  if (
    !Number.isInteger(seedX)
    || !Number.isInteger(seedY)
    || seedX < 0
    || seedX >= width
    || seedY < 0
    || seedY >= height
  ) {
    return null;
  }

  const data = image.data;
  const seedIndex = seedY * width + seedX;
  const seedOffset = seedIndex * 4;
  const seedR = data[seedOffset];
  const seedG = data[seedOffset + 1];
  const seedB = data[seedOffset + 2];
  const seedA = data[seedOffset + 3];

  // Transparent areas have no visible color to select.
  if (seedA < 8) return null;

  // status: 0 = unseen, 1 = rejected boundary, 2 = selected.
  const status = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  let count = 0;

  status[seedIndex] = 2;
  queue[tail++] = seedIndex;
  count += 1;

  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = Math.floor(index / width);

    const neighbors = [];
    if (x > 0) neighbors.push(index - 1);
    if (x + 1 < width) neighbors.push(index + 1);
    if (y > 0) neighbors.push(index - width);
    if (y + 1 < height) neighbors.push(index + width);

    for (const neighbor of neighbors) {
      if (status[neighbor] !== 0) continue;

      const offset = neighbor * 4;
      const alpha = data[offset + 3];
      const difference = Math.max(
        Math.abs(data[offset] - seedR),
        Math.abs(data[offset + 1] - seedG),
        Math.abs(data[offset + 2] - seedB),
        Math.abs(alpha - seedA),
      );

      if (alpha < 8 || difference >= numericThreshold) {
        status[neighbor] = 1;
        continue;
      }

      status[neighbor] = 2;
      queue[tail++] = neighbor;
      count += 1;
    }
  }

  // Store selected pixels as row spans: [y, xStart, xEnd, y, xStart, xEnd, ...].
  const spans = [];
  for (let y = 0; y < height; y += 1) {
    let x = 0;
    const rowStart = y * width;
    while (x < width) {
      if (status[rowStart + x] !== 2) {
        x += 1;
        continue;
      }

      const start = x;
      while (x < width && status[rowStart + x] === 2) x += 1;
      spans.push(y, start, x - 1);
    }
  }

  return {
    kind: 'color',
    threshold: numericThreshold,
    seed: { x: seedX, y: seedY },
    spans,
    count,
  };
}

/**
 * Iterate the parts of a color selection that intersect a horizontal band.
 * @param {{spans: number[]}} selection
 * @param {number} yStart
 * @param {number} yEnd Exclusive
 * @param {(y: number, xStart: number, xEnd: number) => void} callback
 */
export function forEachSpanInRows(selection, yStart, yEnd, callback) {
  const spans = selection.spans;
  for (let index = 0; index < spans.length; index += 3) {
    const y = spans[index];
    if (y < yStart || y >= yEnd) continue;
    callback(y, spans[index + 1], spans[index + 2]);
  }
}

/** Human-readable label for the active selection. */
export function selectionSummary(selection) {
  if (!selection) return '選択範囲なし';
  if (selection.kind === 'lasso') return `投げ縄（${selection.points.length}点）`;
  if (selection.kind === 'color') {
    return `色範囲（境界線 ${selection.threshold}段階 / ${selection.count.toLocaleString('ja-JP')} px）`;
  }
  return '選択範囲';
}


/**
 * Bounding rectangle and geometric center of a selection. The rectangle is a
 * half-open pixel box suitable for ImageData patches; fractional lasso points
 * are expanded to the enclosing pixels.
 * @param {object | null} selection
 * @param {number} width
 * @param {number} height
 * @returns {{x: number, y: number, width: number, height: number, centerX: number, centerY: number} | null}
 */
export function selectionBounds(selection, width, height) {
  if (!selection) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  if (selection.kind === 'lasso') {
    const points = selection.points;
    if (!Array.isArray(points) || points.length === 0) return null;
    for (const point of points) {
      const x = Number(point?.x);
      const y = Number(point?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  } else if (selection.kind === 'color') {
    const spans = selection.spans;
    if (!Array.isArray(spans) || spans.length === 0) return null;
    for (let index = 0; index < spans.length; index += 3) {
      const y = Number(spans[index]);
      const start = Number(spans[index + 1]);
      const end = Number(spans[index + 2]);
      if (!Number.isFinite(y) || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (start < minX) minX = start;
      if (end > maxX) maxX = end;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  } else {
    return null;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  const x = Math.max(0, Math.floor(minX));
  const y = Math.max(0, Math.floor(minY));
  const xEnd = Math.min(width, Math.ceil(maxX + 1e-9));
  const yEnd = Math.min(height, Math.ceil(maxY + 1e-9));
  const patchWidth = xEnd - x;
  const patchHeight = yEnd - y;
  if (patchWidth <= 0 || patchHeight <= 0) return null;

  const centerX = selection.kind === 'lasso'
    ? (minX + maxX) / 2
    : (minX + maxX + 1) / 2;
  const centerY = selection.kind === 'lasso'
    ? (minY + maxY) / 2
    : (minY + maxY + 1) / 2;

  return {
    x,
    y,
    width: patchWidth,
    height: patchHeight,
    centerX,
    centerY,
  };
}

/** Clamp a color boundary threshold to the supported range. */
/**
 * Translate a selection in layer-local coordinates. Used when the active paint
 * layer is offset: selections are created from document-space clicks/composite
 * pixels and stored relative to the layer's local raster.
 * @param {object | null} selection
 * @param {number} dx
 * @param {number} dy
 */
export function translateSelection(selection, dx, dy) {
  if (!selection) return null;

  if (selection.kind === 'lasso') {
    return {
      ...selection,
      points: selection.points.map((point) => ({
        x: point.x + dx,
        y: point.y + dy,
      })),
    };
  }

  if (selection.kind === 'color') {
    const spans = selection.spans.slice();
    for (let index = 0; index < spans.length; index += 3) {
      spans[index] += dy;
      spans[index + 1] += dx;
      spans[index + 2] += dx;
    }
    return {
      ...selection,
      seed: {
        x: selection.seed.x + dx,
        y: selection.seed.y + dy,
      },
      spans,
    };
  }

  return selection;
}

export function clampColorBoundary(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_COLOR_BOUNDARY;
  return Math.max(
    MIN_COLOR_BOUNDARY,
    Math.min(MAX_COLOR_BOUNDARY, Math.round(numeric)),
  );
}

/** Fill color used for selected-region overlays and temporary masks. */
export const SELECTION_COLOR = normalizeHexColor('#ff7a59', '#ff7a59');
