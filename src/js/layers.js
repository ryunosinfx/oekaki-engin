/**
 * Paint layers. Each layer owns an off-screen canvas at the document's native
 * pixel size and is composited onto the visible canvas by the renderer.
 */

import {
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_LAYER_FIXED_COLOR,
  DEFAULT_LAYER_NAME,
  normalizeHexColor,
} from './config.js';
import {
  cloneTextItem,
  createDefaultTextItem,
  createTextSvgMarkup,
  normalizeTextItem,
  renderTextToCanvas,
} from './svg-text.js';

export class Layer {
  /**
   * @param {{
   *   id: string,
   *   name: string,
   *   width: number,
   *   height: number,
   *   opacity?: number,
   *   visible?: boolean,
   *   fill?: string | null,
   *   blendMode?: string,
   *   strokeColorLocked?: boolean,
   *   editLocked?: boolean,
   *   fixedColor?: string,
   *   selection?: object | null,
   *   kind?: 'paint' | 'text',
   *   offsetX?: number,
   *   offsetY?: number,
   *   text?: object
   * }} options
   */
  constructor(options) {
    this.id = options.id;
    this.name = options.name;
    this.width = options.width;
    this.height = options.height;
    this.opacity = clampOpacity(options.opacity ?? 1);
    this.visible = options.visible !== false;
    this.blendMode = normalizeBlendMode(options.blendMode);
    this.strokeColorLocked = Boolean(options.strokeColorLocked);
    this.editLocked = Boolean(options.editLocked);
    this.fixedColor = normalizeHexColor(options.fixedColor, DEFAULT_LAYER_FIXED_COLOR);
    this.selection = options.selection ?? null;
    this.kind = options.kind === 'text' ? 'text' : 'paint';

    // Paint pixels stay in layer-local coordinates. The offset moves the
    // rendered layer as a unit without rewriting its raster. Text layers keep
    // their text model in document coordinates and use the offset only for any
    // paint raster they may carry.
    this.offsetX = normalizeLayerOffset(options.offsetX, this.width);
    this.offsetY = normalizeLayerOffset(options.offsetY, this.height);

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;

    /** Raster cache key from the last persisted capture, or null after pixels change. */
    this.currentRasterKey = null;

    this.ctx = this.canvas.getContext('2d');
    if (!this.ctx) {
      throw new Error('2D canvas context is not available in this browser.');
    }

    /** SVG-equivalent text model. Paint layers have no text model. */
    this.text = null;
    /** Serialized SVG markup mirroring the text model. */
    this.svgMarkup = '';
    /** Off-screen raster cache for a text layer's SVG text. */
    this.textCanvas = null;
    /** Combined raster of this layer's paint plus text raster for compositing. */
    this.renderCanvas = null;

    if (this.kind === 'text') {
      this.text = normalizeTextItem(
        options.text ?? createDefaultTextItem(this.width, this.height),
        { width: this.width, height: this.height },
      );
      this.textCanvas = document.createElement('canvas');
      this.textCanvas.width = this.width;
      this.textCanvas.height = this.height;
      this.renderCanvas = document.createElement('canvas');
      this.renderCanvas.width = this.width;
      this.renderCanvas.height = this.height;
      this._syncText();
    }

    if (options.fill) {
      this.fill(options.fill);
    }
  }

  _syncText() {
    this.svgMarkup = createTextSvgMarkup(this.text, this.width, this.height);
  }

  /** Return a cloned copy of the SVG-equivalent text model. */
  getTextSnapshot() {
    return cloneTextItem(this.text);
  }

  /** Serialized SVG markup retained as the text layer's vector representation. */
  getSvgMarkup() {
    return this.svgMarkup;
  }

  /** Replace the entire text model of a text layer. */
  setText(rawText) {
    if (this.kind !== 'text') return false;
    this.text = normalizeTextItem(
      rawText ?? createDefaultTextItem(this.width, this.height),
      { width: this.width, height: this.height },
    );
    this._syncText();
    return true;
  }

  /** Update only the text content while keeping position/style. */
  setTextContent(content) {
    if (this.kind !== 'text') return false;
    return this.setText({ ...this.text, content });
  }

  /** Update CSS/SVG-compatible style fields while keeping content/position. */
  setTextStyle(style) {
    if (this.kind !== 'text') return false;
    return this.setText({ ...this.text, style });
  }

  /** Update the text layer's document-space position. */
  setTextPosition(x, y) {
    if (this.kind !== 'text') return false;
    return this.setText({ ...this.text, x, y });
  }

