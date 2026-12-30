/**
 * A small, DOM-independent color palette model.
 * Selection is separate from the palette entries so the color picker can select
 * any color, including one that has not been added to the palette yet.
 */

import { DEFAULT_PALETTE, normalizeHexColor } from './config.js';

export class ColorPalette {
  /**
   * @param {ReadonlyArray<{value: string, name?: string}> | ReadonlyArray<string>} [initialColors]
   */
  constructor(initialColors = DEFAULT_PALETTE) {
    /** @type {{value: string, name: string, removable: boolean}[]} */
    this.colors = [];
    this.selectedColor = '#000000';

    const entries = Array.isArray(initialColors) ? initialColors : [];

    for (const entry of entries) {
      const rawValue = typeof entry === 'string' ? entry : entry?.value;
      const value = normalizeHexColor(rawValue, '');
      if (!value) continue;

      const existing = this.colors.find((color) => color.value === value);
      if (existing) continue;

      const name = typeof entry === 'object' && entry?.name
        ? String(entry.name)
        : value.toUpperCase();

      this.colors.push({ value, name, removable: false });
    }

    this.selectedColor = this.colors[0]?.value ?? '#000000';
  }

  /**
   * Replace the palette entries and selected color from a persisted settings
   * snapshot. Custom entries keep their removable flag; built-in entries remain
   * protected by the stored flag.
   * @param {{colors?: Array<{value: string, name?: string, removable?: boolean}>, selectedColor?: string}} snapshot
   */
  setSnapshot(snapshot = {}) {
    this.colors = [];
    for (const entry of Array.isArray(snapshot.colors) ? snapshot.colors : []) {
      const rawValue = typeof entry === 'string' ? entry : entry?.value;
      const value = normalizeHexColor(rawValue, '');
      if (!value) continue;
      if (this.hasColor(value)) continue;
      const name = typeof entry === 'object' && entry?.name
        ? String(entry.name)
        : value.toUpperCase();
      this.colors.push({ value, name, removable: Boolean(entry?.removable) });
    }
    if (this.colors.length === 0) {
      for (const entry of DEFAULT_PALETTE) {
        this.colors.push({ value: entry.value, name: entry.name, removable: false });
      }
    }
    this.selectedColor = normalizeHexColor(
      snapshot.selectedColor,
      this.colors[0]?.value ?? '#000000',
    );
  }

  /**
   * Select any normalized color. Colors do not have to belong to the palette.
   * @param {string} value
   * @returns {string} The normalized selected color.
   */
  selectColor(value) {
    const normalized = normalizeHexColor(value, this.selectedColor);
    this.selectedColor = normalized;
    return normalized;
  }

  /**
   * Whether a color is already in the palette.
   * @param {string} value
   * @returns {boolean}
   */
  hasColor(value) {
    const normalized = normalizeHexColor(value, '');
    return this.colors.some((color) => color.value === normalized);
  }

  /**
   * Add a custom color to the palette. Duplicate values are ignored.
   * @param {string} value
   * @param {{name?: string}} [options]
   * @returns {{value: string, name: string, removable: boolean} | null}
   */
  addColor(value, options = {}) {
    const normalized = normalizeHexColor(value, '');
    if (!normalized || this.hasColor(normalized)) return null;

    const color = {
      value: normalized,
      name: options.name ? String(options.name) : normalized.toUpperCase(),
      removable: true,
    };

    this.colors.push(color);
    return color;
  }

  /**
   * Remove a custom color. Built-in palette entries are protected.
   * If the removed color was selected, the first remaining color becomes selected.
   * @param {string} value
   * @returns {boolean}
   */
  removeColor(value) {
    const normalized = normalizeHexColor(value, '');
    const index = this.colors.findIndex((color) => color.value === normalized);

    if (index < 0 || !this.colors[index].removable) return false;

    this.colors.splice(index, 1);

    if (this.selectedColor === normalized) {
      this.selectedColor = this.colors[0]?.value ?? '#000000';
    }

    return true;
  }
}
