/**
 * Floating input-window manager.
 *
 * Each `.floating-window` is positioned inside the layer that contains it,
 * dragged from its title bar, resized with its bottom-right handle, and
 * magnetically snapped to the layer's outer boundary and to other windows.
 *
 * Snapping threshold is inclusive: an edge within 10px of a target attaches.
 * Horizontal attachment uses the dragged window's left edge against the
 * target's right edge (and the reverse side for the right edge); the same
 * edge rule is applied vertically.
 */

export const FLOATING_SNAP_DISTANCE = 10;
export const MIN_FLOATING_WIDTH = 220;
export const MIN_FLOATING_HEIGHT = 150;

const LAYOUT_PADDING = 16;
const LAYOUT_GAP = 12;
const NARROW_LAYOUT_WIDTH = 980;

export class FloatingWindowManager {
  /**
   * @param {{ layer: HTMLElement, snapDistance?: number }} options
   */
  constructor({ layer, snapDistance = FLOATING_SNAP_DISTANCE }) {
    if (!layer) throw new Error('Floating window layer is missing.');
    if (typeof layer.querySelectorAll !== 'function') {
      throw new Error('Floating window layer must be an element.');
    }

    this.layer = layer;
    this.snapDistance = Number.isFinite(snapDistance) ? Math.max(0, snapDistance) : 10;
    this.minWidth = MIN_FLOATING_WIDTH;
    this.minHeight = MIN_FLOATING_HEIGHT;
    this._windows = Array.from(layer.querySelectorAll('.floating-window'));
    this._doc = layer.ownerDocument;
    this._bounds = null;
    this._initialized = false;
    this._userModified = false;
    this._active = null;
    this._zCounter = this._windows.length;
    this._listeners = [];
    this._minimizedStates = new Map();

    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onPointerCancel = this._handlePointerCancel.bind(this);
    this._onWindowResize = () => this._syncBounds();

    for (const windowElement of this._windows) {
      const titlebar = windowElement.querySelector('.window-titlebar') ?? windowElement;
      const resizeHandle = windowElement.querySelector('.window-resize-handle');

      const titleHandler = (event) => this._handleTitlePointerDown(event, windowElement);
      titlebar.addEventListener('pointerdown', titleHandler);
      this._listeners.push({ target: titlebar, type: 'pointerdown', handler: titleHandler });

      if (resizeHandle) {
        const resizeHandler = (event) => this._handleResizePointerDown(event, windowElement);
        resizeHandle.addEventListener('pointerdown', resizeHandler);
        this._listeners.push({
          target: resizeHandle,
          type: 'pointerdown',
          handler: resizeHandler,
        });
      }

      const minimizeBtn = windowElement.querySelector('.window-minimize-btn');
      if (minimizeBtn) {
        const handler = (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.minimize(windowElement);
        };
        minimizeBtn.addEventListener('click', handler);
        this._listeners.push({ target: minimizeBtn, type: 'click', handler });
      }

      const restoreBtn = windowElement.querySelector('.window-restore-btn');
      if (restoreBtn) {
        const handler = (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.restore(windowElement);
        };
        restoreBtn.addEventListener('click', handler);
        this._listeners.push({ target: restoreBtn, type: 'click', handler });
      }

      windowElement.style.zIndex = String(this._zCounter - this._windows.length + this._windows.indexOf(windowElement) + 1);
    }

    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => this._syncBounds());
      this._resizeObserver.observe(layer);
    } else {
      this._resizeObserver = null;
      this._listeners.push({ target: window, type: 'resize', handler: this._onWindowResize });
      window.addEventListener('resize', this._onWindowResize);
    }

    this._syncBounds();
  }

  /** Disconnect observers and remove all pointer/listener hooks. */
  destroy() {
    for (const { target, type, handler } of this._listeners) {
      target.removeEventListener(type, handler);
    }
    this._listeners = [];

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    this._finishActivePointer();
  }

  /** Collapse a window to its title bar while remembering its previous box. */
  minimize(windowElement) {
    if (!windowElement || windowElement.classList.contains('minimized')) return;
    if (!this._bounds) {
      this._syncBounds();
      if (!this._bounds) return;
    }

    this._userModified = true;
    const saved = {
      left: this._left(windowElement),
      top: this._top(windowElement),
      width: this._width(windowElement),
      height: this._height(windowElement),
    };
    this._minimizedStates.set(windowElement, saved);
    windowElement.classList.add('minimized');
    this._setWindowControlState(windowElement, true);
    this._applyGeometry(
      windowElement,
      saved.left,
      saved.top,
      saved.width,
      this._collapsedHeight(windowElement),
    );
    this._bringToFront(windowElement);
    this._clampWindowToBounds(windowElement);
  }

  /** Restore a minimized window to the box it had before minimization. */
  restore(windowElement) {
    if (!windowElement || !windowElement.classList.contains('minimized')) return;
    const saved = this._minimizedStates.get(windowElement) ?? {
      left: this._left(windowElement),
      top: this._top(windowElement),
      width: this._width(windowElement),
      height: this._height(windowElement),
    };

    this._userModified = true;
    windowElement.classList.remove('minimized');
    this._minimizedStates.delete(windowElement);
    this._setWindowControlState(windowElement, false);
    this._applyGeometry(windowElement, saved.left, saved.top, saved.width, saved.height);
    this._bringToFront(windowElement);
    if (this._bounds) this._clampWindowToBounds(windowElement);
  }

  _setWindowControlState(windowElement, minimized) {
    const minimizeBtn = windowElement.querySelector('.window-minimize-btn');
    const restoreBtn = windowElement.querySelector('.window-restore-btn');
    if (minimizeBtn) minimizeBtn.hidden = minimized;
    if (restoreBtn) restoreBtn.hidden = !minimized;
  }

  _collapsedHeight(windowElement) {
    const titlebar = windowElement.querySelector('.window-titlebar');
    if (!titlebar) return Math.min(this.minHeight, this._bounds?.height ?? this.minHeight);
    const rect = titlebar.getBoundingClientRect();
    // Include the floating window's top/bottom border so the title bar fills
    // the collapsed window exactly.
    return Math.max(1, rect.height + 2);
  }

  /**
   * Recompute bounds and keep windows inside the layer. When the layer first
   * gains real dimensions (for example after embedded CSS loads), assign the
   * default layout.
   */
  _syncBounds() {
    const rect = this.layer.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const previous = this._bounds;
    const changed = !previous || previous.width !== rect.width || previous.height !== rect.height;
    this._bounds = { width: rect.width, height: rect.height };

    // Embedded styles load asynchronously; the layer can briefly report an
    // intermediate size. Reapply the default layout on those changes until the
    // user has moved or resized a window, after which bounds changes clamp the
    // windows while preserving their chosen positions and sizes.
    if (!this._initialized || (!this._userModified && changed)) {
      this._initializeLayout(this._bounds);
      this._initialized = true;
      return;
    }

    for (const windowElement of this._windows) {
      this._clampWindowToBounds(windowElement);
    }
  }

  _initializeLayout({ width, height }) {
    const pad = LAYOUT_PADDING;
    const gap = LAYOUT_GAP;

    const paletteWindow = this._windowById('window-palette');
    const toolsWindow = this._windowById('window-tools');
    const layersWindow = this._windowById('window-layers');
    const minimapWindow = this._windowById('window-minimap');

    const paletteDefault = this._defaultSize(paletteWindow, 360, 334);
    const toolsDefault = this._defaultSize(toolsWindow, 380, 370);
    const layersDefault = this._defaultSize(layersWindow, 380, 474);
    const minimapDefault = this._defaultSize(minimapWindow, 220, 230);

    if (width < NARROW_LAYOUT_WIDTH) {
      const usableWidth = Math.max(1, width - pad * 2);
      const halfWidth = Math.max(1, Math.floor((usableWidth - gap) / 2));

      const paletteWidth = Math.min(paletteDefault.width, halfWidth);
      const toolsWidth = Math.min(toolsDefault.width, halfWidth);

      // Reserve enough room below the top row for the layers window. On short
      // stages the palette and tools windows shrink (their bodies scroll); on
      // tall stages their default heights fit without changing.
      const topRowHeightCap = Math.max(
        this.minHeight,
        height - pad * 2 - gap - this.minHeight,
      );
      const paletteHeight = Math.min(paletteDefault.height, topRowHeightCap);
      const toolsHeight = Math.min(toolsDefault.height, topRowHeightCap);

      this._applyGeometry(paletteWindow, pad, pad, paletteWidth, paletteHeight);
      this._applyGeometry(toolsWindow, width - pad - toolsWidth, pad, toolsWidth, toolsHeight);

      const layersTop = pad + Math.max(paletteHeight, toolsHeight) + gap;
      const availableHeight = height - layersTop - pad;
      const layersWidth = Math.min(layersDefault.width, Math.max(1, width - pad * 2));

      if (layersWindow) {
        if (availableHeight >= Math.min(this.minHeight, height)) {
          this._applyGeometry(
            layersWindow,
            pad,
            layersTop,
            layersWidth,
            Math.min(layersDefault.height, availableHeight),
          );
        } else {
          // A very short layer has no room below the top row: keep it inside
          // the bounds and let the host scroll or the user resize/move it.
          const clampedHeight = Math.max(1, Math.min(layersDefault.height, availableHeight > 0 ? availableHeight : height));
          this._applyGeometry(layersWindow, pad, pad, layersWidth, clampedHeight);
        }
      }

      if (minimapWindow) {
        const remainingWidth = usableWidth - layersWidth - gap;
        const hasBottomRow = availableHeight >= Math.min(this.minHeight, height);
        if (hasBottomRow && remainingWidth >= this.minWidth) {
          const minimapWidth = Math.min(minimapDefault.width, remainingWidth);
          // Right-align the minimap beneath the tools window so its body
          // overlaps as little of the canvas (and its lower-right drawing
          // area) as possible while remaining beside the layers window.
          this._applyGeometry(
            minimapWindow,
            width - pad - minimapWidth,
            layersTop,
            minimapWidth,
            Math.min(minimapDefault.height, availableHeight),
          );
        } else {
          // Extremely narrow stages: keep the minimap inside the bounds and
          // allow it to overlap; the user can minimize or move either window.
          const minimapWidth = Math.min(minimapDefault.width, Math.max(1, usableWidth));
          const minimapTop = pad;
          this._applyGeometry(
            minimapWindow,
            Math.max(pad, width - pad - minimapWidth),
            minimapTop,
            minimapWidth,
            Math.max(1, Math.min(minimapDefault.height, height - pad * 2)),
          );
        }
      }
      return;
    }

    const paletteWidth = Math.min(paletteDefault.width, Math.max(1, width - pad * 2));
    const paletteHeight = Math.min(paletteDefault.height, Math.max(this.minHeight, height - pad * 2));
    const toolsWidth = Math.min(toolsDefault.width, Math.max(1, width - pad * 2));
    const toolsHeight = Math.min(toolsDefault.height, Math.max(this.minHeight, height - pad * 2));
    const layersWidth = Math.min(layersDefault.width, Math.max(1, width - pad * 2));

    this._applyGeometry(paletteWindow, pad, pad, paletteWidth, paletteHeight);
    this._applyGeometry(toolsWindow, width - pad - toolsWidth, pad, toolsWidth, toolsHeight);

    if (minimapWindow) {
      const paletteRight = pad + paletteWidth;
      const toolsLeft = width - pad - toolsWidth;
      const gapWidth = toolsLeft - paletteRight;
      const minimapWidth = Math.min(minimapDefault.width, Math.max(1, gapWidth));
      const minimapLeft = paletteRight + Math.max(0, (gapWidth - minimapWidth) / 2);
      this._applyGeometry(
        minimapWindow,
        minimapLeft,
        pad,
        minimapWidth,
        Math.min(minimapDefault.height, Math.max(this.minHeight, height - pad * 2)),
      );
    }

    if (!layersWindow) return;

    const rightTop = pad + toolsHeight + gap;
    const rightAvailable = height - rightTop - pad;

    if (rightAvailable >= Math.min(this.minHeight, height)) {
      this._applyGeometry(
        layersWindow,
        width - pad - layersWidth,
        rightTop,
        layersWidth,
        Math.min(layersDefault.height, rightAvailable),
      );
      return;
    }

    // Right column is too short: place layers on the left below the palette,
    // which keeps palette and layers on separate horizontal sides from tools.
    const leftTop = pad + paletteHeight + gap;
    const leftAvailable = height - leftTop - pad;
    if (leftAvailable >= Math.min(this.minHeight, height)) {
      this._applyGeometry(
        layersWindow,
        pad,
        leftTop,
        layersWidth,
        Math.min(layersDefault.height, leftAvailable),
      );
    } else {
      this._applyGeometry(
        layersWindow,
        pad,
        pad,
        layersWidth,
        Math.max(1, Math.min(layersDefault.height, Math.max(1, leftAvailable))),
      );
    }
  }

  _windowById(id) {
    return this._windows.find((windowElement) => windowElement.id === id) ?? null;
  }

  _defaultSize(windowElement, fallbackWidth, fallbackHeight) {
    if (!windowElement) return { width: fallbackWidth, height: fallbackHeight };

    const width = Number(windowElement.dataset.defaultWidth);
    const height = Number(windowElement.dataset.defaultHeight);

    return {
      width: Number.isFinite(width) && width > 0 ? width : fallbackWidth,
      height: Number.isFinite(height) && height > 0 ? height : fallbackHeight,
    };
  }

  _applyGeometry(windowElement, left, top, width, height) {
    if (!windowElement) return;

    windowElement.style.left = `${left}px`;
    windowElement.style.top = `${top}px`;
    windowElement.style.width = `${width}px`;
    windowElement.style.height = `${height}px`;
  }

  _clampWindowToBounds(windowElement) {
    const bounds = this._bounds;
    if (!bounds) return;

    const left = this._left(windowElement);
    const top = this._top(windowElement);
    const width = this._width(windowElement);
    const height = this._height(windowElement);

    const minimized = windowElement.classList.contains('minimized');
    const minWidth = Math.min(this.minWidth, bounds.width);
    const minHeight = Math.min(this.minHeight, bounds.height);
    const clampedWidth = Math.max(
      Math.min(minWidth, bounds.width),
      Math.min(width, bounds.width),
    );
    const requestedHeight = minimized ? this._collapsedHeight(windowElement) : height;
    const clampedHeight = Math.max(
      minimized ? 1 : Math.min(minHeight, bounds.height),
      Math.min(requestedHeight, bounds.height),
    );

    const clampedLeft = Math.max(0, Math.min(left, bounds.width - clampedWidth));
    const clampedTop = Math.max(0, Math.min(top, bounds.height - clampedHeight));

    this._applyGeometry(windowElement, clampedLeft, clampedTop, clampedWidth, clampedHeight);
  }

  _handleTitlePointerDown(event, windowElement) {
    if (this._active) return;
    if (event.button !== undefined && event.button !== 0) return;

    // Buttons and fields inside a title bar keep their normal behavior.
    if (event.target.closest('button, input, select, textarea, a')) return;

    // Use the title bar as the pointer-capture target so drags stay reliable
    // while the cursor travels over other floating windows.
    const titlebar = event.currentTarget;
    this._beginPointerDrag('move', event, windowElement, titlebar);
  }

  _handleResizePointerDown(event, windowElement) {
    if (this._active) return;
    if (event.button !== undefined && event.button !== 0) return;

    this._beginPointerDrag('resize', event, windowElement, event.currentTarget);
  }

  _beginPointerDrag(mode, event, windowElement, captureTarget) {
    if (!this._bounds) {
      this._syncBounds();
      if (!this._bounds) return;
    }

    event.preventDefault();
    this._userModified = true;
    this._bringToFront(windowElement);

    const width = this._width(windowElement);
    const height = this._height(windowElement);
    const left = this._left(windowElement);
    const top = this._top(windowElement);

    this._active = {
      mode,
      windowElement,
      captureTarget,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeft: left,
      startTop: top,
      startWidth: width,
      startHeight: height,
    };

    try {
      captureTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events can reject capture; document listeners still
      // receive the move/up stream.
    }

    this._doc.addEventListener('pointermove', this._onPointerMove);
    this._doc.addEventListener('pointerup', this._onPointerUp);
    this._doc.addEventListener('pointercancel', this._onPointerCancel);
  }

  _handlePointerMove(event) {
    const active = this._active;
    if (!active || event.pointerId !== active.pointerId) return;

    event.preventDefault();

    const bounds = this._bounds;
    if (!bounds) return;

    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;

    if (active.mode === 'move') {
      const maxLeft = Math.max(0, bounds.width - active.startWidth);
      const maxTop = Math.max(0, bounds.height - active.startHeight);
      let left = Math.max(0, Math.min(active.startLeft + dx, maxLeft));
      let top = Math.max(0, Math.min(active.startTop + dy, maxTop));

      const snapped = this._snapPosition(active.windowElement, left, top, active.startWidth, active.startHeight);
      left = snapped.left;
      top = snapped.top;

      active.windowElement.style.left = `${left}px`;
      active.windowElement.style.top = `${top}px`;
      return;
    }

    const left = active.startLeft;
    const top = active.startTop;
    const minWidth = Math.min(this.minWidth, bounds.width - left);
    const minHeight = Math.min(this.minHeight, bounds.height - top);
    const maxWidth = bounds.width - left;
    const maxHeight = bounds.height - top;

    let width = Math.max(minWidth, Math.min(active.startWidth + dx, maxWidth));
    let height = Math.max(minHeight, Math.min(active.startHeight + dy, maxHeight));

    // Resizing toward the outer edge also snaps when it lands within 10px.
    if (Math.abs(width - maxWidth) <= this.snapDistance) width = maxWidth;
    if (Math.abs(height - maxHeight) <= this.snapDistance) height = maxHeight;

    active.windowElement.style.width = `${Math.max(minWidth, width)}px`;
    active.windowElement.style.height = `${Math.max(minHeight, height)}px`;
  }

  _handlePointerUp(event) {
    const active = this._active;
    if (!active || event.pointerId !== active.pointerId) return;

    event.preventDefault();
    this._finishActivePointer();
  }

  _handlePointerCancel(event) {
    const active = this._active;
    if (!active || event.pointerId !== active.pointerId) return;
    this._finishActivePointer();
  }

  _finishActivePointer() {
    const active = this._active;
    if (!active) return;

    this._doc.removeEventListener('pointermove', this._onPointerMove);
    this._doc.removeEventListener('pointerup', this._onPointerUp);
    this._doc.removeEventListener('pointercancel', this._onPointerCancel);

    try {
      active.captureTarget.releasePointerCapture(active.pointerId);
    } catch {
      // Capture may not have been established.
    }

    this._active = null;
  }

  _bringToFront(windowElement) {
    this._zCounter += 1;
    windowElement.style.zIndex = String(this._zCounter);
  }

  /**
   * Find the nearest valid snap target for an edge. A dragged window's left
   * edge compares with the layer's left boundary, with other windows' right
   * edges, and the dragged right edge compares with the layer's right boundary
   * and other windows' left edges. All candidates within the inclusive
   * threshold participate; the closest one wins.
   */
  _snapAxis(position, size, limit, otherWindows) {
    const candidates = [0, limit - size];
    for (const other of otherWindows) {
      // Attach the dragged window's leading edge to the other window's far
      // edge, or its trailing edge to the other window's near edge.
      candidates.push(other.end, other.start - size);
    }

    let bestPosition = position;
    let bestDistance = this.snapDistance + 0.0001;

    for (const candidate of candidates) {
      if (candidate < 0 || candidate > limit - size) continue;
      const distance = Math.abs(position - candidate);
      if (distance <= this.snapDistance && distance < bestDistance) {
        bestDistance = distance;
        bestPosition = candidate;
      }
    }

    return bestPosition;
  }

  _snapPosition(windowElement, left, top, width, height) {
    const bounds = this._bounds;
    const others = this._windows
      .filter((other) => other !== windowElement)
      .map((other) => ({
        left: this._left(other),
        top: this._top(other),
        right: this._left(other) + this._width(other),
        bottom: this._top(other) + this._height(other),
      }));

    const horizontal = others.map((other) => ({ start: other.left, end: other.right }));
    const vertical = others.map((other) => ({ start: other.top, end: other.bottom }));

    const snappedLeft = this._snapAxis(left, width, bounds.width, horizontal);
    const snappedTop = this._snapAxis(top, height, bounds.height, vertical);

    return {
      left: Math.max(0, Math.min(snappedLeft, bounds.width - width)),
      top: Math.max(0, Math.min(snappedTop, bounds.height - height)),
    };
  }

  _left(windowElement) {
    const value = Number.parseFloat(windowElement.style.left);
    return Number.isFinite(value) ? value : 0;
  }

  _top(windowElement) {
    const value = Number.parseFloat(windowElement.style.top);
    return Number.isFinite(value) ? value : 0;
  }

  _width(windowElement) {
    const value = Number.parseFloat(windowElement.style.width);
    return Number.isFinite(value) ? value : windowElement.offsetWidth || 0;
  }

  _height(windowElement) {
    const value = Number.parseFloat(windowElement.style.height);
    return Number.isFinite(value) ? value : windowElement.offsetHeight || 0;
  }
}
