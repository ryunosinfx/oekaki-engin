/**
 * Stroke data and rendering helpers.
 *
 * A stroke only stores its path and style; the target canvas holds the pixels.
 * `StrokeRenderer.draw` paints a solid smooth, round-capped path and computes
 * the small bounding region needed to snapshot pixels for UNDO. Tone strokes
 * carry a normalized two-color screen-tone style; StrokeEngine rasterizes their
 * path mask and applies the repeating pattern at document coordinates.
 */

import { normalizeHexColor } from './config.js';
import { normalizeTone } from './tone.js';

export const BRUSH_MODE = 'source-over';
export const ERASER_MODE = 'destination-out';

export class Stroke {
  /**
   * @param {ReadonlyArray<{x: number, y: number}>} points
   * @param {{
   *   color?: string,
   *   tone?: {pattern?: string, density?: number, foreground?: string, background?: string} | null,
   *   width?: number,
   *   mode?: string
   * }} [options]
   */
  constructor(points, options = {}) {
    this.points = Array.isArray(points)
      ? points.map((point) => ({ x: Number(point.x), y: Number(point.y) }))
      : [];

    this.tone = options.tone ? normalizeTone(options.tone) : null;
    this.color = this.tone
      ? this.tone.foreground
      : normalizeHexColor(options.color, '#000000');

    const requestedWidth = Number(options.width);
    this.width = Number.isFinite(requestedWidth) ? Math.max(1, requestedWidth) : 1;

    this.mode = options.mode === ERASER_MODE ? ERASER_MODE : BRUSH_MODE;
  }

  /** True when this stroke removes pixels from the active layer. */
  get isEraser() {
    return this.mode === ERASER_MODE;
  }
}

export class StrokeRenderer {
  /**
   * Draw a complete stroke onto a 2D canvas context.
   * `modeOverride` lets callers rasterize the stroke shape with source-over
   * before applying an eraser's destination-out mode to the target layer.
   * @param {CanvasRenderingContext2D} ctx
   * @param {Stroke} stroke
   * @param {string} [modeOverride]
   */
  static draw(ctx, stroke, modeOverride = stroke.mode) {
    const points = stroke.points;
    if (!points.length) return;

    ctx.save();
    ctx.globalCompositeOperation = modeOverride;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (points.length === 1) {
      // A zero-length stroke still paints a round dot.
      const dot = points[0];
      const radius = stroke.width / 2;
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);

      if (points.length === 2) {
        ctx.lineTo(points[1].x, points[1].y);
      } else {
        // Catmull-Rom-like smoothing with quadratic segments.
        for (let i = 1; i < points.length - 1; i += 1) {
          const current = points[i];
          const next = points[i + 1];
          const midX = (current.x + next.x) / 2;
          const midY = (current.y + next.y) / 2;
          ctx.quadraticCurveTo(current.x, current.y, midX, midY);
        }

        const last = points[points.length - 1];
        ctx.lineTo(last.x, last.y);
      }

      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Compute a conservative, clipped bounding rectangle around a stroke.
   * The extra margin accounts for round caps and anti-aliasing at the edges.
   * @param {Stroke} stroke
   * @param {number} canvasWidth
   * @param {number} canvasHeight
   * @returns {{x: number, y: number, width: number, height: number} | null}
   */
  static getPatchRect(stroke, canvasWidth, canvasHeight) {
    if (!stroke.points.length) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const point of stroke.points) {
      if (point.x < minX) minX = point.x;
      if (point.x > maxX) maxX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.y > maxY) maxY = point.y;
    }

    const margin = stroke.width / 2 + 2;

    const x = Math.max(0, Math.floor(minX - margin));
    const y = Math.max(0, Math.floor(minY - margin));
    const right = Math.min(canvasWidth, Math.ceil(maxX + margin));
    const bottom = Math.min(canvasHeight, Math.ceil(maxY + margin));

    const width = right - x;
    const height = bottom - y;

    if (width <= 0 || height <= 0) return null;

    return { x, y, width, height };
  }

  /**
   * Snapshot the pixels that a stroke can touch.
   * @param {CanvasRenderingContext2D} ctx
   * @param {Stroke} stroke
   * @param {number} canvasWidth
   * @param {number} canvasHeight
   * @returns {{x: number, y: number, width: number, height: number, imageData: ImageData} | null}
   */
  static capturePatch(ctx, stroke, canvasWidth, canvasHeight) {
    const rect = StrokeRenderer.getPatchRect(stroke, canvasWidth, canvasHeight);
    if (!rect) return null;

    return {
      ...rect,
      imageData: ctx.getImageData(rect.x, rect.y, rect.width, rect.height),
    };
  }
}
