/**
 * OPFS-backed workspace storage.
 *
 * All persisted images and edit history live under one dedicated directory in
 * the origin's private file system (default: `canvas-studio`):
 *
 *   canvas-studio/
 *     workspace.json                 tab manifest and active tab
 *     settings.json                  palette, presets, tones, zoom and other UI settings
 *     images/<tabId>/<rasterKey>.png layer raster snapshots (current and past)
 *     images/<tabId>/composite.png   current composite image of the active tab
 *     history/<tabId>.json           serializable snapshot timeline and labels
 *
 * Only relative file names created by this module are used; tab ids, raster
 * keys, and directory names are validated to stay inside the dedicated root.
 */

export const DEFAULT_STORAGE_DIRECTORY = 'canvas-studio';

function validateDirectoryName(name) {
  if (typeof name !== 'string') {
    throw new TypeError('OPFS storage directory must be a string.');
  }
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new RangeError('OPFS storage directory must be one non-empty path segment.');
  }
  return trimmed;
}

function validateSegment(name, label) {
  if (
    typeof name !== 'string'
    || !name
    || name === '.'
    || name === '..'
    || name.includes('/')
    || name.includes('\\')
  ) {
    throw new RangeError(`${label} must be one non-empty path segment.`);
  }
  return name;
}

export class OpfsWorkspaceStore {
  /**
   * @param {{ directory?: string }} [options]
   */
  constructor({ directory = DEFAULT_STORAGE_DIRECTORY } = {}) {
    this.directory = validateDirectoryName(directory);
    this.root = null;
    this.imagesDir = null;
    this.historyDir = null;
  }

  /** Open (creating if needed) the dedicated workspace directory and subdirectories. */
  async open() {
    if (!globalThis.navigator?.storage?.getDirectory) {
      throw new Error('このブラウザではOPFS（navigator.storage.getDirectory）が利用できません。');
    }

    const originRoot = await navigator.storage.getDirectory();
    this.root = await originRoot.getDirectoryHandle(this.directory, { create: true });
    this.imagesDir = await this.root.getDirectoryHandle('images', { create: true });
    this.historyDir = await this.root.getDirectoryHandle('history', { create: true });
    return this;
  }

  async _parentForWrite(relativePath) {
    const parts = relativePath.split('/').map((part) => validateSegment(part, 'Storage path'));
    let directory = this.root;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: true });
    }
    return { directory, fileName: parts[parts.length - 1] };
  }

  async _parentForRead(relativePath) {
    const parts = relativePath.split('/').map((part) => validateSegment(part, 'Storage path'));
    let directory = this.root;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: false });
    }
    return { directory, fileName: parts[parts.length - 1] };
  }

  async writeBytes(relativePath, bytes) {
    const { directory, fileName } = await this._parentForWrite(relativePath);
    const handle = await directory.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  }

  async readBytes(relativePath) {
    const { directory, fileName } = await this._parentForRead(relativePath);
    const handle = await directory.getFileHandle(fileName, { create: false });
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async writeJson(relativePath, value) {
    await this.writeBytes(relativePath, JSON.stringify(value));
  }

  async readJson(relativePath) {
    const bytes = await this.readBytes(relativePath);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  async readManifest() {
    try {
      return await this.readJson('workspace.json');
    } catch (error) {
      if (error?.name === 'NotFoundError' || error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async writeManifest(manifest) {
    await this.writeJson('workspace.json', manifest);
  }

  async readSettings() {
    try {
      return await this.readJson('settings.json');
    } catch (error) {
      if (error?.name === 'NotFoundError' || error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async writeSettings(record) {
    await this.writeJson('settings.json', record);
  }

  async writeTabHistory(tabId, history) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    await this.writeJson(`history/${safeTabId}.json`, history);
  }

  async readTabHistory(tabId) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    return await this.readJson(`history/${safeTabId}.json`);
  }

  async writeTabImage(tabId, rasterKey, bytes) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    const safeKey = validateSegment(rasterKey, 'Raster key');
    await this.writeBytes(`images/${safeTabId}/${safeKey}.png`, bytes);
  }

  async writeTabComposite(tabId, bytes) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    await this.writeBytes(`images/${safeTabId}/composite.png`, bytes);
  }

  async readTabComposite(tabId) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    return await this.readBytes(`images/${safeTabId}/composite.png`);
  }

  async readTabImage(tabId, rasterKey) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    const safeKey = validateSegment(rasterKey, 'Raster key');
    return await this.readBytes(`images/${safeTabId}/${safeKey}.png`);
  }

  async removeTab(tabId) {
    const safeTabId = validateSegment(tabId, 'Tab id');
    try {
      await this.historyDir.removeEntry(`${safeTabId}.json`);
    } catch (error) {
      if (error?.name !== 'NotFoundError' && error?.code !== 'ENOENT') throw error;
    }
    try {
      await this.imagesDir.removeEntry(safeTabId, { recursive: true });
    } catch (error) {
      if (error?.name !== 'NotFoundError' && error?.code !== 'ENOENT') throw error;
    }
  }
}
