/**
 * DOM-independent byte/base64 helpers shared by settings snapshots and backup
 * files. Data URLs are kept as strings so settings and backup JSON remain
 * self-contained instead of relying on external temporary files.
 */

const CHUNK_SIZE = 0x8000;

export function bytesToBase64(bytes) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let offset = 0; offset < source.length; offset += CHUNK_SIZE) {
    const chunk = source.subarray(offset, Math.min(offset + CHUNK_SIZE, source.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  if (typeof base64 !== 'string') {
    throw new TypeError('Base64 data must be a string.');
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function bytesToDataUrl(mimeType, bytes) {
  const mime = typeof mimeType === 'string' && mimeType ? mimeType : 'application/octet-stream';
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

/** Decode an image data URL into its MIME type and bytes. */
export function dataUrlToBytes(dataUrl) {
  if (typeof dataUrl !== 'string') {
    throw new TypeError('Image data URL must be a string.');
  }
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) {
    throw new TypeError('Image data URL must be base64 image data.');
  }
  return { mimeType: match[1].toLowerCase(), bytes: base64ToBytes(match[2].replace(/\s+/g, '')) };
}

export function dataUrlToBlob(dataUrl) {
  const { mimeType, bytes } = dataUrlToBytes(dataUrl);
  return new Blob([bytes], { type: mimeType });
}

export async function blobToBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

export async function blobToDataUrl(blob) {
  const bytes = await blobToBytes(blob);
  return bytesToDataUrl(blob?.type || 'application/octet-stream', bytes);
}
