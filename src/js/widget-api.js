/**
 * Embedding API for Canvas Studio.
 *
 * Call `createCanvasStudio` with a container element, an image size, an optional
 * display size, and a profile. The widget builds its own open shadow root,
 * loads the same CSS/UI modules used by the standalone page, and mounts an
 * independent app instance inside that container.
 *
 * The controller returns the same composite through three binary formats:
 * `exportRGBA()` synchronously returns raw row-major RGBA pixels as Uint8Array,
 * `exportPNG()` resolves to encoded PNG bytes as Uint8Array, and `exportPSD()`
 * synchronously returns an Adobe Photoshop PSD (version 1) with every layer
 * retained (name, stack order, visibility, opacity, blend mode and rasterized
 * text content). `exportJSON()` resolves to a JSON string whose `layers` array
 * carries each layer's `format` (`png`) and unpadded `binaryBase64Url` bytes.
 */

import { mountStudio } from './app.js';
import { resolveStudioOptions } from './profile.js';
import { STUDIO_WIDGET_MARKUP } from './widget-template.js';

/** Containers may be reused after destroy(), but only via a shadow root owned by this API. */
const activeWidgets = new WeakMap();
const ownedShadowRoots = new WeakSet();

/**
 * Mount Canvas Studio inside a host element.
 *
 * @param {{
 *   container: HTMLElement | string,
 *   imageSize?: { width?: number, height?: number },
 *   widgetSize?: { width: number, height: number },
 *   profile?: {
 *     layers?: Array<{
 *       name?: string,
 *       blendMode?: 'normal' | 'multiply' | 'subtract' | 'そのまま' | '乗算' | '減算',
 *       strokeColorLocked?: boolean,
 *       editLocked?: boolean,
 *       fixedColor?: string,
 *       opacity?: number,
 *       visible?: boolean,
 *       fill?: string | null,
 *       offsetX?: number,
 *       offsetY?: number,
 *       kind?: 'paint' | 'text',
 *       text?: {
 *         content?: string,
 *         x?: number,
 *         y?: number,
 *         style?: {
 *           fontFamily?: string,
 *           fontSize?: number,
 *           fontWeight?: number | 'normal' | 'bold',
 *           fontStyle?: 'normal' | 'italic',
 *           fill?: string,
 *           stroke?: string | null,
 *           strokeWidth?: number,
 *           strokeLineJoin?: 'miter' | 'round' | 'bevel',
 *           strokeLineCap?: 'butt' | 'round' | 'square',
 *           letterSpacing?: number,
 *           lineHeight?: number,
 *           opacity?: number,
 *           textDecoration?: 'none' | 'underline' | 'line-through' | 'underline line-through',
 *           textAnchor?: 'start' | 'middle' | 'end' | 'left' | 'center' | 'right',
 *           dominantBaseline?: 'alphabetic' | 'middle' | 'top' | 'bottom' | 'hanging'
 *         }
 *       }
 *     }>,
 *     activeLayer?: number | string,
 *     palette?: Array<string | { value: string, name?: string }>,
 *     color?: string,
 *     brushSize?: number,
 *     colorBoundary?: number,
 *     tool?: 'brush' | 'eraser' | 'lasso' | 'color-select' | 'layer-move'
 *   }
 * }} options
 * @returns {{
 *   container: HTMLElement,
 *   shadowRoot: ShadowRoot,
 *   exportPNG: () => Promise<Uint8Array>,
 *   exportRGBA: () => Uint8Array,
 *   exportPSD: () => Uint8Array,
 *   exportJSON: () => Promise<string>,
 *   getProfile: () => object, // includes each layer's kind, offsets, and, for text layers, its SVG-equivalent model and svg markup
 *   destroy: () => void
 * }}
 */
export function createCanvasStudio(options) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('createCanvasStudio options must be an object.');
  }

  if (typeof document === 'undefined') {
    throw new Error('Canvas Studio embedding requires a browser document.');
  }

  const container = resolveContainer(options.container);
  if (activeWidgets.has(container)) {
    throw new Error('This container already has an active Canvas Studio instance.');
  }

  const widgetSize = resolveWidgetSize(options.widgetSize);

  // Validate the profile and image dimensions before touching host DOM.
  resolveStudioOptions({
    imageSize: options.imageSize,
    profile: options.profile,
  });

  const previousWidth = container.style.width;
  const previousHeight = container.style.height;

  let shadowRoot;
  if (container.shadowRoot) {
    if (!ownedShadowRoots.has(container.shadowRoot)) {
      throw new Error(
        'The target container already has a shadow root. Canvas Studio needs an element it owns.',
      );
    }
    shadowRoot = container.shadowRoot;
    shadowRoot.replaceChildren();
  } else {
    shadowRoot = container.attachShadow({ mode: 'open' });
    ownedShadowRoots.add(shadowRoot);
  }

  if (widgetSize) {
    container.style.width = `${widgetSize.width}px`;
    container.style.height = `${widgetSize.height}px`;
  }

  try {
    const baseUrl = import.meta.url;
    for (const stylesheet of ['../css/style.css', '../css/embed.css']) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL(stylesheet, baseUrl).href;
      shadowRoot.append(link);
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'studio-root';
    wrapper.setAttribute('role', 'application');
    wrapper.setAttribute('aria-label', 'Canvas Studio');
    wrapper.innerHTML = STUDIO_WIDGET_MARKUP;
    shadowRoot.append(wrapper);

    // Library embeddings intentionally ignore the standalone tab feature.
    const app = mountStudio({
      root: shadowRoot,
      host: container,
      imageSize: options.imageSize,
      profile: options.profile,
      tabs: false,
    });

    let destroyed = false;

    const controller = {
      container,
      shadowRoot,
      exportPNG: () => app.exportPNG(),
      exportRGBA: () => app.exportRGBA(),
      exportPSD: () => app.exportPSD(),
      exportJSON: () => app.exportJSON(),
      getProfile: () => app.getProfile(),
      destroy: () => {
        if (destroyed) return;
        destroyed = true;

        app.destroy();
        shadowRoot.replaceChildren();

        // Restore only the host styles that this API changed.
        container.style.width = previousWidth;
        container.style.height = previousHeight;
        activeWidgets.delete(container);
      },
    };

    activeWidgets.set(container, controller);
    return controller;
  } catch (error) {
    shadowRoot.replaceChildren();
    container.style.width = previousWidth;
    container.style.height = previousHeight;
    throw error;
  }
}

function resolveContainer(rawContainer) {
  let container = rawContainer;

  if (typeof rawContainer === 'string') {
    container = document.querySelector(rawContainer);
  }

  if (!(container instanceof HTMLElement)) {
    throw new TypeError(
      'container must be a host HTMLElement or a CSS selector that resolves to one.',
    );
  }

  return container;
}

function resolveWidgetSize(widgetSize) {
  if (widgetSize === undefined) return null;

  if (widgetSize === null || typeof widgetSize !== 'object') {
    throw new TypeError('widgetSize must be an object with positive width and height.');
  }

  const width = Number(widgetSize.width);
  const height = Number(widgetSize.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RangeError('widgetSize.width and widgetSize.height must be positive numbers.');
  }

  return { width, height };
}
