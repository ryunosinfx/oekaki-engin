/**
 * Canvas compositor for layers and live stroke previews.
 *
 * `displayCanvas` is what the user sees. `previewCanvas` is a hidden working
 * canvas used while dragging: it holds a copy of the active layer plus the
 * in-progress stroke, so previews respect layer opacity and erasing.
 */

export function drawComposite(ctx, layers) {
  ctx.save();
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;

  for (const layer of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(layer.canvas, 0, 0);
  }

  ctx.restore();
}

export class CanvasRenderer {
  /**
   * @param {{displayCanvas: HTMLCanvasElement, previewCanvas: HTMLCanvasElement, layerManager: import('./layers.js').LayerManager}} options
   */
  constructor({ displayCanvas, previewCanvas, layerManager }) {
    this.displayCanvas = displayCanvas;
    this.previewCanvas = previewCanvas;
    this.layerManager = layerManager;

    /** @type {{layerId: string, canvas: HTMLCanvasElement} | null} */
    this._preview = null;
    this._rafId = null;
  }

  /** Resize the visible and preview canvases to the document dimensions. */
  resize(width, height) {
    this.displayCanvas.width = width;
    this.displayCanvas.height = height;

    this.previewCanvas.width = width;
    this.previewCanvas.height = height;

    this._preview = null;
    this.requestComposite();
  }

  /**
   * Set (or replace) the in-progress preview.
   * @param {{layerId: string, canvas: HTMLCanvasElement} | null} preview
   */
  setPreview(preview) {
    this._preview = preview;
    this.requestComposite();
  }

  clearPreview() {
    this._preview = null;
    this.requestComposite();
  }

  /** Schedule a composite on the next animation frame. */
  requestComposite() {
    if (this._rafId !== null) return;

    const raf = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (callback) => setTimeout(callback, 16);

    this._rafId = raf(() => {
      this._rafId = null;
      this.compositeNow();
    });
  }

  /** Composite immediately. */
  compositeNow() {
    const ctx = this.displayCanvas.getContext('2d');
    if (!ctx) return;

    const preview = this._preview;
    const width = this.displayCanvas.width;
    const height = this.displayCanvas.height;

    ctx.save();
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    for (const layer of this.layerManager.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;

      ctx.globalAlpha = layer.opacity;

      if (preview && preview.layerId === layer.id) {
        // Preview canvas already contains a copy of this layer plus the stroke.
        ctx.drawImage(preview.canvas, 0, 0);
      } else {
        ctx.drawImage(layer.canvas, 0, 0);
      }
    }

    ctx.restore();
  }
}