  /** Lazily rasterize the SVG-equivalent text model into its cache canvas. */
  getTextCanvas() {
    if (this.kind !== 'text') return null;

    if (!this.textCanvas) {
      this.textCanvas = document.createElement('canvas');
      this.textCanvas.width = this.width;
      this.textCanvas.height = this.height;
    }

    renderTextToCanvas(this.text, this.textCanvas);
    return this.textCanvas;
  }

  /**
   * Canvas used for compositing. Paint layers return their native raster;
   * text layers return paint + rasterized SVG text combined at native size.
   */
  getRenderCanvas() {
    if (this.kind !== 'text') return this.canvas;

    if (!this.renderCanvas) {
      this.renderCanvas = document.createElement('canvas');
      this.renderCanvas.width = this.width;
      this.renderCanvas.height = this.height;
    }

    const ctx = this.renderCanvas.getContext('2d');
    if (!ctx) return this.canvas;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.canvas, this.offsetX, this.offsetY);
    ctx.drawImage(this.getTextCanvas(), 0, 0);
    ctx.restore();
    return this.renderCanvas;
  }

  /**
   * Return a document-space canvas for exports and thumbnails. Paint layers
   * are shifted by their layer offset; text layers already include the paint
   * offset plus document-positioned text in getRenderCanvas().
   */
  getAlignedRenderCanvas() {
    if (this.kind === 'text') return this.getRenderCanvas();
    if (this.offsetX === 0 && this.offsetY === 0) return this.canvas;

    const aligned = document.createElement('canvas');
    aligned.width = this.width;
    aligned.height = this.height;
    const ctx = aligned.getContext('2d');
    if (!ctx) return this.canvas;
    ctx.drawImage(this.canvas, this.offsetX, this.offsetY);
    return aligned;
  }

  /**
   * Release raster caches that can be rebuilt from the model. Used when a tab
   * is inactive so memory scales with the visible document rather than every
   * text layer ever opened.
   */
  releaseRasterCache() {
    if (this.kind !== 'text') return;
    this.textCanvas = null;
    this.renderCanvas = null;
  }

  /** Mark that the layer's paint raster changed and needs a fresh snapshot key. */
  markRasterChanged() {
    this.currentRasterKey = null;
  }

  /** Fill the whole layer with a solid color. */
  fill(color) {
    this.ctx.save();
    this.ctx.fillStyle = color;
    this.ctx.fillRect(0, 0, this.width, this.height);
    this.ctx.restore();
    this.markRasterChanged();
  }

  /** Erase all paint pixels and, for a text layer, empty its text content. */
  clear() {
    this.ctx.save();
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.restore();
    this.markRasterChanged();
    if (this.kind === 'text') {
      this.text = {
        ...this.text,
        content: '',
      };
      this._syncText();
    }
  }

  /**
   * Display transparency complement of opacity: 0 is fully opaque and 1 is
   * fully transparent. The stored/composited property remains opacity.
   */
  get transparency() {
    return 1 - this.opacity;
  }
}

export class LayerManager {
  /**
   * @param {{width: number, height: number}} size
   */
  constructor({ width, height }) {
    this.width = width;
    this.height = height;
    /** @type {Layer[]} Bottom-to-top order. */
    this.layers = [];
    this.activeLayerId = null;
    this._idCounter = 0;
    this._nextLayerNumber = 1;
    this.reset();
  }

  /**
   * Replace the document with a single white background layer.
   */
  reset() {
    this.layers = [];
    this.activeLayerId = null;
    this._idCounter = 0;
    this._nextLayerNumber = 1;
    this._nextTextNumber = 1;

    const background = this._buildLayer({
      name: DEFAULT_LAYER_NAME,
      fill: DEFAULT_BACKGROUND_COLOR,
    });

    this.layers.push(background);
    this.activeLayerId = background.id;
  }

