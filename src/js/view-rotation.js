/**
 * Temporary rotation of the editing view.
 *
 * The document pixels are never rotated. Instead, the visible canvas is rotated
 * with CSS and pointer events are mapped back into the unrotated document
 * coordinates. Strokes, erasers, lasso selections, and color-range clicks
 * therefore keep working while the editing area is temporarily rotated. PNG
 * and RGBA exports continue to use the native, unrotated document.
 */

export const MIN_EDITING_ROTATION = -180;
export const MAX_EDITING_ROTATION = 180;

/** Clamp an editing-view angle to an integer in [-180, 180]. */
export function clampEditingRotation(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(
    MIN_EDITING_ROTATION,
    Math.min(MAX_EDITING_ROTATION, Math.round(numeric)),
  );
}

export class EditingViewRotation {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   stage: HTMLElement,
   *   layerManager: import('./layers.js').LayerManager,
   *   onChange?: (angle: number) => void
   * }} options
   */
  constructor(options) {
    this.canvas = options.canvas;
    this.stage = options.stage;
    this.layerManager = options.layerManager;
    this.onChange = options.onChange ?? null;

    this.angle = 0;
    this.scale = 1;
    this.baseWidth = 0;
    this.baseHeight = 0;

    this._onWindowResize = () => this.refresh();
    this._resizeObserver = null;

    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => this.refresh());
      this._resizeObserver.observe(this.stage);
    } else {
      window.addEventListener('resize', this._onWindowResize);
    }

    this.refresh();
  }

  /** Apply a temporary rotation angle. */
  setAngle(value) {
    const angle = clampEditingRotation(value);
    this.angle = angle;
    this._apply();
    this.onChange?.(angle);
    return angle;
  }

  /** Remove the temporary rotation and return editing to the native view. */
  reset() {
    return this.setAngle(0);
  }

  /** Re-measure the stage/canvas and reapply the current rotation. */
  refresh() {
    this._apply();
  }

  /** Remove listeners and clear the CSS transform. */
  destroy() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    } else {
      window.removeEventListener('resize', this._onWindowResize);
    }
    this.canvas.style.transform = '';
    this.canvas.style.transformOrigin = '';
    this.angle = 0;
    this.scale = 1;
  }

  _measure() {
    const style = getComputedStyle(this.canvas);
    this.baseWidth = parseFloat(style.width) || this.canvas.width || 1;
    this.baseHeight = parseFloat(style.height) || this.canvas.height || 1;
  }

  _apply() {
    this._measure();

    if (this.angle === 0) {
      this.scale = 1;
      this.canvas.style.transform = '';
      this.canvas.style.transformOrigin = '';
      return;
    }

    const stageStyle = getComputedStyle(this.stage);
    const stageRect = this.stage.getBoundingClientRect();
    const availableWidth = Math.max(
      1,
      stageRect.width
        - parseFloat(stageStyle.borderLeftWidth || '0')
        - parseFloat(stageStyle.borderRightWidth || '0')
        - parseFloat(stageStyle.paddingLeft || '0')
        - parseFloat(stageStyle.paddingRight || '0'),
    );
    const availableHeight = Math.max(
      1,
      stageRect.height
        - parseFloat(stageStyle.borderTopWidth || '0')
        - parseFloat(stageStyle.borderBottomWidth || '0')
        - parseFloat(stageStyle.paddingTop || '0')
        - parseFloat(stageStyle.paddingBottom || '0'),
    );

    const radians = Math.abs((this.angle * Math.PI) / 180);
    const rotatedWidth = this.baseWidth * Math.cos(radians)
      + this.baseHeight * Math.sin(radians);
    const rotatedHeight = this.baseWidth * Math.sin(radians)
      + this.baseHeight * Math.cos(radians);
    const scale = Math.min(
      1,
      availableWidth / rotatedWidth,
      availableHeight / rotatedHeight,
    );

    this.scale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    this.canvas.style.transformOrigin = 'center center';
    this.canvas.style.transform =
      `rotate(${this.angle}deg) scale(${this.scale})`;
  }

  /**
   * Convert a pointer event into native document coordinates. At angle 0 the
   * mapping is identical to the untransformed canvas mapping; otherwise the
   * inverse of `rotate(angle) scale(scale)` is applied around the canvas center.
   * @param {PointerEvent} event
   * @returns {{x: number, y: number}}
   */
  toDocumentPoint(event) {
    const nativeWidth = this.layerManager.width;
    const nativeHeight = this.layerManager.height;

    if (this.angle === 0 || this.scale <= 0) {
      const rect = this.canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      return {
        x: (event.clientX - rect.left) * (nativeWidth / width),
        y: (event.clientY - rect.top) * (nativeHeight / height),
      };
    }

    const rect = this.canvas.getBoundingClientRect();
    const centerX = (rect.left + rect.right) / 2;
    const centerY = (rect.top + rect.bottom) / 2;
    const visualX = event.clientX - centerX;
    const visualY = event.clientY - centerY;
    const radians = (this.angle * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);

    // visual = rotate(angle) * scale(scale * localBase); invert both.
    const localX = (cos * visualX + sin * visualY) / this.scale;
    const localY = (-sin * visualX + cos * visualY) / this.scale;
    const baseWidth = Math.max(1, this.baseWidth);
    const baseHeight = Math.max(1, this.baseHeight);

    return {
      x: (localX / baseWidth + 0.5) * nativeWidth,
      y: (localY / baseHeight + 0.5) * nativeHeight,
    };
  }
}
