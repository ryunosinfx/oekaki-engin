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
   *   fixedColor?: string,
   *   selection?: object | null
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
    this.fixedColor = normalizeHexColor(options.fixedColor, DEFAULT_LAYER_FIXED_COLOR);
    this.selection = options.selection ?? null;

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;

    this.ctx = this.canvas.getContext('2d');
    if (!this.ctx) {
      throw new Error('2D canvas context is not available in this browser.');
    }

    if (options.fill) {
      this.fill(options.fill);
    }
  }

  /** Fill the whole layer with a solid color. */
  fill(color) {
    this.ctx.save();
    this.ctx.fillStyle = color;
    this.ctx.fillRect(0, 0, this.width, this.height);
    this.ctx.restore();
  }

  /** Erase all pixels on this layer. */
  clear() {
    this.ctx.save();
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.restore();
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
   *   fixedColor?: string,
   *   opacity?: number,
   *   visible?: boolean,
   *   fill?: string | null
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
        fixedColor: spec.fixedColor,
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
   * Create a transparent layer above the active layer and select it.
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
      layer.canvas,
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
    ctx.restore();
  }
}

function clampOpacity(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return Math.max(0, Math.min(1, numeric));
}

function normalizeBlendMode(value) {
  return value === 'multiply' || value === 'subtract' ? value : 'normal';
}