  /**
   * Replace the stack with preconfigured layers from a host profile.
   * Layer specs are ordered bottom-to-top. IDs and the next default layer number
   * are reset so a profile behaves like a fresh document.
   *
   * @param {Array<{
   *   name: string,
   *   blendMode?: string,
   *   strokeColorLocked?: boolean,
   *   editLocked?: boolean,
   *   fixedColor?: string,
   *   opacity?: number,
   *   visible?: boolean,
   *   fill?: string | null,
   *   kind?: 'paint' | 'text',
   *   text?: object,
   *   offsetX?: number,
   *   offsetY?: number
   * }>} layerSpecs
   * @param {number} [activeLayerIndex]
   */
  applyProfile(layerSpecs, activeLayerIndex = layerSpecs.length - 1) {
    if (!Array.isArray(layerSpecs) || layerSpecs.length === 0) {
      throw new TypeError('layerSpecs must contain at least one layer.');
    }

    this.layers = [];
    this.activeLayerId = null;
    this._idCounter = 0;
    this._nextLayerNumber = layerSpecs.length + 1;
    this._nextTextNumber = layerSpecs.filter((spec) => spec.kind === 'text').length + 1;

    for (const spec of layerSpecs) {
      this._idCounter += 1;
      const layer = new Layer({
        id: `layer-${this._idCounter}`,
        name: spec.name,
        width: this.width,
        height: this.height,
        opacity: spec.opacity ?? 1,
        visible: spec.visible !== false,
        fill: spec.fill ?? null,
        blendMode: spec.blendMode,
        strokeColorLocked: spec.strokeColorLocked,
        editLocked: spec.editLocked,
        fixedColor: spec.fixedColor,
        kind: spec.kind,
        text: spec.text,
        offsetX: spec.offsetX,
        offsetY: spec.offsetY,
      });
      this.layers.push(layer);
    }

    const index = Math.max(
      0,
      Math.min(
        Number.isInteger(activeLayerIndex) ? activeLayerIndex : this.layers.length - 1,
        this.layers.length - 1,
      ),
    );
    this.activeLayerId = this.layers[index].id;
  }

  _buildLayer({ name, fill = null }) {
    this._idCounter += 1;

    return new Layer({
      id: `layer-${this._idCounter}`,
      name,
      width: this.width,
      height: this.height,
      opacity: 1,
      visible: true,
      fill,
    });
  }

  /**
   * Create a layer object without inserting it. Used by UNDO/REDO commands so
   * that repeated redo operations do not keep incrementing the layer number.
   * @param {string | null} [name]
   * @returns {Layer}
   */
  createLayer(name = null) {
    const resolvedName = name ?? `レイヤー ${this._nextLayerNumber++}`;
    return this._buildLayer({ name: resolvedName });
  }

  /**
   * Create a text layer object without inserting it. Its SVG-equivalent text
   * model starts empty and centered; repeated UNDO/REDO reuses the same object.
   * @param {string | null} [name]
   * @returns {Layer}
   */
  createTextLayer(name = null) {
    const resolvedName = name ?? `テキスト ${this._nextTextNumber++}`;
    this._idCounter += 1;
    return new Layer({
      id: `layer-${this._idCounter}`,
      name: resolvedName,
      width: this.width,
      height: this.height,
      opacity: 1,
      visible: true,
      fill: null,
      kind: 'text',
      text: createDefaultTextItem(this.width, this.height),
    });
  }

  /**
   * Create a transparent paint layer above the active layer and select it.
   * @returns {Layer}
   */
  addLayer() {
    const activeIndex = this.getActiveIndex();
    const insertionIndex = activeIndex >= 0 ? activeIndex + 1 : this.layers.length;

    const layer = this.createLayer();
    this.insertLayer(layer, insertionIndex);
    this.selectLayer(layer.id);
    return layer;
  }

  /**
   * Create a text layer above the active layer and select it.
   * @returns {Layer}
   */
  addTextLayer() {
    const activeIndex = this.getActiveIndex();
    const insertionIndex = activeIndex >= 0 ? activeIndex + 1 : this.layers.length;

    const layer = this.createTextLayer();
    this.insertLayer(layer, insertionIndex);
    this.selectLayer(layer.id);
    return layer;
  }

  /** @param {string} id */
  getLayer(id) {
    return this.layers.find((layer) => layer.id === id) ?? null;
  }

  getActiveLayer() {
    return this.getLayer(this.activeLayerId);
  }

  /** @param {string} id */
  getActiveIndex() {
    return this.layers.findIndex((layer) => layer.id === this.activeLayerId);
  }

  /** @param {string} id */
  getLayerIndex(id) {
    return this.layers.findIndex((layer) => layer.id === id);
  }

  /** @param {string} id */
  selectLayer(id) {
    if (!this.getLayer(id)) return false;
    this.activeLayerId = id;
    return true;
  }

  /**
   * Insert an existing layer at a specific stack position.
   * @param {Layer} layer
   * @param {number} index
   */
  insertLayer(layer, index) {
    const clampedIndex = Math.max(0, Math.min(index, this.layers.length));
    this.layers.splice(clampedIndex, 0, layer);
  }

