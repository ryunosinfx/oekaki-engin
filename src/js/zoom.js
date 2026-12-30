/**
 * Canvas zoom and scroll viewport controller.
 *
 * The document is never rescaled: the canvas CSS box is scaled and placed in a
 * scrollable wrapper. Zoom steps and minimap dragging update scroll positions
 * directly (never smoothly), so dragging the miniature remains snappy.
 */

export const MIN_ZOOM = 50;
export const MAX_ZOOM = 400;
export const DEFAULT_ZOOM = 100;
export const ZOOM_STEP = 10;

/** Clamp a zoom percentage to the supported range and round it to a whole percent. */
export function clampZoom(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(numeric)));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

export class ZoomViewport {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   viewport: HTMLElement,
   *   content: HTMLElement,
   *   getDocumentSize: () => {width: number, height: number},
   *   onChange?: (info: {zoom: number, reason: string}) => void
   * }} options
   */
  constructor(options) {
    if (!options?.canvas || !options?.viewport || !options?.content) {
      throw new Error('ZoomViewport requires canvas, viewport, and content elements.');
    }
    if (typeof options.getDocumentSize !== 'function') {
      throw new Error('ZoomViewport requires a getDocumentSize callback.');
    }

    this.canvas = options.canvas;
    this.viewport = options.viewport;
    this.content = options.content;
    this.getDocumentSize = options.getDocumentSize;
    this.onChange = options.onChange ?? null;

    this.zoom = DEFAULT_ZOOM;
    this.fitScale = 1;
    this.canvasCssWidth = 1;
    this.canvasCssHeight = 1;

    this._onScroll = () => this._emit('scroll');
    this._resizeObserver = null;
    this._onWindowResize = () => this.refreshLayout({ preserveCenter: true });

    this.viewport.addEventListener('scroll', this._onScroll, { passive: true });

    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => {
        this.refreshLayout({ preserveCenter: true });
      });
      this._resizeObserver.observe(this.viewport);
    } else {
      window.addEventListener('resize', this._onWindowResize);
    }

    this.refreshLayout({ preserveCenter: false });
  }

  /** Change zoom percentage while keeping the current view centered. */
  setZoom(value) {
    const next = clampZoom(value);
    this.zoom = next;
    this.refreshLayout({ preserveCenter: true });
    return this.zoom;
  }

  /** Relative zoom for buttons and shortcuts. */
  zoomBy(delta) {
    return this.setZoom(this.zoom + Number(delta));
  }

  /** Return to 100% (the fitted default view). */
  resetZoom() {
    return this.setZoom(DEFAULT_ZOOM);
  }

  /** Re-measure the viewport/document and apply the current zoom. */
  refreshLayout({ preserveCenter = true } = {}) {
    const { width, height } = this.getDocumentSize();
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;

    const viewWidth = Math.max(1, this.viewport.clientWidth);
    const viewHeight = Math.max(1, this.viewport.clientHeight);
    const center = preserveCenter
      ? this.getVisibleRect().center
      : { x: width / 2, y: height / 2 };

    const fitScale = Math.min(1, viewWidth / width, viewHeight / height);
    this.fitScale = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1;

    const canvasWidth = width * this.fitScale * (this.zoom / 100);
    const canvasHeight = height * this.fitScale * (this.zoom / 100);
    this.canvasCssWidth = Math.max(1, canvasWidth);
    this.canvasCssHeight = Math.max(1, canvasHeight);

    this.canvas.style.width = `${this.canvasCssWidth}px`;
    this.canvas.style.height = `${this.canvasCssHeight}px`;

    const contentWidth = Math.max(viewWidth, this.canvasCssWidth);
    const contentHeight = Math.max(viewHeight, this.canvasCssHeight);
    this.content.style.width = `${contentWidth}px`;
    this.content.style.height = `${contentHeight}px`;

    const canvasLeft = (contentWidth - this.canvasCssWidth) / 2;
    const canvasTop = (contentHeight - this.canvasCssHeight) / 2;
    const maxScrollLeft = Math.max(0, contentWidth - viewWidth);
    const maxScrollTop = Math.max(0, contentHeight - viewHeight);

    const targetScrollLeft = canvasLeft
      + (center.x / width) * this.canvasCssWidth
      - viewWidth / 2;
    const targetScrollTop = canvasTop
      + (center.y / height) * this.canvasCssHeight
      - viewHeight / 2;

    // Setting scrollLeft/scrollTop is a direct, non-animated jump.
    this.viewport.scrollLeft = clamp(targetScrollLeft, 0, maxScrollLeft);
    this.viewport.scrollTop = clamp(targetScrollTop, 0, maxScrollTop);

    this._emit('layout');
  }

  /**
   * Current visible image rectangle in document coordinates.
   * @returns {{x0: number, y0: number, x1: number, y1: number, width: number, height: number, center: {x: number, y: number}}}
   */
  getVisibleRect() {
    const { width, height } = this.getDocumentSize();
    const viewWidth = Math.max(1, this.viewport.clientWidth);
    const viewHeight = Math.max(1, this.viewport.clientHeight);
    const canvasWidth = this.canvasCssWidth;
    const canvasHeight = this.canvasCssHeight;
    const contentWidth = Math.max(viewWidth, canvasWidth);
    const contentHeight = Math.max(viewHeight, canvasHeight);
    const canvasLeft = (contentWidth - canvasWidth) / 2;
    const canvasTop = (contentHeight - canvasHeight) / 2;

    const scrollLeft = this.viewport.scrollLeft;
    const scrollTop = this.viewport.scrollTop;

    const canvasX0 = clamp(scrollLeft - canvasLeft, 0, canvasWidth);
    const canvasX1 = clamp(scrollLeft + viewWidth - canvasLeft, 0, canvasWidth);
    const canvasY0 = clamp(scrollTop - canvasTop, 0, canvasHeight);
    const canvasY1 = clamp(scrollTop + viewHeight - canvasTop, 0, canvasHeight);

    const x0 = (canvasX0 / canvasWidth) * width;
    const x1 = (canvasX1 / canvasWidth) * width;
    const y0 = (canvasY0 / canvasHeight) * height;
    const y1 = (canvasY1 / canvasHeight) * height;

    return {
      x0, y0, x1, y1,
      width: x1 - x0,
      height: y1 - y0,
      center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
    };
  }

  /**
   * Scroll so the visible rectangle's image-space top-left is near (x0, y0).
   * The requested position is clamped so the image viewport stays valid.
   */
  scrollToRectTopLeft(x0, y0) {
    const { width, height } = this.getDocumentSize();
    const rect = this.getVisibleRect();
    const visibleWidth = rect.width;
    const visibleHeight = rect.height;
    const targetX0 = clamp(Number(x0) || 0, 0, Math.max(0, width - visibleWidth));
    const targetY0 = clamp(Number(y0) || 0, 0, Math.max(0, height - visibleHeight));

    const viewWidth = Math.max(1, this.viewport.clientWidth);
    const viewHeight = Math.max(1, this.viewport.clientHeight);
    const contentWidth = Math.max(viewWidth, this.canvasCssWidth);
    const contentHeight = Math.max(viewHeight, this.canvasCssHeight);
    const canvasLeft = (contentWidth - this.canvasCssWidth) / 2;
    const canvasTop = (contentHeight - this.canvasCssHeight) / 2;

    const desiredScrollLeft = canvasLeft + (targetX0 / width) * this.canvasCssWidth;
    const desiredScrollTop = canvasTop + (targetY0 / height) * this.canvasCssHeight;

    this.viewport.scrollLeft = clamp(
      desiredScrollLeft,
      0,
      Math.max(0, contentWidth - viewWidth),
    );
    this.viewport.scrollTop = clamp(
      desiredScrollTop,
      0,
      Math.max(0, contentHeight - viewHeight),
    );
    this._emit('scroll');
  }

  /** Current zoom percentage. */
  getZoom() {
    return this.zoom;
  }

  _emit(reason) {
    this.onChange?.({ zoom: this.zoom, reason });
  }

  destroy() {
    this.viewport.removeEventListener('scroll', this._onScroll);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    } else {
      window.removeEventListener('resize', this._onWindowResize);
    }
  }
}