  /**
   * Remove a layer. If it was active, select the layer immediately below it
   * (or the new bottom layer).
   * @param {string} id
   * @returns {{layer: Layer, index: number} | null}
   */
  removeLayer(id) {
    const index = this.getLayerIndex(id);
    if (index < 0) return null;

    const [layer] = this.layers.splice(index, 1);

    if (this.activeLayerId === id) {
      const fallbackIndex = Math.max(0, index - 1);
      this.activeLayerId = this.layers[fallbackIndex]?.id ?? null;
    }

    return { layer, index };
  }

  /** @param {string} id @param {boolean} visible */
  setVisibility(id, visible) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.visible = Boolean(visible);
    return true;
  }

  /** @param {string} id @param {number} opacity 0..1 */
  setOpacity(id, opacity) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.opacity = clampOpacity(opacity);
    return true;
  }

  /**
   * Move a layer to a different stack position while preserving its identity
   * and active status. Positions are bottom-to-top indexes.
   * @param {string} id
   * @param {number} targetIndex
   * @returns {boolean}
   */
  moveLayerToIndex(id, targetIndex) {
    const from = this.getLayerIndex(id);
    if (from < 0) return false;
    if (this.layers.length <= 1) return true;
    if (!Number.isFinite(Number(targetIndex))) return false;

    const target = Math.max(
      0,
      Math.min(this.layers.length - 1, Math.round(Number(targetIndex))),
    );
    if (target === from) return true;

    const [layer] = this.layers.splice(from, 1);
    this.layers.splice(target, 0, layer);
    return true;
  }

  /** @param {string} id @param {string} name */
  setName(id, name) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.name = String(name);
    return true;
  }

  /** @param {string} id @param {string} blendMode */
  setBlendMode(id, blendMode) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.blendMode = normalizeBlendMode(blendMode);
    return true;
  }

  /** @param {string} id @param {boolean} locked */
  setStrokeColorLocked(id, locked) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.strokeColorLocked = Boolean(locked);
    return true;
  }

  /** @param {string} id @param {string} color */
  setFixedColor(id, color) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.fixedColor = normalizeHexColor(color, layer.fixedColor);
    return true;
  }

  /**
   * Set the active layer's document-space position offset. Paint content stays
   * in layer-local coordinates and is clipped when drawn at the offset.
   * @param {string} id @param {number} x @param {number} y
   */
  setOffset(id, x, y) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.offsetX = normalizeLayerOffset(x, layer.width);
    layer.offsetY = normalizeLayerOffset(y, layer.height);
    return true;
  }

  /** @param {string} id @param {boolean} locked */
  setEditLocked(id, locked) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.editLocked = Boolean(locked);
    return true;
  }

  /**
   * Assign the active range selection of a layer. Lasso polygons and color-range
   * spans are immutable data objects, so UNDO/REDO commands can retain them.
   * @param {string} id @param {object | null} selection
   */
  setSelection(id, selection) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.selection = selection ?? null;
    return true;
  }

  /** Replace the SVG-equivalent text model of a text layer. */
  setText(id, rawText) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    return layer.setText(rawText);
  }

  /** Update text content of a text layer. */
  setTextContent(id, content) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    return layer.setTextContent(content);
  }

  /** Update CSS/SVG-compatible style of a text layer. */
  setTextStyle(id, style) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    return layer.setTextStyle(style);
  }

  /** Update position of a text layer. */
  setTextPosition(id, x, y) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    return layer.setTextPosition(x, y);
  }

  /** @param {string} id */
  clearLayer(id) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    layer.clear();
    return true;
  }

  /**
   * Draw a fit-to-square thumbnail of a layer into the supplied canvas.
   * The layer's opacity is applied (so its transparency is visible), while
   * transparent pixels show the thumbnail's CSS checkerboard underneath.
   * @param {Layer} layer
   * @param {HTMLCanvasElement} thumbnailCanvas
   */
  static drawThumbnail(layer, thumbnailCanvas) {
    const ctx = thumbnailCanvas.getContext('2d');
    if (!ctx) return;

    const width = thumbnailCanvas.width;
    const height = thumbnailCanvas.height;
    ctx.clearRect(0, 0, width, height);

    const scale = Math.min(width / layer.width, height / layer.height);
    const drawWidth = layer.width * scale;
    const drawHeight = layer.height * scale;

    ctx.save();
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(
      layer.getAlignedRenderCanvas(),
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
    ctx.restore();
  }
}

function normalizeLayerOffset(value, dimension) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  const limit = Math.max(0, Math.floor(dimension) - 1);
  return Math.max(-limit, Math.min(limit, Math.round(numeric)));
}

function clampOpacity(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return Math.max(0, Math.min(1, numeric));
}

function normalizeBlendMode(value) {
  return value === 'multiply' || value === 'subtract' ? value : 'normal';
}
